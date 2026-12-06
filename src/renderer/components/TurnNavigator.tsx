import type { LegendListRef } from "@legendapp/list/react"
import { cn } from "cn"
import { Lexer, type Token } from "marked"
import { type CSSProperties, type KeyboardEvent, type MouseEvent, type RefObject, useEffect, useState } from "react"
import type { Message } from "../../shared/domain.ts"
import type { Turn } from "../../shared/turns.ts"
import { m } from "../paraglide/messages.js"

const TURN_TOP_OFFSET = 24
const HIT_SLOP_PX = 8
const PREVIEW_SOURCE_LIMIT = 1500
const BLOCK_TOKENS = new Set(["paragraph", "heading", "list_item", "blockquote"])
const SKIPPED_TOKENS = new Set(["code", "html", "hr", "space", "table"])

interface VisibleTurns {
  readonly first: number
  readonly last: number
}

const textOf = (tokens: ReadonlyArray<Token>): string =>
  tokens
    .map((token) => {
      if (SKIPPED_TOKENS.has(token.type)) return " "
      if (token.type === "list") return textOf(token.items)
      if ("tokens" in token && token.tokens) return textOf(token.tokens) + (BLOCK_TOKENS.has(token.type) ? " " : "")
      return "text" in token ? String(token.text) : ""
    })
    .join("")

const plainText = (markdown: string) => textOf(Lexer.lex(markdown)).replace(/\s+/g, " ").trim()

const titleOf = (turn: Turn | undefined) => turn?.title ?? m.transcript_turn_untitled()

const replyOf = (messages: ReadonlyArray<Message>, turns: ReadonlyArray<Turn>, position: number) => {
  const turn = turns[position]
  if (!turn) return null
  const end = turns[position + 1]?.index ?? messages.length
  const reply = messages.slice(turn.index + 1, end).findLast((message) => message.role === "assistant")
  const text = reply?.parts.findLast((part) => part.type === "text")
  return text?.type === "text" ? plainText(text.text.slice(0, PREVIEW_SOURCE_LIMIT)) || null : null
}

const scaleFor = (distance: number | null) =>
  distance === 0 ? "scale-x-100" : distance === 1 ? "scale-x-75" : distance === 2 ? "scale-x-55" : "scale-x-45"

function useVisibleTurns(
  listRef: RefObject<LegendListRef | null>,
  messages: ReadonlyArray<Message>,
  turns: ReadonlyArray<Turn>,
) {
  const [visible, setVisible] = useState<VisibleTurns>({ first: turns.length - 1, last: turns.length - 1 })
  useEffect(() => {
    const node: HTMLElement | null | undefined = listRef.current?.getScrollableNode()
    if (!node) return
    const indexById = new Map(messages.map((message, index) => [message.id, index]))
    const turnOwning = (index: number) =>
      Math.max(
        0,
        turns.findLastIndex((turn) => turn.index <= index),
      )
    const update = () => {
      const view = node.getBoundingClientRect()
      const bottom = view.bottom - (parseFloat(getComputedStyle(node).getPropertyValue("--dock-height")) || 0)
      const onScreen = [...node.querySelectorAll<HTMLElement>("[data-message-id]")].flatMap((row) => {
        const box = row.getBoundingClientRect()
        const index = indexById.get(row.dataset["messageId"] ?? "")
        return index !== undefined && box.bottom > view.top && box.top < bottom ? [index] : []
      })
      if (onScreen.length === 0) return
      const first = turnOwning(Math.min(...onScreen))
      const last = turnOwning(Math.max(...onScreen))
      setVisible((current) => (current.first === first && current.last === last ? current : { first, last }))
    }
    let frame = requestAnimationFrame(update)
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(update)
    }
    const rows = new MutationObserver(schedule)
    rows.observe(node, { childList: true, subtree: true })
    node.addEventListener("scroll", schedule, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      rows.disconnect()
      node.removeEventListener("scroll", schedule)
    }
  }, [listRef, messages, turns])
  return visible
}

export function TurnNavigator({
  listRef,
  messages,
  turns,
  onNavigate,
}: {
  listRef: RefObject<LegendListRef | null>
  messages: ReadonlyArray<Message>
  turns: ReadonlyArray<Turn>
  onNavigate: () => void
}) {
  const visible = useVisibleTurns(listRef, messages, turns)
  const [pointed, setPointed] = useState<number | null>(null)
  const last = turns.length - 1
  const previewed = pointed === null ? undefined : turns[pointed]
  const reply = pointed === null ? null : replyOf(messages, turns, pointed)
  const topOf = (position: number) => `${(position / last) * 100}%`

  const positionAt = (event: MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const progress = (event.clientY - rect.top - HIT_SLOP_PX) / (rect.height - 2 * HIT_SLOP_PX)
    return Math.round(Math.min(1, Math.max(0, progress)) * last)
  }

  const jump = (position: number) => {
    const turn = turns[position]
    if (!turn) return
    onNavigate()
    void listRef.current?.scrollToIndex({ index: turn.index, viewOffset: TURN_TOP_OFFSET, animated: true })
  }

  const step = (event: KeyboardEvent<HTMLButtonElement>) => {
    const from = pointed ?? visible.first
    const target =
      event.key === "ArrowUp"
        ? from - 1
        : event.key === "ArrowDown"
          ? from + 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      jump(from)
    } else if (target !== null) {
      event.preventDefault()
      setPointed(Math.min(last, Math.max(0, target)))
    }
  }

  const forwardWheel = (rail: HTMLElement | null) => {
    if (!rail) return
    const scroll = (event: WheelEvent) => {
      const node: HTMLElement | null | undefined = listRef.current?.getScrollableNode()
      if (!node) return
      event.preventDefault()
      node.scrollBy({ top: event.deltaY })
    }
    rail.addEventListener("wheel", scroll, { passive: false })
    return () => rail.removeEventListener("wheel", scroll)
  }

  return (
    <nav
      ref={forwardWheel}
      aria-label={m.transcript_turns()}
      style={{ "--turn-gaps": last } as CSSProperties}
      className="absolute top-[calc((100%-var(--dock-height,0px))/2)] left-1 z-10 h-[min(calc(var(--turn-gaps)*0.75rem),31.25rem,calc(100%-var(--dock-height,0px)-2rem))] w-9 -translate-y-1/2"
    >
      <button
        type="button"
        aria-label={m.transcript_turn_jump({ title: titleOf(turns[pointed ?? visible.first]) })}
        onPointerDown={(event) => event.preventDefault()}
        onPointerMove={(event) => setPointed(positionAt(event))}
        onPointerLeave={() => setPointed(null)}
        onClick={(event) => jump(positionAt(event))}
        onFocus={() => setPointed((current) => current ?? visible.first)}
        onBlur={() => setPointed(null)}
        onKeyDown={step}
        className="absolute inset-x-0 -inset-y-2 cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {turns.map((turn, position) => {
        const distance = pointed === null ? null : Math.abs(position - pointed)
        const inView = position >= visible.first && position <= visible.last
        return (
          <span
            key={turn.id}
            aria-hidden
            style={{ top: topOf(position) }}
            className={cn(
              "pointer-events-none absolute left-1 h-0.75 w-7 origin-left -translate-y-1/2 rounded-full transition-[scale,background-color] duration-150 ease-out motion-reduce:transition-none",
              scaleFor(distance),
              distance === 0 ? "bg-foreground" : inView ? "bg-foreground/60" : "bg-muted-foreground/30",
            )}
          />
        )
      })}
      {previewed && pointed !== null && (
        <span
          aria-hidden
          style={{ top: topOf(pointed) }}
          className="pointer-events-none absolute left-10 w-72 -translate-y-1/2 rounded-lg border border-border bg-popover px-2.5 py-2 shadow-md"
        >
          <span dir="auto" className="block truncate text-xs font-medium text-popover-foreground">
            {titleOf(previewed)}
          </span>
          {reply && (
            <span dir="auto" className="mt-0.5 line-clamp-3 text-2xs text-muted-foreground">
              {reply}
            </span>
          )}
        </span>
      )}
    </nav>
  )
}

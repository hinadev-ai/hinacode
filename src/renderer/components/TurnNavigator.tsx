import type { LegendListRef } from "@legendapp/list/react"
import { cn } from "cn"
import { Lexer, type Token } from "marked"
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useState,
} from "react"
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

const hasMessageRow = (nodes: NodeList) => {
  for (const item of nodes) {
    if (!(item instanceof HTMLElement)) continue
    if ("messageId" in item.dataset || item.querySelector("[data-message-id]") !== null) return true
  }
  return false
}

function useVisibleTurns(
  listRef: RefObject<LegendListRef | null>,
  messages: ReadonlyArray<Message>,
  turns: ReadonlyArray<Turn>,
  refreshRef?: RefObject<(() => void) | null>,
) {
  const [visible, setVisible] = useState<VisibleTurns>({ first: turns.length - 1, last: turns.length - 1 })
  const latest = useEffectEvent(() => ({ messages, turns }))
  const turnCount = turns.length
  useEffect(() => {
    const node: HTMLElement | null | undefined = listRef.current?.getScrollableNode()
    if (!node || turnCount === 0) return
    const readDockHeight = () => Number.parseFloat(getComputedStyle(node).getPropertyValue("--dock-height")) || 0
    let dockHeight = readDockHeight()
    let dockHeightDirty = false
    let lastMessages: ReadonlyArray<Message> | null = null
    let indexById = new Map<string, number>()

    const update = () => {
      const { messages: currentMessages, turns: currentTurns } = latest()
      if (currentTurns.length === 0) return
      if (dockHeightDirty) {
        dockHeight = readDockHeight()
        dockHeightDirty = false
      }
      if (currentMessages !== lastMessages) {
        lastMessages = currentMessages
        indexById = new Map(currentMessages.map((message, index) => [message.id, index]))
      }
      const view = node.getBoundingClientRect()
      const bottom = view.bottom - dockHeight
      let firstIndex = Number.POSITIVE_INFINITY
      let lastIndex = -1
      for (const row of node.querySelectorAll<HTMLElement>("[data-message-id]")) {
        const index = indexById.get(row.dataset["messageId"] ?? "")
        if (index === undefined) continue
        const box = row.getBoundingClientRect()
        if (box.bottom > view.top && box.top < bottom) {
          if (index < firstIndex) firstIndex = index
          if (index > lastIndex) lastIndex = index
        }
      }
      if (lastIndex === -1) return
      const turnOwning = (index: number) =>
        Math.max(
          0,
          currentTurns.findLastIndex((turn) => turn.index <= index),
        )
      const first = turnOwning(firstIndex)
      const last = turnOwning(lastIndex)
      setVisible((current) => (current.first === first && current.last === last ? current : { first, last }))
    }
    let frame = requestAnimationFrame(update)
    let contentResizeTimer: ReturnType<typeof setTimeout> | null = null
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(update)
    }
    const scheduleContentResize = () => {
      if (contentResizeTimer !== null) return
      contentResizeTimer = setTimeout(() => {
        contentResizeTimer = null
        schedule()
      }, 250)
    }
    if (refreshRef) refreshRef.current = scheduleContentResize
    const workspacePane = node.closest("[data-workspace-pane]")
    const dock =
      workspacePane?.querySelector("[data-composer-dock]") ?? workspacePane?.querySelector("[data-composer-form]")
    const content = node.firstElementChild
    const resize = new ResizeObserver((entries) => {
      let needsImmediate = false
      for (const entry of entries) {
        if (entry.target === dock || entry.target === node) {
          dockHeightDirty = true
          needsImmediate = true
        }
      }
      if (needsImmediate) schedule()
      else scheduleContentResize()
    })
    resize.observe(node)
    if (content) resize.observe(content)
    if (dock) resize.observe(dock)
    const rows = new MutationObserver((records) => {
      for (const record of records) {
        if (record.target instanceof Element && record.target.closest("[data-message-id]") !== null) continue
        if (hasMessageRow(record.addedNodes) || hasMessageRow(record.removedNodes)) {
          schedule()
          return
        }
      }
    })
    rows.observe(node, { childList: true, subtree: true })
    node.addEventListener("scroll", schedule, { passive: true })
    return () => {
      if (refreshRef && refreshRef.current === scheduleContentResize) refreshRef.current = null
      cancelAnimationFrame(frame)
      if (contentResizeTimer !== null) clearTimeout(contentResizeTimer)
      resize.disconnect()
      rows.disconnect()
      node.removeEventListener("scroll", schedule)
    }
  }, [listRef, turnCount, refreshRef])
  return visible
}

export function TurnNavigator({
  listRef,
  messages,
  turns,
  onNavigate,
  refreshRef,
}: {
  listRef: RefObject<LegendListRef | null>
  messages: ReadonlyArray<Message>
  turns: ReadonlyArray<Turn>
  onNavigate: () => void
  refreshRef?: RefObject<(() => void) | null>
}) {
  const visible = useVisibleTurns(listRef, messages, turns, refreshRef)
  const [pointed, setPointed] = useState<number | null>(null)
  const last = turns.length - 1
  if (last < 1) return null
  const previewed = pointed === null ? undefined : turns[pointed]
  const reply = pointed === null ? null : replyOf(messages, turns, pointed)
  const percentOf = (position: number) => (last > 0 ? (position / last) * 100 : 0)
  const topOf = (position: number) => `${percentOf(position)}%`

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
      className="absolute top-[calc((100%-var(--dock-height,0px))/2)] left-1 z-10 h-[min(calc(var(--turn-gaps)*0.625rem),31.25rem,calc(100%-var(--dock-height,0px)-2rem))] w-8 -translate-y-1/2"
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
              "pointer-events-none absolute left-1 h-0.5 w-6 origin-left -translate-y-1/2 rounded-full transition-[scale,background-color] duration-150 ease-out motion-reduce:transition-none",
              scaleFor(distance),
              distance === 0 ? "bg-foreground" : inView ? "bg-foreground/60" : "bg-muted-foreground/30",
            )}
          />
        )
      })}
      {previewed && pointed !== null && (
        <span
          aria-hidden
          style={{
            top: topOf(pointed),
            transform: `translateY(-${percentOf(pointed)}%)`,
          }}
          className="pointer-events-none absolute left-9 w-72 origin-left rounded-lg border border-border bg-popover px-2.5 py-2 shadow-md transition-[opacity,scale] duration-150 ease-out starting:opacity-0 motion-safe:starting:scale-97 motion-reduce:transition-opacity"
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

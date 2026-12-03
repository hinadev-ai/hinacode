import type { LegendListRef } from "@legendapp/list/react"
import { cn } from "cn"
import { type RefObject, useEffect, useState } from "react"
import type { Message } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"

const TURN_TOP_OFFSET = 24
const ACTIVE_LINE = 64

interface Turn {
  readonly id: string
  readonly index: number
  readonly title: string
}

const titleOf = (message: Message) =>
  message.parts
    .flatMap((part) => (part.type === "text" ? part.text.split("\n") : []))
    .map((line) => line.trim())
    .find((line) => line !== "") ?? m.transcript_turn_untitled()

const turnsOf = (messages: ReadonlyArray<Message>): ReadonlyArray<Turn> =>
  messages.flatMap((message, index) =>
    message.role === "user" ? [{ id: message.id, index, title: titleOf(message) }] : [],
  )

function useActiveTurn(listRef: RefObject<LegendListRef | null>, turns: ReadonlyArray<Turn>) {
  const [activeId, setActiveId] = useState(turns.at(-1)?.id)
  useEffect(() => {
    const list = listRef.current
    const node: HTMLElement | null | undefined = list?.getScrollableNode()
    if (!list || !node) return
    const update = () => {
      const atEnd = node.scrollTop + node.clientHeight >= node.scrollHeight - 1
      const line = node.scrollTop + ACTIVE_LINE
      const { positionAtIndex } = list.getState()
      const active = atEnd ? turns.at(-1) : (turns.findLast((turn) => positionAtIndex(turn.index) <= line) ?? turns[0])
      setActiveId(active?.id)
    }
    node.addEventListener("scroll", update, { passive: true })
    return () => node.removeEventListener("scroll", update)
  }, [listRef, turns])
  return activeId
}

export function TurnNavigator({
  listRef,
  messages,
  onNavigate,
}: {
  listRef: RefObject<LegendListRef | null>
  messages: ReadonlyArray<Message>
  onNavigate: () => void
}) {
  const turns = turnsOf(messages)
  const activeId = useActiveTurn(listRef, turns)
  if (turns.length < 2) return null
  const scrollTo = (turn: Turn) => {
    onNavigate()
    void listRef.current?.scrollToIndex({ index: turn.index, viewOffset: TURN_TOP_OFFSET, animated: true })
  }
  return (
    <nav
      aria-label={m.transcript_turns()}
      className="group/turns absolute top-3 left-2 z-10 hidden max-h-[calc(100%-var(--dock-height,0px)-2rem)] scrollbar-none scrollbar-gutter-auto overflow-y-auto overscroll-contain rounded-xl border border-transparent p-1 focus-within:border-border focus-within:bg-popover focus-within:shadow-md hover:border-border hover:bg-popover hover:shadow-md @[52rem]:block"
    >
      <ol className="flex flex-col">
        {turns.map((turn) => {
          const active = turn.id === activeId
          return (
            <li key={turn.id}>
              <button
                type="button"
                aria-current={active ? "location" : undefined}
                title={turn.title}
                onClick={() => scrollTo(turn)}
                className="group/turn flex h-6 w-full items-center gap-2 rounded-md px-1 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span aria-hidden className="flex w-5 shrink-0">
                  <span
                    className={cn(
                      "h-0.75 rounded-full transition-[width,background-color] duration-150 ease-out motion-reduce:transition-none",
                      active ? "w-5 bg-foreground" : "w-3 bg-muted-foreground/40 group-hover/turn:bg-muted-foreground",
                    )}
                  />
                </span>
                <span
                  dir="auto"
                  className={cn(
                    "hidden max-w-64 min-w-0 truncate pe-1 text-xs group-focus-within/turns:block group-hover/turns:block",
                    active ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {turn.title}
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

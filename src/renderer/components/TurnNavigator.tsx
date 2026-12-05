import type { LegendListRef } from "@legendapp/list/react"
import { cn } from "cn"
import { type RefObject, useEffect, useState } from "react"
import type { Turn } from "../../shared/turns.ts"
import { m } from "../paraglide/messages.js"

const TURN_TOP_OFFSET = 24
const ACTIVE_LINE = 64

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

const keepInRail = (item: HTMLElement | null) => {
  const rail = item?.closest("nav")
  if (!item || !rail) return
  const bottom = item.offsetTop + item.offsetHeight
  if (item.offsetTop < rail.scrollTop) rail.scrollTop = item.offsetTop
  else if (bottom > rail.scrollTop + rail.clientHeight) rail.scrollTop = bottom - rail.clientHeight
}

export function TurnNavigator({
  listRef,
  turns,
  onNavigate,
}: {
  listRef: RefObject<LegendListRef | null>
  turns: ReadonlyArray<Turn>
  onNavigate: () => void
}) {
  const activeId = useActiveTurn(listRef, turns)
  const scrollTo = (turn: Turn) => {
    onNavigate()
    void listRef.current?.scrollToIndex({ index: turn.index, viewOffset: TURN_TOP_OFFSET, animated: true })
  }
  return (
    <nav
      aria-label={m.transcript_turns()}
      className="group/turns absolute top-[calc((100%-var(--dock-height,0px))/2)] left-1 z-10 max-h-[min(31.25rem,calc(100%-var(--dock-height,0px)-2rem))] -translate-y-1/2 scrollbar-none scrollbar-gutter-auto overflow-y-auto overscroll-contain rounded-xl border border-transparent p-0.5 hover:border-border hover:bg-popover hover:shadow-md has-focus-visible:border-border has-focus-visible:bg-popover has-focus-visible:shadow-md"
    >
      <ol className="flex flex-col">
        {turns.map((turn) => {
          const active = turn.id === activeId
          return (
            <li key={turn.id}>
              <button
                type="button"
                ref={active ? keepInRail : undefined}
                aria-current={active ? "location" : undefined}
                title={turn.title ?? m.transcript_turn_untitled()}
                onClick={() => scrollTo(turn)}
                className="group/turn flex h-4 w-full items-center gap-2 rounded-md px-1 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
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
                    "hidden max-w-64 min-w-0 truncate pe-1 text-2xs group-hover/turns:block group-has-focus-visible/turns:block",
                    active ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {turn.title ?? m.transcript_turn_untitled()}
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

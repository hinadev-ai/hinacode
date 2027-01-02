import type { LegendListRef } from "@legendapp/list/react"
import { createContext, type RefObject, use, useEffect, useEffectEvent, useRef, useState } from "react"
import type { Message } from "../../shared/domain.ts"
import { ComposerDock, passesWheel } from "./composerDock.ts"

const ANCHOR_OFFSET = 24
const SCROLL_UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"])

export const HoldTranscript = createContext<() => () => void>(() => () => {})

export function useFollowLatest(listRef: RefObject<LegendListRef | null>, messages: ReadonlyArray<Message>) {
  const anchorIndex = messages.findLastIndex((message) => message.role === "user")
  const anchorId = messages[anchorIndex]?.id
  const [following, setFollowing] = useState(true)
  const [holds, setHolds] = useState(0)
  const held = holds > 0
  const [loaded, setLoaded] = useState(false)
  const [atEnd, setAtEnd] = useState(true)
  const [followedAnchor, setFollowedAnchor] = useState(anchorId)
  if (anchorId !== followedAnchor) {
    // oxlint-disable-next-line hinacode/no-render-set-state -- resets follow state when anchor message changes
    setFollowedAnchor(anchorId)
    // oxlint-disable-next-line hinacode/no-render-set-state -- resets follow state when anchor message changes
    setFollowing(true)
  }
  const scrolledAnchor = useRef<string | undefined>(undefined)
  const lastScroll = useRef(0)
  const dockRef = use(ComposerDock)

  useEffect(() => {
    const node = listRef.current?.getScrollableNode()
    if (!node) return
    const stop = () => setFollowing(false)
    const onWheel = (event: WheelEvent) => event.deltaY < 0 && stop()
    const dock = dockRef?.current ?? null
    const onDockWheel = (event: WheelEvent) => {
      if (dock === null || !passesWheel(event, dock)) return
      onWheel(event)
      node.scrollBy({ top: event.deltaY, behavior: "instant" })
    }
    const onKey = (event: KeyboardEvent) =>
      (SCROLL_UP_KEYS.has(event.key) || (event.key === " " && event.shiftKey)) && stop()
    const onPointer = (event: PointerEvent) => event.target === node && stop()
    node.addEventListener("wheel", onWheel, { passive: true })
    dock?.addEventListener("wheel", onDockWheel, { passive: true })
    node.addEventListener("touchmove", stop, { passive: true })
    node.addEventListener("keydown", onKey)
    node.addEventListener("pointerdown", onPointer)
    return () => {
      node.removeEventListener("wheel", onWheel)
      dock?.removeEventListener("wheel", onDockWheel)
      node.removeEventListener("touchmove", stop)
      node.removeEventListener("keydown", onKey)
      node.removeEventListener("pointerdown", onPointer)
    }
  }, [listRef, dockRef])

  const onScroll = () => {
    const state = listRef.current?.getState()
    if (!state) return
    const movedDown = state.scroll > lastScroll.current
    lastScroll.current = state.scroll
    setAtEnd(state.isAtEnd)
    if (state.isAtEnd && movedDown && !held) setFollowing(true)
  }

  const onAnchorReady = ({ anchorKey }: { anchorKey: string | undefined }) => {
    const previous = scrolledAnchor.current
    if (anchorKey === undefined || anchorKey === previous) return
    scrolledAnchor.current = anchorKey
    const sameConversation = messages.some((message) => message.id === previous)
    if (sameConversation) void listRef.current?.scrollToEnd({ animated: true })
  }

  const jumpToLatest = () => {
    setFollowing(true)
    void listRef.current?.scrollToEnd({ animated: true })
  }

  const release = () => setFollowing(false)

  const hold = () => {
    setHolds((count) => count + 1)
    return () => setHolds((count) => count - 1)
  }

  const catchUp = useEffectEvent(() => {
    if (following) void listRef.current?.scrollToEnd({ animated: true })
  })
  const wasHeld = useRef(false)
  useEffect(() => {
    if (wasHeld.current && !held) catchUp()
    wasHeld.current = held
  }, [held])

  const lastMessage = messages.at(-1)
  const streaming = lastMessage?.role === "assistant" && lastMessage.completedAt === null
  const listProps = {
    initialScrollAtEnd: !loaded || !held,
    onLoad: () => setLoaded(true),
    maintainScrollAtEnd: following && !held ? { animated: !streaming } : false,
    anchoredEndSpace:
      anchorIndex < 0 ? undefined : { anchorIndex, anchorOffset: ANCHOR_OFFSET, onReady: onAnchorReady },
    onScroll,
  }
  return { listProps, anchored: anchorIndex >= 0, atEnd, jumpToLatest, release, hold }
}

import { createContext, useEffect, useRef, useState } from "react"
import { type ThreadHistory, useMessages } from "@/stores/messages"

const SETTLE_MS = 300

type Histories = Readonly<Record<string, ThreadHistory>>

export const HeldHistoriesContext = createContext<Histories | null>(null)

export function useHeldWhileTouched<T>(live: T) {
  const [held, setHeld] = useState<{ readonly value: T; readonly histories: Histories } | null>(null)
  const release = useRef<ReturnType<typeof setTimeout>>(undefined)
  const dragging = useRef(false)

  useEffect(() => () => clearTimeout(release.current), [])

  const hold = () => {
    clearTimeout(release.current)
    setHeld((current) => current ?? { value: live, histories: useMessages.getState().byThread })
  }
  const releaseSoon = () => {
    clearTimeout(release.current)
    release.current = setTimeout(() => setHeld(null), SETTLE_MS)
  }

  return {
    value: held === null ? live : held.value,
    histories: held?.histories ?? null,
    listProps: {
      onTouchStart: hold,
      onTouchEnd: releaseSoon,
      onTouchCancel: () => {
        if (!dragging.current) releaseSoon()
      },
      onScrollBeginDrag: () => {
        dragging.current = true
        hold()
      },
      onScrollEndDrag: () => {
        dragging.current = false
        releaseSoon()
      },
      onMomentumScrollBegin: hold,
      onMomentumScrollEnd: releaseSoon,
    },
  }
}

import { useEffect, useRef, useState } from "react"

const SETTLE_MS = 300

export function useHeldWhileTouched<T>(live: T) {
  const [held, setHeld] = useState<{ readonly value: T } | null>(null)
  const release = useRef<ReturnType<typeof setTimeout>>(undefined)
  const dragging = useRef(false)

  useEffect(() => () => clearTimeout(release.current), [])

  const hold = () => {
    clearTimeout(release.current)
    setHeld((current) => current ?? { value: live })
  }
  const releaseSoon = () => {
    clearTimeout(release.current)
    release.current = setTimeout(() => setHeld(null), SETTLE_MS)
  }

  return {
    value: held === null ? live : held.value,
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

import { useReducedMotion } from "motion/react"
import { useEffect, useRef, useState } from "react"
import {
  nextRevealedLength,
  TEXT_REVEAL_FRAME_BUDGET_MS,
  TEXT_REVEAL_FRAME_INTERVAL_MS,
} from "../../shared/textReveal.ts"

export function useRevealedText(text: string, active: boolean): string {
  const reduced = useReducedMotion() ?? false
  const enabled = active && !reduced
  const [revealedLength, setRevealedLength] = useState(() => text.length)
  const targetRef = useRef(text)

  useEffect(() => {
    targetRef.current = text
  }, [text])

  const clampedLength = Math.min(revealedLength, text.length)
  const needsReveal = enabled && clampedLength < text.length

  useEffect(() => {
    if (!needsReveal) return
    let rafId = 0
    let lastTime = performance.now()
    let carryMs = TEXT_REVEAL_FRAME_INTERVAL_MS
    const tick = (now: number) => {
      const rawDelta = Math.max(0, now - lastTime)
      lastTime = now
      carryMs += rawDelta
      if (carryMs >= TEXT_REVEAL_FRAME_BUDGET_MS) {
        const elapsed = carryMs
        carryMs = elapsed % TEXT_REVEAL_FRAME_INTERVAL_MS
        const currentText = targetRef.current
        setRevealedLength((previous) => {
          const base = Math.min(previous, currentText.length)
          return nextRevealedLength(currentText, base, elapsed)
        })
      }
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [needsReveal])

  return enabled ? text.slice(0, clampedLength) : text
}

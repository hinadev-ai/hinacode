import { useEffect, useState } from "react"

const FADE_MS = 400
const FIRST_ARRIVAL_MAX_LENGTH = 200

export interface Arrival {
  readonly offset: number
  readonly at: number
}

interface Seen {
  readonly text: string
  readonly arrivals: ReadonlyArray<Arrival>
}

export const NO_ARRIVALS: ReadonlyArray<Arrival> = []

const advance = ({ text: previous, arrivals }: Seen, text: string, now: number): Seen => ({
  text,
  arrivals: text.startsWith(previous)
    ? [...arrivals.filter(({ at }) => now - at < FADE_MS), { offset: previous.length, at: now }]
    : NO_ARRIVALS,
})

export function useArrivals(text: string, streamed: boolean): ReadonlyArray<Arrival> {
  const [seen, setSeen] = useState<Seen>(() => ({
    text,
    arrivals:
      streamed && text.length <= FIRST_ARRIVAL_MAX_LENGTH ? [{ offset: 0, at: performance.now() }] : NO_ARRIVALS,
  }))
  if (streamed && seen.text !== text) setSeen((previous) => advance(previous, text, performance.now()))

  const { arrivals } = seen
  useEffect(() => {
    if (arrivals.length === 0) return
    const timer = setTimeout(() => setSeen(({ text }) => ({ text, arrivals: NO_ARRIVALS })), FADE_MS)
    return () => clearTimeout(timer)
  }, [arrivals])

  return streamed ? arrivals : NO_ARRIVALS
}

export const fadeInSince =
  (at: number, { from = 0, duration = FADE_MS } = {}) =>
  (node: HTMLElement | null) => {
    if (node === null || matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const fade = node.animate({ opacity: [from, 1] }, { duration })
    fade.currentTime = performance.now() - at
    return () => fade.cancel()
  }

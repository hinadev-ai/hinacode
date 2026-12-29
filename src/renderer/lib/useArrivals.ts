import { useEffect, useState, useSyncExternalStore } from "react"

const FADE_MS = 400
const FIRST_ARRIVAL_MAX_LENGTH = 200
const MAX_FADE_CALLBACKS = 64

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

class ArrivalStore {
  #seen: Seen
  #listeners = new Set<() => void>()
  #timer: ReturnType<typeof setTimeout> | null = null

  constructor(text: string, streamed: boolean) {
    this.#seen = {
      text,
      arrivals:
        streamed && text.length <= FIRST_ARRIVAL_MAX_LENGTH ? [{ offset: 0, at: performance.now() }] : NO_ARRIVALS,
    }
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
      if (this.#listeners.size === 0) this.cancel()
    }
  }

  snapshot(text: string, streamed: boolean): ReadonlyArray<Arrival> {
    if (!streamed) {
      if (this.#seen.text !== text || this.#seen.arrivals !== NO_ARRIVALS) {
        this.#seen = { text, arrivals: NO_ARRIVALS }
      }
      return NO_ARRIVALS
    }
    if (this.#seen.text !== text) {
      this.#seen = advance(this.#seen, text, performance.now())
    }
    return this.#seen.arrivals
  }

  scheduleClear() {
    this.cancel()
    if (this.#seen.arrivals.length === 0) return
    this.#timer = setTimeout(() => {
      this.#timer = null
      if (this.#seen.arrivals === NO_ARRIVALS) return
      this.#seen = { text: this.#seen.text, arrivals: NO_ARRIVALS }
      for (const listener of this.#listeners) listener()
    }, FADE_MS)
  }

  cancel() {
    if (this.#timer !== null) {
      clearTimeout(this.#timer)
      this.#timer = null
    }
  }
}

export function useArrivals(text: string, streamed: boolean): ReadonlyArray<Arrival> {
  const [store] = useState(() => new ArrivalStore(text, streamed))
  const arrivals = useSyncExternalStore(store.subscribe, () => store.snapshot(text, streamed))

  useEffect(() => {
    if (arrivals.length === 0) return
    store.scheduleClear()
    return () => store.cancel()
  }, [store, arrivals])

  return arrivals
}

type FadeCallback = (node: HTMLElement | null) => (() => void) | undefined

const fadeCallbacks = new Map<number, FadeCallback>()

const prefersReducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches

export const fadeInSince = (at: number): FadeCallback => {
  const cached = fadeCallbacks.get(at)
  if (cached !== undefined) {
    fadeCallbacks.delete(at)
    fadeCallbacks.set(at, cached)
    return cached
  }
  const callback: FadeCallback = (node) => {
    if (node === null || prefersReducedMotion()) return undefined
    const fade = node.animate({ opacity: [0, 1] }, { duration: FADE_MS })
    fade.currentTime = performance.now() - at
    return () => fade.cancel()
  }
  fadeCallbacks.set(at, callback)
  if (fadeCallbacks.size > MAX_FADE_CALLBACKS) {
    const oldest = fadeCallbacks.keys().next().value
    if (oldest !== undefined) fadeCallbacks.delete(oldest)
  }
  return callback
}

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

const deriveSeen = (committed: Seen, text: string, streamed: boolean): Seen => {
  if (!streamed) {
    return committed.text === text && committed.arrivals === NO_ARRIVALS ? committed : { text, arrivals: NO_ARRIVALS }
  }
  if (committed.text === text) return committed
  return advance(committed, text, performance.now())
}

class ArrivalStore {
  #committed: Seen
  #listeners = new Set<() => void>()
  #timer: ReturnType<typeof setTimeout> | null = null

  constructor(text: string, streamed: boolean) {
    this.#committed = {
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

  getCommitted = () => this.#committed

  commit(next: Seen) {
    this.#committed = next
    this.cancel()
    if (next.arrivals.length === 0) return
    this.#timer = setTimeout(() => {
      this.#timer = null
      if (this.#committed.arrivals === NO_ARRIVALS) return
      this.#committed = { text: this.#committed.text, arrivals: NO_ARRIVALS }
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
  const committed = useSyncExternalStore(store.subscribe, store.getCommitted)
  const next = deriveSeen(committed, text, streamed)

  useEffect(() => {
    store.commit(next)
    return () => store.cancel()
  }, [store, next])

  return streamed ? next.arrivals : NO_ARRIVALS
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

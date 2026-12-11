import { useSyncExternalStore } from "react"

function clock(tickMs: number) {
  const listeners = new Set<() => void>()
  let now = Date.now()
  let timer: ReturnType<typeof setInterval> | undefined

  function subscribe(listener: () => void) {
    listeners.add(listener)
    if (timer === undefined) {
      now = Date.now()
      timer = setInterval(() => {
        now = Date.now()
        for (const notify of listeners) notify()
      }, tickMs)
    }
    return () => {
      listeners.delete(listener)
      if (listeners.size > 0) return
      clearInterval(timer)
      timer = undefined
    }
  }

  return { subscribe, getSnapshot: () => now }
}

const halfMinutes = clock(30_000)
const seconds = clock(1_000)

export function useNow(): number {
  return useSyncExternalStore(halfMinutes.subscribe, halfMinutes.getSnapshot)
}

export function useSecondsNow(): number {
  return useSyncExternalStore(seconds.subscribe, seconds.getSnapshot)
}

import { useEffect, useSyncExternalStore } from "react"
import { createStore } from "zustand"
import type { ActiveSignal } from "@/hooks/use-active"

const noopSubscribe = () => () => {}

const clocks = new Map<number, ReturnType<typeof createClock>>()

function createClock(tickMs: number) {
  const store = createStore(() => ({ now: Date.now() }))
  let watchers = 0
  let timer: ReturnType<typeof setInterval> | undefined
  const watch = () => {
    watchers += 1
    if (watchers === 1) {
      store.setState({ now: Date.now() })
      timer = setInterval(() => store.setState({ now: Date.now() }), tickMs)
    }
    return () => {
      watchers -= 1
      if (watchers === 0) clearInterval(timer)
    }
  }
  return { store, watch }
}

function clock(tickMs: number) {
  const existing = clocks.get(tickMs)
  if (existing !== undefined) return existing
  const created = createClock(tickMs)
  clocks.set(tickMs, created)
  return created
}

export function useNow(
  tickMs = 30_000,
  { paused = false, signal }: { readonly paused?: boolean; readonly signal?: ActiveSignal } = {},
) {
  const { store, watch } = clock(tickMs)
  useEffect(() => (paused ? undefined : watch()), [paused, watch])
  const subscribe = paused
    ? noopSubscribe
    : signal === undefined
      ? store.subscribe
      : (onChange: () => void) => {
          let dirty = false
          const unsubStore = store.subscribe(() => {
            if (signal.isActive()) {
              dirty = false
              onChange()
            } else {
              dirty = true
            }
          })
          const unsubResume = signal.onResume(() => {
            if (!dirty) return
            dirty = false
            onChange()
          })
          return () => {
            unsubStore()
            unsubResume()
          }
        }
  return useSyncExternalStore(
    subscribe,
    () => store.getState().now,
    () => store.getState().now,
  )
}

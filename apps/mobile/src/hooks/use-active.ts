import { createContext, use, useEffect, useState, useSyncExternalStore } from "react"
import { useMessages } from "@/stores/messages"
import { usePullRequests } from "@/stores/pull-requests"
import { useThreads } from "@/stores/threads"
import { useUnseen } from "@/stores/unseen"

export interface ActiveSignal {
  readonly isActive: () => boolean
  readonly onResume: (listener: () => void) => () => void
}

const alwaysActive: ActiveSignal = {
  isActive: () => true,
  onResume: () => () => {},
}

export const ActiveContext = createContext<ActiveSignal>(alwaysActive)

export const useActiveSignal = () => use(ActiveContext)

function createActiveSource(initial: boolean) {
  let current = initial
  const listeners = new Set<() => void>()
  const signal: ActiveSignal = {
    isActive: () => current,
    onResume: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  const setActive = (next: boolean) => {
    const wasActive = current
    current = next
    if (!wasActive && next) {
      for (const listener of listeners) listener()
    }
  }
  return { signal, setActive }
}

export function useActiveSource(active: boolean): ActiveSignal {
  const [source] = useState(() => createActiveSource(active))
  useEffect(() => {
    source.setActive(active)
  }, [active, source])
  return source.signal
}

function gatedSubscribe(
  storeSubscribe: (listener: () => void) => () => void,
  signal: ActiveSignal,
) {
  return (onChange: () => void) => {
    let dirty = false
    const unsubStore = storeSubscribe(() => {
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
}

const noopSubscribe = () => () => {}

export function useThreadsWhen<T>(
  selector: (state: ReturnType<typeof useThreads.getState>) => T,
  active: boolean,
): T {
  return useSyncExternalStore(
    active ? useThreads.subscribe : noopSubscribe,
    () => selector(useThreads.getState()),
    () => selector(useThreads.getState()),
  )
}

export function useThreadsActive<T>(
  selector: (state: ReturnType<typeof useThreads.getState>) => T,
  signal: ActiveSignal,
): T {
  const subscribe = gatedSubscribe(useThreads.subscribe, signal)
  return useSyncExternalStore(
    subscribe,
    () => selector(useThreads.getState()),
    () => selector(useThreads.getState()),
  )
}

export function useMessagesActive<T>(
  selector: (state: ReturnType<typeof useMessages.getState>) => T,
  signal: ActiveSignal,
): T {
  const subscribe = gatedSubscribe(useMessages.subscribe, signal)
  return useSyncExternalStore(
    subscribe,
    () => selector(useMessages.getState()),
    () => selector(useMessages.getState()),
  )
}

export function usePullRequestsActive<T>(
  selector: (state: ReturnType<typeof usePullRequests.getState>) => T,
  signal: ActiveSignal,
): T {
  const subscribe = gatedSubscribe(usePullRequests.subscribe, signal)
  return useSyncExternalStore(
    subscribe,
    () => selector(usePullRequests.getState()),
    () => selector(usePullRequests.getState()),
  )
}

export function useUnseenActive<T>(
  selector: (state: ReturnType<typeof useUnseen.getState>) => T,
  signal: ActiveSignal,
): T {
  const subscribe = gatedSubscribe(useUnseen.subscribe, signal)
  return useSyncExternalStore(
    subscribe,
    () => selector(useUnseen.getState()),
    () => selector(useUnseen.getState()),
  )
}

import type { TrayThreadItem } from "../../shared/domain.ts"

export const TRAY_SYNC_THROTTLE_MS = 750

export interface TraySummary {
  readonly attentionCount: number
  readonly runningCount: number
  readonly items: ReadonlyArray<TrayThreadItem>
}

export function createTraySync(send: (payload: TraySummary) => void, delayMs = TRAY_SYNC_THROTTLE_MS) {
  let lastSentKey: string | null = null
  let lastSentRunningCount: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: { readonly payload: TraySummary; readonly key: string } | null = null

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const deliver = (payload: TraySummary, key: string) => {
    clearTimer()
    pending = null
    lastSentKey = key
    lastSentRunningCount = payload.runningCount
    send(payload)
  }

  const flush = () => {
    timer = null
    if (pending === null || pending.key === lastSentKey) {
      pending = null
      return
    }
    const next = pending
    deliver(next.payload, next.key)
  }

  return {
    schedule: (payload: TraySummary) => {
      const key = JSON.stringify(payload)
      if (key === lastSentKey) {
        clearTimer()
        pending = null
        return
      }
      if (lastSentRunningCount !== null && payload.runningCount !== lastSentRunningCount) {
        deliver(payload, key)
        return
      }
      if (lastSentRunningCount === null && payload.runningCount > 0) {
        deliver(payload, key)
        return
      }
      pending = { payload, key }
      if (timer === null) timer = setTimeout(flush, delayMs)
    },
    cancel: () => {
      clearTimer()
      pending = null
    },
  }
}

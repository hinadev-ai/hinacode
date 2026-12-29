import type { TrayThreadItem } from "../../shared/domain.ts"

export const TRAY_SYNC_THROTTLE_MS = 750

export interface TraySummary {
  readonly attentionCount: number
  readonly runningCount: number
  readonly items: ReadonlyArray<TrayThreadItem>
}

export function createTraySync(send: (payload: TraySummary) => void, delayMs = TRAY_SYNC_THROTTLE_MS) {
  let lastSentKey: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: { readonly payload: TraySummary; readonly key: string } | null = null

  const flush = () => {
    timer = null
    if (pending === null || pending.key === lastSentKey) {
      pending = null
      return
    }
    const next = pending
    pending = null
    lastSentKey = next.key
    send(next.payload)
  }

  return {
    schedule: (payload: TraySummary) => {
      const key = JSON.stringify(payload)
      if (key === lastSentKey) {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        pending = null
        return
      }
      pending = { payload, key }
      if (timer === null) timer = setTimeout(flush, delayMs)
    },
    cancel: () => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      pending = null
    },
  }
}

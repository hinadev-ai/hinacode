export const DEFAULT_QUIT_GUARD_WINDOW_MS = 1500

export interface QuitGuardOptions {
  readonly windowMs?: number
  readonly now?: () => number
}

export interface QuitAttemptInput {
  readonly enabled: boolean
  readonly runningCount: number
}

export type QuitAttemptResult = { readonly allow: true } | { readonly allow: false; readonly runningCount: number }

export interface QuitGuard {
  readonly attemptQuit: (input: QuitAttemptInput) => QuitAttemptResult
  readonly reset: () => void
}

export const createQuitGuard = (options: QuitGuardOptions = {}): QuitGuard => {
  const windowMs = options.windowMs ?? DEFAULT_QUIT_GUARD_WINDOW_MS
  const now = options.now ?? Date.now
  let armedAt: number | null = null

  const reset = () => {
    armedAt = null
  }

  const attemptQuit = ({ enabled, runningCount }: QuitAttemptInput): QuitAttemptResult => {
    if (!enabled || runningCount <= 0) {
      armedAt = null
      return { allow: true }
    }
    const current = now()
    if (armedAt !== null && current >= armedAt && current - armedAt <= windowMs) {
      armedAt = null
      return { allow: true }
    }
    armedAt = current
    return { allow: false, runningCount }
  }

  return { attemptQuit, reset }
}

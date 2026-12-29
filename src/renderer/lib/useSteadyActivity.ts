import { useEffect, useState } from "react"
import type { ActiveActivityState } from "../../shared/toolActivity.ts"
import { formatActivityPhrase, runningActivityLabel } from "./toolCall.ts"

export const LABEL_HOLD_MS = 2000

export interface SteadyActivity {
  readonly kind: ActiveActivityState["kind"]
  readonly label: string
  readonly startedAt: string | undefined
  readonly shownAt: number
}

const isBusy = (kind: ActiveActivityState["kind"]) => kind === "running" || kind === "thinking"

export function useSteadyActivity(active: ActiveActivityState): SteadyActivity {
  const { kind } = active
  const label = active.kind === "done" ? "" : formatActivityPhrase(runningActivityLabel(active))
  const startedAt = "startedAt" in active ? active.startedAt : undefined
  const [shown, setShown] = useState<SteadyActivity>(() => ({
    kind,
    label,
    startedAt,
    shownAt: kind === "thinking" ? 0 : performance.now(),
  }))

  const relabelled = shown.kind !== kind || shown.label !== label
  const held = relabelled && isBusy(shown.kind) && isBusy(kind)
  // oxlint-disable-next-line hinacode/no-render-set-state -- updates activity display immediately when transition is not held
  if (relabelled && !held) setShown(() => ({ kind, label, startedAt, shownAt: performance.now() }))
  // oxlint-disable-next-line hinacode/no-render-set-state -- syncs elapsed timestamp when activity kind is unchanged
  if (!relabelled && shown.startedAt !== startedAt) setShown({ ...shown, startedAt })

  const { shownAt } = shown
  useEffect(() => {
    if (!held) return
    const wait = kind === "thinking" ? LABEL_HOLD_MS : shownAt + LABEL_HOLD_MS - performance.now()
    const timer = setTimeout(() => setShown({ kind, label, startedAt, shownAt: performance.now() }), wait)
    return () => clearTimeout(timer)
  }, [held, kind, label, startedAt, shownAt])

  return shown
}

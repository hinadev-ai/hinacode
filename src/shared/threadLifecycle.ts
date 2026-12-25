import { isThreadBusy, type LastStop, type StopReason, type Thread, type ThreadStatus } from "./domain.ts"

export type ThreadState = Exclude<ThreadStatus, "awaiting_approval"> | StopReason | "deleted"

const RESTING = ["running", "idle", "archived", "deleted"] as const

export const transitions: Record<ThreadState, ReadonlyArray<ThreadState>> = {
  draft: ["idle", "running", "deleted"],
  running: ["waiting", "finished", "failed", "limited", "stopped", "interrupted"],
  waiting: ["running", "finished", "failed", "limited", "stopped", "interrupted"],
  idle: ["running", "archived", "deleted"],
  finished: [...RESTING, "failed"],
  failed: RESTING,
  stopped: RESTING,
  limited: RESTING,
  interrupted: RESTING,
  archived: ["running", "idle", "deleted"],
  deleted: [],
}

type Stoppable = Pick<Thread, "status" | "lastStop">

export const stateOf = ({ status, lastStop }: Stoppable): ThreadState => {
  if (status === "awaiting_approval") return "waiting"
  if (status === "idle" || status === "limited") return lastStop?.reason ?? status
  return status
}

export const clearStop = (last: LastStop | null | undefined): LastStop | null =>
  last ? { ...last, reason: null, askedBy: null } : null

export const pressedStop = ({ lastStop }: Pick<Thread, "lastStop">): number | null =>
  lastStop?.askedBy === "user" ? lastStop.seq : null

export const stoppedSince = (thread: Stoppable, seen: number | null) => {
  const stop = pressedStop(thread)
  return stop !== null && stop !== seen && !isThreadBusy(thread.status)
}

export interface StopChange {
  readonly status: ThreadStatus
  readonly stop?: StopReason | undefined
}

const reasonFor = (status: ThreadStatus): StopReason =>
  status === "limited" || status === "interrupted" ? status : "finished"

export const nextStop = (before: Stoppable, change: StopChange, now: number): LastStop | null => {
  const last = before.lastStop ?? null
  const stopped = (reason: StopReason, askedBy: string | null = null): LastStop => ({
    seq: Math.max((last?.seq ?? 0) + 1, now),
    reason,
    askedBy,
  })
  const wasBusy = isThreadBusy(before.status)
  const pressed = wasBusy ? (last?.askedBy ?? null) : null

  if (change.status === "running") return { seq: last?.seq ?? 0, reason: null, askedBy: pressed }
  if (change.status === "awaiting_approval")
    return before.status === "awaiting_approval" ? last : stopped("waiting", pressed)
  if (wasBusy) return pressed === null ? stopped(change.stop ?? reasonFor(change.status)) : stopped("stopped", pressed)
  if (change.stop === "failed" && stateOf(before) === "finished") return stopped("failed")
  return change.status === before.status ? last : clearStop(last)
}

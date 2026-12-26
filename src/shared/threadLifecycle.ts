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

export const clearStop = (last: LastStop | null | undefined): LastStop | null => {
  if (!last) return null
  const { failures, ...kept } = last
  return { ...kept, reason: null, ...(failures !== undefined && last.reason !== "finished" && { failures }) }
}

type Press = Pick<LastStop, "askedBy" | "askedAt">

const pressOf = (last: LastStop | null): Press => ({
  askedBy: last?.askedBy ?? null,
  ...(last?.askedBy != null && last.askedAt !== undefined && { askedAt: last.askedAt }),
})

export const RESET = "reset"

export const resetStop = (last: LastStop | null | undefined): LastStop | null =>
  last ? { seq: last.seq, reason: null, ...pressOf(last), ...(last.askedBy === "user" && { askedBy: RESET }) } : null

export const isStopped = ({ lastStop }: Pick<Thread, "lastStop">) => (lastStop?.askedBy ?? null) !== null

export const pressedStop = ({ lastStop }: Pick<Thread, "lastStop">): number | null =>
  lastStop?.askedBy === "user" ? (lastStop.askedAt ?? lastStop.seq) : null

export const isStopping = ({ status, lastStop }: Stoppable) =>
  isThreadBusy(status) && lastStop?.askedBy != null && (lastStop.askedAt ?? lastStop.seq) >= lastStop.seq

export const stoppedSince = (thread: Stoppable, seen: number | null) => {
  const stop = pressedStop(thread)
  if (stop === null || stop === seen) return false
  return isStopping(thread) || thread.lastStop?.seq !== seen
}

export interface StopChange {
  readonly status: ThreadStatus
  readonly stop?: StopReason | undefined
  readonly startsItself?: boolean | undefined
}

const reasonFor = (status: ThreadStatus): StopReason =>
  status === "limited" || status === "interrupted" ? status : "finished"

export const nextStop = (before: Stoppable, change: StopChange, now: number): LastStop | null => {
  const last = before.lastStop ?? null
  const withFailures = (failures: number) => (failures === 0 ? {} : { failures })
  const stopped = (reason: StopReason, press: Press = pressOf(null)): LastStop => ({
    seq: Math.max((last?.seq ?? 0) + 1, press.askedAt ?? 0, now),
    reason,
    ...press,
    ...withFailures((last?.failures ?? 0) + (reason === "failed" || reason === "interrupted" ? 1 : 0)),
  })
  const wasBusy = isThreadBusy(before.status)
  const pressed = pressOf(wasBusy || change.startsItself ? last : null)

  if (change.status === "running") {
    const askedAt = pressed.askedAt ?? last?.seq ?? 0
    const opensStopped = !wasBusy && pressed.askedBy !== null
    return {
      seq: opensStopped ? Math.max(last?.seq ?? 0, askedAt + 1) : (last?.seq ?? 0),
      reason: null,
      ...pressed,
      ...(opensStopped && { askedAt }),
      ...withFailures(last?.reason === "finished" ? 0 : (last?.failures ?? 0)),
    }
  }
  if (change.status === "awaiting_approval")
    return before.status === "awaiting_approval"
      ? last
      : { ...stopped("waiting", pressed), ...(last !== null && pressed.askedBy !== null && { seq: last.seq }) }
  if (wasBusy) {
    if (pressed.askedBy === null) return stopped(change.stop ?? reasonFor(change.status))
    return { ...stopped("stopped", pressed), ...(last !== null && !isStopping(before) && { seq: last.seq }) }
  }
  if (change.stop === "failed" && stateOf(before) === "finished") return stopped("failed")
  return change.status === before.status ? last : clearStop(last)
}

export const FAILURE_LIMIT = 3

export const agentMayNotStart = ({ lastStop }: Pick<Thread, "lastStop">): "stopped" | "failing" | null => {
  if (lastStop?.askedBy === "user" || lastStop?.askedBy === RESET) return "stopped"
  return (lastStop?.failures ?? 0) >= FAILURE_LIMIT && lastStop?.reason !== "finished" ? "failing" : null
}

const ASKED = /^asked:.+:(\d+)$/

export const askedBy = (threadId: string, wroteAt: number) => `asked:${threadId}:${wroteAt}`

const stoppedAt = ({ lastStop, updatedAt }: Pick<Thread, "lastStop" | "updatedAt">) => {
  if (!lastStop) return Date.parse(updatedAt)
  return lastStop.askedBy === "user" || lastStop.askedBy === RESET ? (lastStop.askedAt ?? lastStop.seq) : lastStop.seq
}

export const userWroteAfterStop = (thread: Pick<Thread, "status" | "lastStop" | "updatedAt">, wroteAt: number | null) =>
  wroteAt !== null && !isStopping(thread) && wroteAt > stoppedAt(thread)

export const claimHolds = (thread: Pick<Thread, "status" | "lastStop" | "updatedAt">, by: string) => {
  const wroteAt = ASKED.exec(by)?.[1]
  return wroteAt !== undefined && userWroteAfterStop(thread, Number(wroteAt))
}

export const senderMayNotStart = (
  thread: Pick<Thread, "status" | "lastStop" | "updatedAt">,
  by: string | undefined,
): ReturnType<typeof agentMayNotStart> => {
  if (by === undefined || by.startsWith("app:")) return null
  return claimHolds(thread, by) ? null : agentMayNotStart(thread)
}

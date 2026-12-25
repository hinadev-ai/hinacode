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

export const RESET = "reset"

export const resetStop = (last: LastStop | null | undefined): LastStop | null =>
  last ? { seq: last.seq, reason: null, askedBy: last.askedBy === "user" ? RESET : last.askedBy } : null

export const isStopped = ({ lastStop }: Pick<Thread, "lastStop">) => (lastStop?.askedBy ?? null) !== null

export const pressedStop = ({ lastStop }: Pick<Thread, "lastStop">): number | null =>
  lastStop?.askedBy === "user" ? lastStop.seq : null

export const stoppedSince = (thread: Pick<Thread, "lastStop">, seen: number | null) => {
  const stop = pressedStop(thread)
  return stop !== null && stop !== seen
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
  const stopped = (reason: StopReason, askedBy: string | null = null): LastStop => ({
    seq: Math.max((last?.seq ?? 0) + 1, now),
    reason,
    askedBy,
    ...withFailures((last?.failures ?? 0) + (reason === "failed" || reason === "interrupted" ? 1 : 0)),
  })
  const wasBusy = isThreadBusy(before.status)
  const pressed = wasBusy || change.startsItself ? (last?.askedBy ?? null) : null

  if (change.status === "running")
    return {
      seq: last?.seq ?? 0,
      reason: null,
      askedBy: pressed,
      ...withFailures(last?.reason === "finished" ? 0 : (last?.failures ?? 0)),
    }
  if (change.status === "awaiting_approval")
    return before.status === "awaiting_approval" ? last : stopped("waiting", pressed)
  if (wasBusy) return pressed === null ? stopped(change.stop ?? reasonFor(change.status)) : stopped("stopped", pressed)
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

export const userWroteAfterStop = (
  { status, lastStop, updatedAt }: Pick<Thread, "status" | "lastStop" | "updatedAt">,
  wroteAt: number | null,
) =>
  wroteAt !== null &&
  !(isThreadBusy(status) && isStopped({ lastStop })) &&
  wroteAt > (lastStop ? Math.max(lastStop.seq, lastStop.askedAt ?? 0) : Date.parse(updatedAt))

export const senderMayNotStart = (
  thread: Pick<Thread, "status" | "lastStop" | "updatedAt">,
  by: string | undefined,
): ReturnType<typeof agentMayNotStart> => {
  if (by === undefined || by.startsWith("app:")) return null
  const wroteAt = ASKED.exec(by)?.[1]
  return wroteAt !== undefined && userWroteAfterStop(thread, Number(wroteAt)) ? null : agentMayNotStart(thread)
}

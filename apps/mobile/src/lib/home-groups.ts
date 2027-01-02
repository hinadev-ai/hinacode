import { isThreadBusy, type Project, type Thread } from "@shared/domain.ts"
import { rowEmphasis } from "@shared/threadStatus.ts"
import { type RowSignals, rowStatus } from "@/lib/row-reason"
import { inboxThreads, newestFirst, pinnedThreads, settledThreads } from "@/stores/threads"

export interface HomeGroups {
  readonly needsYou: readonly Thread[]
  readonly pinned: readonly Thread[]
  readonly inbox: readonly Thread[]
  readonly settled: readonly Thread[]
  readonly running: readonly Thread[]
}

export const needsYou = (thread: Thread, signals: RowSignals) =>
  (thread.settledAt === null || isThreadBusy(thread.status)) && rowStatus(thread, signals).reason !== null

export const isWorking = (thread: Thread, signals: RowSignals) => rowEmphasis[rowStatus(thread, signals).state] === "working"

export function homeGroups(
  threads: readonly Thread[],
  signals: RowSignals,
  places: ReadonlyMap<string, Project> = new Map(),
): HomeGroups {
  const waiting = threads.filter((thread) => needsYou(thread, signals)).sort(newestFirst)
  const others = threads.filter((thread) => !needsYou(thread, signals))
  const isConversation = ({ id, projectId }: Thread) => {
    const project = places.get(id)
    return project !== undefined && project.id === projectId
  }
  const outsideProjects = others.filter(({ id }) => !places.has(id))
  const inbox = inboxThreads(outsideProjects)
  return {
    needsYou: waiting,
    pinned: pinnedThreads(others.filter((thread) => !isConversation(thread))),
    inbox: [
      ...waiting,
      ...inbox.filter((thread) => isWorking(thread, signals)),
      ...inbox.filter((thread) => !isWorking(thread, signals)),
    ],
    settled: settledThreads(threads).filter((thread) => !needsYou(thread, signals) && !places.has(thread.id)),
    running: others.filter((thread) => isWorking(thread, signals)).sort(newestFirst),
  }
}

export const answeredOnHome = (thread: Thread, signals: RowSignals) => {
  const { state } = rowStatus(thread, signals)
  return state === "awaiting_approval" || state === "interrupted"
}

export function doneToday(threads: readonly Thread[], waiting: readonly Thread[], now: number) {
  const waitingIds = new Set(waiting.map((thread) => thread.id))
  const today = new Date(now).toDateString()
  return threads.filter(
    (thread) =>
      thread.status === "idle" &&
      thread.lastStop?.reason !== "failed" &&
      thread.turnEndedAt !== null &&
      new Date(thread.turnEndedAt).toDateString() === today &&
      !waitingIds.has(thread.id),
  ).length
}

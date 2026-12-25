import type { ApprovalRequest, QuestionRequest, SecretRequest } from "@shared/agent.ts"
import type { Thread } from "@shared/domain.ts"
import { packThreadTags } from "@/lib/thread-tags"
import type { ThreadHistory } from "@/stores/messages"

export type OpenRequest =
  | { readonly kind: "approval"; readonly request: ApprovalRequest }
  | { readonly kind: "question"; readonly request: QuestionRequest }
  | { readonly kind: "secret"; readonly request: SecretRequest }

export function openRequests(history: ThreadHistory | undefined): readonly OpenRequest[] {
  if (history?.status !== "ready") return []
  return [
    ...history.approvals.map((request) => ({ kind: "approval", request }) as const),
    ...history.questions.map((request) => ({ kind: "question", request }) as const),
    ...history.secretRequests.map((request) => ({ kind: "secret", request }) as const),
  ]
}

export type RequestKind = OpenRequest["kind"]

export const firstRequestKinds = (histories: Readonly<Record<string, ThreadHistory>>) =>
  packThreadTags(
    Object.keys(histories).map((threadId) => [threadId, openRequests(histories[threadId])[0]?.kind] as const),
  )

const newestFirst = (a: Thread, b: Thread) => b.updatedAt.localeCompare(a.updatedAt)

const needsHuman = (thread: Thread) => thread.status === "awaiting_approval" || thread.status === "interrupted"

export function waitingThreads(threads: readonly Thread[], requests: ReadonlyMap<string, RequestKind>) {
  return threads
    .filter((thread) => thread.status !== "archived" && (needsHuman(thread) || requests.has(thread.id)))
    .sort(newestFirst)
}

const sameLocalDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

export function homeSummary(threads: readonly Thread[], requests: ReadonlyMap<string, RequestKind>, now: number) {
  const waiting = waitingThreads(threads, requests)
  const waitingIds = new Set(waiting.map((thread) => thread.id))
  const today = new Date(now)
  return {
    waiting,
    running: threads.filter((thread) => thread.status === "running" && !waitingIds.has(thread.id)).sort(newestFirst),
    doneToday: threads.filter(
      (thread) =>
        thread.status === "idle" && thread.turnEndedAt !== null && sameLocalDay(new Date(thread.turnEndedAt), today),
    ).length,
  }
}

const pad = (value: number) => String(value).padStart(2, "0")

export function stopwatch(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(seconds / 3600)
  const clock = `${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`
  return hours === 0 ? clock : `${hours}:${clock}`
}

import type { ApprovalRequest, QuestionRequest, SecretRequest } from "@shared/agent.ts"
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

const pad = (value: number) => String(value).padStart(2, "0")

export function stopwatch(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(seconds / 3600)
  const clock = `${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`
  return hours === 0 ? clock : `${hours}:${clock}`
}

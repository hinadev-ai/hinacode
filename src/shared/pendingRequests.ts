import type { AgentEvent, ApprovalRequest, QuestionRequest, SecretRequest } from "./agent.ts"

export interface PendingRequests {
  readonly approvals: ReadonlyArray<ApprovalRequest>
  readonly questions: ReadonlyArray<QuestionRequest>
  readonly secretRequests: ReadonlyArray<SecretRequest>
}

export function foldPendingRequests<T extends PendingRequests>(requests: T, event: AgentEvent): T {
  const approvals = foldApprovals(requests.approvals, event)
  const questions = foldQuestions(requests.questions, event)
  const secretRequests = foldSecretRequests(requests.secretRequests, event)
  if (
    approvals === requests.approvals &&
    questions === requests.questions &&
    secretRequests === requests.secretRequests
  )
    return requests
  return { ...requests, approvals, questions, secretRequests }
}

export const pendingRequestCount = (requests: PendingRequests) =>
  requests.approvals.length + requests.questions.length + requests.secretRequests.length

function foldApprovals(approvals: ReadonlyArray<ApprovalRequest>, event: AgentEvent): ReadonlyArray<ApprovalRequest> {
  switch (event.type) {
    case "approval_requested":
      return [...approvals, event.request]
    case "approval_resolved":
      return approvals.filter((request) => request.id !== event.requestId)
    case "turn_completed":
    case "turn_failed":
      return approvals.length === 0 ? approvals : []
    default:
      return approvals
  }
}

function foldQuestions(questions: ReadonlyArray<QuestionRequest>, event: AgentEvent): ReadonlyArray<QuestionRequest> {
  switch (event.type) {
    case "question_requested":
      return [...questions, event.request]
    case "question_resolved":
      return questions.filter((request) => request.id !== event.requestId)
    case "turn_completed":
    case "turn_failed":
    case "turn_limited":
      return questions.length === 0 ? questions : []
    default:
      return questions
  }
}

function foldSecretRequests(requests: ReadonlyArray<SecretRequest>, event: AgentEvent): ReadonlyArray<SecretRequest> {
  switch (event.type) {
    case "secret_requested":
      return [...requests, event.request]
    case "secret_resolved":
      return requests.filter((request) => request.id !== event.requestId)
    case "turn_completed":
    case "turn_failed":
      return requests.length === 0 ? requests : []
    default:
      return requests
  }
}

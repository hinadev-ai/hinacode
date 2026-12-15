import type { AgentEvent } from "./agent.ts"
import type { ChecksStatus, PullRequest, PullRequestStatus, ThreadStatus } from "./domain.ts"

export type Outcome = "completed" | "failed"

export function outcomeOf(event: AgentEvent): Outcome | undefined {
  if (event.type === "turn_completed") return "completed"
  if (event.type === "turn_failed" && !event.stopped) return "failed"
  return undefined
}

const pullRequestAttentions = ["conflicting", "checksFailing", "changesRequested"] as const
export type PullRequestAttention = (typeof pullRequestAttentions)[number]

type PullRequestState = Pick<PullRequest, "status" | "checks" | "review" | "mergeable">

const needs = (pullRequest: PullRequestState, attention: PullRequestAttention) => {
  if (!isOpen(pullRequest.status)) return false
  switch (attention) {
    case "conflicting":
      return pullRequest.mergeable === "conflicting"
    case "checksFailing":
      return pullRequest.checks === "failing"
    case "changesRequested":
      return pullRequest.review === "changesRequested"
  }
}

export const pullRequestAttention = (
  pullRequests: ReadonlyArray<PullRequestState | undefined>,
): PullRequestAttention | undefined =>
  pullRequestAttentions.find((attention) =>
    pullRequests.some((pullRequest) => pullRequest !== undefined && needs(pullRequest, attention)),
  )

export type RowState = ThreadStatus | "background" | "needs_you" | `unseen_${Outcome}` | `pr_${PullRequestAttention}`

export const rowState = (
  status: ThreadStatus,
  background: boolean,
  unseen: Outcome | undefined,
  pullRequest: PullRequestAttention | undefined,
  needsYou = false,
): RowState => {
  if (status !== "idle") return status
  if (needsYou) return "needs_you"
  if (unseen === "failed") return "unseen_failed"
  if (background) return "background"
  if (unseen !== undefined) return `unseen_${unseen}`
  return pullRequest === undefined ? status : `pr_${pullRequest}`
}

export const rowEmphasis = {
  awaiting_approval: "attention",
  needs_you: "attention",
  interrupted: "attention",
  limited: "attention",
  unseen_completed: "attention",
  unseen_failed: "attention",
  pr_conflicting: "attention",
  pr_checksFailing: "attention",
  pr_changesRequested: "attention",
  draft: "resting",
  idle: "resting",
  archived: "resting",
  running: "working",
  background: "working",
} as const satisfies Record<RowState, "attention" | "resting" | "working">

export const needsAttention = (state: RowState) => rowEmphasis[state] === "attention"

export type InboxGroup = "ready" | "settled" | "archived"

export const inboxGroup = (state: RowState, settledAt: string | null): InboxGroup => {
  if (state === "archived") return state
  if (rowEmphasis[state] === "working") return "ready"
  return settledAt === null ? "ready" : "settled"
}

export type IndicatorTone = "foreground" | "muted" | "attention" | "success" | "danger" | "prOpen" | "prMerged"

export const rowStatusIndicator = {
  running: { icon: "RiPulseLine", tone: "muted" },
  background: { icon: "RiTimeLine", tone: "muted" },
  awaiting_approval: { icon: "RiQuestionFill", tone: "foreground" },
  needs_you: { icon: "RiQuestionFill", tone: "foreground" },
  interrupted: { icon: "RiStopCircleLine", tone: "attention" },
  limited: { icon: "RiHourglassFill", tone: "attention" },
  unseen_completed: { icon: "RiCheckboxCircleFill", tone: "success" },
  unseen_failed: { icon: "RiErrorWarningFill", tone: "foreground" },
  pr_conflicting: { icon: "RiGitMergeFill", tone: "foreground" },
  pr_checksFailing: { icon: "RiCloseCircleFill", tone: "foreground" },
  pr_changesRequested: { icon: "RiFeedbackFill", tone: "foreground" },
} as const satisfies Partial<Record<RowState, { icon: string; tone: IndicatorTone }>>

export const pullRequestIndicator = {
  draft: { icon: "RiGitPrDraftLine", tone: "muted" },
  open: { icon: "RiGitPullRequestLine", tone: "prOpen" },
  merged: { icon: "RiGitMergeLine", tone: "prMerged" },
  closed: { icon: "RiGitClosePullRequestLine", tone: "danger" },
} as const satisfies Record<PullRequestStatus, { icon: string; tone: IndicatorTone }>

export const checksIndicator = {
  passing: { icon: "RiCheckboxCircleFill", tone: "muted" },
  failing: { icon: "RiCloseCircleFill", tone: "danger" },
  pending: { icon: "RiTimeLine", tone: "muted" },
} as const satisfies Record<ChecksStatus, { icon: string; tone: IndicatorTone }>

export const isOpen = (status: PullRequestStatus) => status === "open" || status === "draft"

export const openChecks = (pullRequest: { status: PullRequestStatus; checks: ChecksStatus | null } | undefined) =>
  pullRequest !== undefined && isOpen(pullRequest.status) ? pullRequest.checks : null

const leastFinishedFirst: ReadonlyArray<PullRequestStatus> = ["draft", "open", "merged", "closed"]
const worstChecksFirst: ReadonlyArray<ChecksStatus> = ["failing", "pending", "passing"]

export const combinedStatus = (pullRequests: ReadonlyArray<Pick<PullRequest, "status" | "checks">>) => {
  const status = leastFinishedFirst.find((candidate) =>
    pullRequests.some((pullRequest) => pullRequest.status === candidate),
  )
  if (status === undefined) return undefined
  const checks = worstChecksFirst.find((candidate) =>
    pullRequests.some((pullRequest) => pullRequest.checks === candidate),
  )
  return { status, checks: checks ?? null }
}

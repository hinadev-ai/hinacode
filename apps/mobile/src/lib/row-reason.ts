import type { Thread } from "@shared/domain.ts"
import { type Outcome, type PullRequestAttention, type RowState, rowEmphasis, rowState } from "@shared/threadStatus.ts"
import type { IconName } from "@/components/icon"
import { copy } from "@/lib/copy"
import { headerStatus } from "@/lib/header-status"
import type { RequestKind } from "@/lib/home-summary"

export interface RowReason {
  readonly label: string
  readonly icon: IconName
  readonly tone: "attention" | "danger"
}

export interface RowSignals {
  readonly requests: ReadonlyMap<string, RequestKind>
  readonly unseen: Readonly<Record<string, Outcome>>
  readonly attentions: ReadonlyMap<string, PullRequestAttention>
}

export interface RowStatus {
  readonly state: RowState
  readonly reason: RowReason | null
}

const PHONE_RECEIVES_BACKGROUND_TASKS = false

const requestReasons: Record<RequestKind, RowReason> = {
  approval: { label: copy("thread_status_awaiting_approval"), icon: "ShieldKeyhole", tone: "attention" },
  question: { label: copy("mobile_chat_has_question"), icon: "RiQuestionFill", tone: "attention" },
  secret: { label: copy("mobile_chat_needs_secret"), icon: "Key", tone: "attention" },
}

const unreadRequest: RowReason = { label: copy("mobile_status_awaiting"), icon: "RiQuestionFill", tone: "attention" }

const stoppedReasons = {
  interrupted: { label: copy("mobile_status_interrupted"), icon: "RiStopCircleLine", tone: "attention" },
  limited: { label: copy("mobile_chat_usage_limit_title"), icon: "RiHourglassFill", tone: "attention" },
  unseen_failed: { label: copy("sidebar_detail_failed"), icon: "RiErrorWarningFill", tone: "danger" },
} satisfies Partial<Record<RowState, RowReason>>

const pullRequestReasons: Record<PullRequestAttention, RowReason> = {
  conflicting: { label: copy("mobile_pr_conflicting"), icon: "RiGitMergeFill", tone: "attention" },
  checksFailing: { label: copy("mobile_pr_checks_failing"), icon: "RiCloseCircleFill", tone: "danger" },
  changesRequested: { label: copy("mobile_pr_review_changes_requested"), icon: "RiFeedbackFill", tone: "attention" },
}

function rowReason(
  state: RowState,
  request: RequestKind | undefined,
  attention: PullRequestAttention | undefined,
): RowReason | null {
  if (state === "archived" || rowEmphasis[state] === "working") return null
  if (state === "awaiting_approval") return request === undefined ? unreadRequest : requestReasons[request]
  if (state === "interrupted" || state === "limited" || state === "unseen_failed") return stoppedReasons[state]
  return attention === undefined ? null : pullRequestReasons[attention]
}

export function rowStatus(thread: Thread, { requests, unseen, attentions }: RowSignals): RowStatus {
  const request = requests.get(thread.id)
  const attention = attentions.get(thread.id)
  const status = headerStatus(thread.status, request !== undefined)
  const state = rowState(status, PHONE_RECEIVES_BACKGROUND_TASKS, unseen[thread.id], attention)
  return { state, reason: rowReason(state, request, attention) }
}

const attentionRank = ({ state, reason }: RowStatus) => {
  if (reason !== null) return 0
  return rowEmphasis[state] === "working" ? 1 : 2
}

export const byAttention = (threads: readonly Thread[], signals: RowSignals) =>
  threads
    .map((thread) => ({ thread, rank: attentionRank(rowStatus(thread, signals)) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ thread }) => thread)

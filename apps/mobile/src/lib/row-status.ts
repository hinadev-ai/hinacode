import { type RowState, rowStatusIndicator } from "@shared/threadStatus.ts"
import { copy } from "@/lib/copy"

export type IndicatedState = keyof typeof rowStatusIndicator

export const statusLabel: Record<IndicatedState, string> = {
  running: copy("mobile_status_running"),
  background: copy("mobile_status_background"),
  awaiting_approval: copy("mobile_status_awaiting"),
  needs_you: copy("mobile_status_awaiting"),
  interrupted: copy("mobile_status_interrupted"),
  limited: copy("mobile_status_limited"),
  unseen_completed: copy("mobile_status_unseen_completed"),
  unseen_failed: copy("mobile_status_unseen_failed"),
  pr_conflicting: copy("mobile_status_pr_conflicting"),
  pr_checksFailing: copy("mobile_status_pr_checks_failing"),
  pr_changesRequested: copy("mobile_status_pr_changes_requested"),
}

export const isIndicated = (state: RowState): state is IndicatedState => state in rowStatusIndicator

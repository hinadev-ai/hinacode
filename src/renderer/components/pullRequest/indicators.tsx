import { RiGitlabFill, RiGitPullRequestLine } from "react-icons/ri"
import type {
  CheckRunStatus,
  ChecksStatus,
  MergeMethod,
  PullRequestStatus,
  ReviewStatus,
  ViewerReview,
} from "../../../shared/domain.ts"
import type { CodeHost } from "../../../shared/codeHost.ts"
import { checksIndicator as sharedChecksIndicator, pullRequestIndicator } from "../../../shared/threadStatus.ts"
import { toIcon } from "../../lib/indicators.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { CheckCircleIcon, HourglassIcon, type IconComponent, MinusCircleIcon, XCircleIcon } from "@hinacode/icons"

export const pullRequestStatusLabel = {
  draft: m.pr_state_draft,
  open: m.pr_state_open,
  merged: m.pr_state_merged,
  closed: m.pr_state_closed,
} satisfies Record<PullRequestStatus, () => string>

export const statusIndicator = {
  draft: toIcon(pullRequestIndicator.draft),
  open: toIcon(pullRequestIndicator.open),
  merged: toIcon(pullRequestIndicator.merged),
  closed: toIcon(pullRequestIndicator.closed),
} satisfies Record<PullRequestStatus, { Icon: IconComponent; className: string }>

export const reviewLabel = {
  approved: m.pr_review_approved,
  changesRequested: m.pr_review_changes_requested,
  reviewRequired: m.pr_review_required,
} satisfies Record<ReviewStatus, () => string>

const viewerReviewIndicator = {
  requested: { Icon: HourglassIcon, className: "text-attention", label: m.pr_viewer_review_requested },
  approved: { Icon: CheckCircleIcon, className: "text-success", label: m.pr_viewer_approved },
  changesRequested: { Icon: XCircleIcon, className: "text-destructive", label: m.pr_viewer_changes_requested },
} satisfies Record<ViewerReview, { Icon: IconComponent; className: string; label: () => string }>

export const checksIndicator = {
  passing: { ...toIcon(sharedChecksIndicator.passing), label: m.pr_checks_passing },
  failing: { ...toIcon(sharedChecksIndicator.failing), label: m.pr_checks_failing },
  pending: { ...toIcon(sharedChecksIndicator.pending), label: m.pr_checks_pending },
} satisfies Record<ChecksStatus, { Icon: IconComponent; className: string; label: () => string }>

export const checkRunIndicator = {
  ...checksIndicator,
  skipped: { Icon: MinusCircleIcon, className: "text-muted-foreground", label: m.pr_check_skipped },
} satisfies Record<CheckRunStatus, { Icon: IconComponent; className: string; label: () => string }>

export const mergeLabel = {
  squash: m.pr_merge_squash,
  merge: m.pr_merge_commit,
  rebase: m.pr_merge_rebase,
} satisfies Record<MergeMethod, () => string>

export function HostMark({ host }: { host: CodeHost | undefined }) {
  return host === "gitlab" ? <RiGitlabFill aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /> : null
}

export function StatusIcon({
  status,
  colored = false,
  className,
}: {
  status: PullRequestStatus | undefined
  colored?: boolean
  className?: string
}) {
  const indicator = status && statusIndicator[status]
  const Icon = indicator?.Icon ?? RiGitPullRequestLine
  return (
    <Icon
      aria-hidden
      className={cn("size-3.5 shrink-0", colored && (indicator?.className ?? "text-muted-foreground"), className)}
    />
  )
}

export function ViewerReviewBadge({ review }: { review: ViewerReview }) {
  const { Icon, className, label } = viewerReviewIndicator[review]
  return (
    <span
      className={cn("flex shrink-0 items-center gap-1 rounded-full bg-current/10 px-2 py-0.5 font-medium", className)}
    >
      <Icon aria-hidden className="size-3.5" />
      {label()}
    </span>
  )
}

export function ChecksIndicator({ checks, className }: { checks: ChecksStatus; className?: string }) {
  const { Icon, className: color, label } = checksIndicator[checks]
  return (
    <span title={label()} className="flex shrink-0">
      <Icon aria-hidden className={cn("size-3.5", color, className)} />
      <span className="sr-only">{label()}</span>
    </span>
  )
}

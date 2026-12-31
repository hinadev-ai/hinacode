import { Link, useNavigate } from "@tanstack/react-router"
import { type ReactNode, useId } from "react"
import { pullRequestNumberLabel } from "../../../shared/codeHost.ts"
import type { Project, PullRequestListItem, RepositoryPullRequests, Thread } from "../../../shared/domain.ts"
import { linearReviewUrl } from "../../../shared/github.ts"
import { isReadyToMerge } from "../../lib/pullRequestFilters.ts"
import { startThread } from "../../lib/startThread.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { useThreads } from "../../stores/threads.ts"
import { LineCounts } from "../LineCounts.tsx"
import { Avatar } from "../PullRequestMetadata.tsx"
import { Button } from "../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"
import { ChecksIndicator, HostMark, pullRequestStatusLabel, reviewLabel, StatusIcon } from "./indicators.tsx"
import { BranchIcon, ChatIcon, ExternalIcon, MoreIcon, StackIcon } from "@hinacode/icons"

export const ROW_ATTRIBUTE = "data-pull-request-row"

const DEFAULT_BRANCHES = new Set(["main", "master", "trunk", "develop"])

interface PullRequestsPageRowProps {
  readonly project: Project
  readonly repository: RepositoryPullRequests
  readonly pullRequest: PullRequestListItem
  readonly selected: boolean
  readonly linkedThreadId: string | undefined
  readonly repositoryBadge?: string | undefined
  readonly stacked?: boolean | undefined
  readonly children?: ReactNode
  readonly onSelect: (url: string) => void
}

const workspaceRefForPullRequest = (repository: RepositoryPullRequests, pullRequest: PullRequestListItem) => {
  if (repository.folder === null) return `#${pullRequest.number}`
  return repository.host === "github" ? pullRequest.url : null
}

const reviewToneClass = {
  approved: "bg-success-tint text-success",
  changesRequested: "bg-destructive-tint text-destructive",
  reviewRequired:
    "bg-muted text-muted-foreground group-hover/row:bg-background/70 group-has-aria-current/row:bg-background/70",
} as const

export function PullRequestsPageRow({
  project,
  repository,
  pullRequest,
  selected,
  linkedThreadId,
  repositoryBadge,
  stacked = false,
  children,
  onSelect,
}: PullRequestsPageRowProps) {
  const navigate = useNavigate()
  const badgesId = useId()
  const { host } = repository
  const ready = isReadyToMerge(pullRequest)
  const nonDefaultBase = stacked || !DEFAULT_BRANCHES.has(pullRequest.baseRefName)
  const ref = workspaceRefForPullRequest(repository, pullRequest)
  const branchText = nonDefaultBase
    ? `${pullRequest.baseRefName} ← ${pullRequest.headRefName}`
    : pullRequest.headRefName
  const showReadyBadge = ready && pullRequest.review !== "approved"
  const linkedThread = useThreads((state) => (linkedThreadId ? state.byId[linkedThreadId] : undefined))
  const hasBadges = Boolean(repositoryBadge || showReadyBadge || pullRequest.review)
  const hasFooter = hasBadges || linkedThread !== undefined

  return (
    <li className="flex flex-col gap-0.5 [contain-intrinsic-size:auto_4.5rem] [content-visibility:auto]">
      <div
        className={cn(
          "group/row @container/row relative flex flex-col rounded-lg px-2.5 py-2 transition-colors duration-100 hover:bg-muted has-aria-current:selected-bar has-aria-current:bg-muted motion-reduce:transition-none",
          selected && "ring-1 ring-border",
        )}
      >
        <button
          type="button"
          {...{ [ROW_ATTRIBUTE]: pullRequest.url }}
          aria-current={selected || undefined}
          aria-describedby={hasBadges ? badgesId : undefined}
          onClick={() => onSelect(pullRequest.url)}
          className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-left text-xs outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring"
        >
          <span className="flex h-5 items-center">
            <StatusIcon status={pullRequest.status} colored className="size-4" />
            <span className="sr-only">{pullRequestStatusLabel[pullRequest.status]()}</span>
          </span>
          <span className="flex min-w-0 items-center gap-1.5 [@media(hover:none)]:pe-7">
            <span className="min-w-0 flex-1 truncate text-[0.8125rem] leading-5 font-medium" title={pullRequest.title}>
              {pullRequest.title}
            </span>
            {pullRequest.checks && <ChecksIndicator checks={pullRequest.checks} />}
          </span>
          <span className="col-start-2 flex min-w-0 items-center gap-x-2 pt-0.5 text-muted-foreground">
            <span className="flex shrink-0 items-center gap-1 font-mono tabular-nums">
              <HostMark host={host} />
              {pullRequestNumberLabel(host, pullRequest.number)}
            </span>
            <span className="flex max-w-36 min-w-0 items-center gap-1" title={pullRequest.author}>
              <Avatar login={pullRequest.author} host={host} />
              <span className="min-w-0 truncate">{pullRequest.author}</span>
            </span>
            <span
              className="hidden min-w-0 flex-1 items-center gap-1 font-mono text-2xs @[26rem]/row:flex"
              title={branchText}
            >
              {nonDefaultBase ? (
                <StackIcon aria-hidden className="size-3 shrink-0 text-pr-open" />
              ) : (
                <BranchIcon aria-hidden className="size-3 shrink-0" />
              )}
              <span className="truncate">{branchText}</span>
            </span>
            {host === "github" && (
              <span className="ms-auto shrink-0">
                <LineCounts added={pullRequest.additions} removed={pullRequest.deletions} />
              </span>
            )}
          </span>
        </button>

        {hasFooter && (
          <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5 ps-6">
            {hasBadges && (
              <span id={badgesId} className="contents">
                {repositoryBadge && (
                  <span
                    className="max-w-full truncate rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground group-hover/row:bg-background/70 group-has-aria-current/row:bg-background/70"
                    title={repositoryBadge}
                  >
                    {repositoryBadge}
                  </span>
                )}
                {showReadyBadge ? (
                  <span className="shrink-0 rounded-full bg-success-tint px-1.5 py-0.5 text-2xs font-medium whitespace-nowrap text-success">
                    {m.pr_page_ready_badge()}
                  </span>
                ) : (
                  pullRequest.review && (
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-1.5 py-0.5 text-2xs font-medium whitespace-nowrap",
                        reviewToneClass[pullRequest.review],
                      )}
                    >
                      {reviewLabel[pullRequest.review]()}
                    </span>
                  )
                )}
              </span>
            )}
            {linkedThread && (
              <span className="flex min-w-24 flex-1 items-center">
                <LinkedThreadChip thread={linkedThread} />
              </span>
            )}
          </div>
        )}

        <div
          className={cn(
            "pointer-events-none absolute inset-e-1.5 top-1.5 z-10 flex items-center gap-0.5 rounded-md bg-background opacity-0 transition-opacity duration-100 motion-reduce:transition-none",
            "group-hover/row:pointer-events-auto group-hover/row:bg-muted group-hover/row:opacity-100",
            "group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100",
            "group-has-aria-current/row:bg-muted has-[[data-popup-open]]:pointer-events-auto has-[[data-popup-open]]:opacity-100",
            "[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
            "before:pointer-events-none before:absolute before:inset-y-0 before:inset-e-full before:w-5 before:bg-linear-to-l before:from-background group-hover/row:before:from-muted group-has-aria-current/row:before:from-muted",
          )}
        >
          {!linkedThreadId && ref !== null && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={m.pr_page_work_on()}
              title={m.pr_page_work_on()}
              action={() => startThread(project, navigate, { mode: "worktree", ref })}
              className="[@media(hover:none)]:hidden"
            >
              <BranchIcon aria-hidden className="size-3.5" />
            </Button>
          )}
          <RowMenu
            project={project}
            repository={repository}
            pullRequest={pullRequest}
            linkedThreadId={linkedThreadId}
          />
        </div>
      </div>
      {children}
    </li>
  )
}

function LinkedThreadChip({ thread }: { thread: Thread }) {
  const active = thread.status === "running"
  const waiting = thread.status === "awaiting_approval"
  return (
    <Link
      to="/thread/$threadId"
      params={{ threadId: thread.id }}
      title={thread.title}
      className="relative z-10 inline-flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-full bg-muted/70 px-2 text-2xs text-muted-foreground ring-1 ring-border transition-colors duration-100 outline-none group-hover/row:bg-background group-has-aria-current/row:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
    >
      {active || waiting ? (
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", active ? "bg-working" : "bg-attention")} />
      ) : (
        <ChatIcon aria-hidden className="size-3 shrink-0" />
      )}
      <span className="truncate">{thread.title}</span>
    </Link>
  )
}

function RowMenu({
  project,
  repository,
  pullRequest,
  linkedThreadId,
}: Omit<PullRequestsPageRowProps, "selected" | "onSelect" | "repositoryBadge" | "stacked" | "children">) {
  const navigate = useNavigate()
  const ref = workspaceRefForPullRequest(repository, pullRequest)
  const href = project.linearReview ? linearReviewUrl(pullRequest.url) : pullRequest.url
  const openLabel = repository.host === "gitlab" ? m.pr_open_on_gitlab() : m.pr_open_on_github()

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-xs" aria-label={m.pr_more_actions()} title={m.pr_more_actions()} />}
      >
        <MoreIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {ref !== null && (
          <DropdownMenuItem onClick={() => void startThread(project, navigate, { mode: "worktree", ref })}>
            <BranchIcon aria-hidden />
            {m.pr_page_work_on()}
          </DropdownMenuItem>
        )}
        {linkedThreadId && (
          <DropdownMenuItem
            onClick={() => void navigate({ to: "/thread/$threadId", params: { threadId: linkedThreadId } })}
          >
            <ChatIcon aria-hidden />
            {m.pr_page_open_thread()}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem render={<a href={href} target="_blank" rel="noreferrer" aria-label={openLabel} />}>
          <ExternalIcon aria-hidden />
          {openLabel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

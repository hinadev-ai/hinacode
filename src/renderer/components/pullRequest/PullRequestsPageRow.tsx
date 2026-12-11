import { Link, useNavigate } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { pullRequestNumberLabel } from "../../../shared/codeHost.ts"
import type { Project, PullRequestListItem, RepositoryPullRequests } from "../../../shared/domain.ts"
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
  approved: "bg-success/15 text-success",
  changesRequested: "bg-destructive/15 text-destructive",
  reviewRequired: "bg-muted text-muted-foreground",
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
  const { host } = repository
  const ready = isReadyToMerge(pullRequest)
  const nonDefaultBase = stacked || !DEFAULT_BRANCHES.has(pullRequest.baseRefName)
  const ref = workspaceRefForPullRequest(repository, pullRequest)

  return (
    <li className="flex flex-col gap-0.5 [contain-intrinsic-size:auto_3.5rem] [content-visibility:auto]">
      <div
        className={cn(
          "group/row relative flex items-start gap-1 rounded-lg transition-colors hover:bg-muted/70 has-aria-current:bg-muted",
          selected && "ring-1 ring-border",
        )}
      >
        <button
          type="button"
          {...{ [ROW_ATTRIBUTE]: pullRequest.url }}
          aria-current={selected || undefined}
          onClick={() => onSelect(pullRequest.url)}
          className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 rounded-lg px-2.5 py-2 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="row-span-2 flex pt-0.5">
            <StatusIcon status={pullRequest.status} colored className="size-4" />
            <span className="sr-only">{pullRequestStatusLabel[pullRequest.status]()}</span>
          </span>
          <span className="flex min-w-0 items-center gap-1.5">
            <HostMark host={host} />
            {repositoryBadge && (
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                {repositoryBadge}
              </span>
            )}
            <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
              {pullRequestNumberLabel(host, pullRequest.number)}
            </span>
            <span className="min-w-0 truncate text-[0.8125rem] font-medium" title={pullRequest.title}>
              {pullRequest.title}
            </span>
            {pullRequest.checks && <ChecksIndicator checks={pullRequest.checks} />}
          </span>
          <span className="flex min-w-0 items-center gap-2 pt-1 text-muted-foreground">
            <span className="flex shrink-0 items-center gap-1" title={pullRequest.author}>
              <Avatar login={pullRequest.author} host={host} />
              <span className="max-w-24 truncate">{pullRequest.author}</span>
            </span>
            <span
              className="flex min-w-0 shrink-2 items-center gap-1 font-mono text-2xs"
              title={
                nonDefaultBase ? `${pullRequest.baseRefName} ← ${pullRequest.headRefName}` : pullRequest.headRefName
              }
            >
              {nonDefaultBase ? (
                <StackIcon aria-hidden className="size-3 shrink-0 text-pr-open" />
              ) : (
                <BranchIcon aria-hidden className="size-3 shrink-0" />
              )}
              <span className="truncate">
                {nonDefaultBase ? `${pullRequest.baseRefName} ← ${pullRequest.headRefName}` : pullRequest.headRefName}
              </span>
            </span>
            {ready && pullRequest.review !== "approved" ? (
              <span className="shrink-0 rounded-full bg-success/15 px-1.5 py-0.5 text-2xs font-medium text-success">
                {m.pr_page_ready_badge()}
              </span>
            ) : (
              pullRequest.review && (
                <span
                  className={cn(
                    "shrink-0 rounded-full px-1.5 py-0.5 text-2xs font-medium",
                    reviewToneClass[pullRequest.review],
                  )}
                >
                  {reviewLabel[pullRequest.review]()}
                </span>
              )
            )}
            {host === "github" && (
              <span className="ms-auto shrink-0">
                <LineCounts added={pullRequest.additions} removed={pullRequest.deletions} />
              </span>
            )}
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-1 py-1.5 pe-1.5">
          {linkedThreadId ? (
            <LinkedThreadChip threadId={linkedThreadId} />
          ) : (
            ref !== null && (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.pr_page_work_on()}
                title={m.pr_page_work_on()}
                action={() => startThread(project, navigate, { mode: "worktree", ref })}
                className="opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100"
              >
                <BranchIcon aria-hidden className="size-3.5" />
              </Button>
            )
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

function LinkedThreadChip({ threadId }: { threadId: string }) {
  const thread = useThreads((state) => state.byId[threadId])
  if (thread === undefined) return null
  const active = thread.status === "running"
  const waiting = thread.status === "awaiting_approval"
  return (
    <Link
      to="/thread/$threadId"
      params={{ threadId }}
      title={thread.title}
      className="flex h-6 max-w-40 items-center gap-1.5 rounded-full bg-muted px-2 text-xs text-muted-foreground outline-none group-hover/row:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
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

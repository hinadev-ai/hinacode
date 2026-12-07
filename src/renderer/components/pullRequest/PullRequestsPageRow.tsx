import { Link, useNavigate } from "@tanstack/react-router"
import { pullRequestNumberLabel } from "../../../shared/codeHost.ts"
import type { Project, PullRequestListItem, RepositoryPullRequests } from "../../../shared/domain.ts"
import { linearReviewUrl } from "../../../shared/github.ts"
import { startThread } from "../../lib/startThread.ts"
import { m } from "../../paraglide/messages.js"
import { useThreads } from "../../stores/threads.ts"
import { LineCounts } from "../LineCounts.tsx"
import { Avatar } from "../PullRequestMetadata.tsx"
import { Button } from "../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"
import { ChecksIndicator, HostMark, pullRequestStatusLabel, reviewLabel, StatusIcon } from "./indicators.tsx"
import { BranchIcon, ChatIcon, ExternalIcon, MoreIcon } from "@hinacode/icons"

export const ROW_ATTRIBUTE = "data-pull-request-row"

interface PullRequestsPageRowProps {
  readonly project: Project
  readonly repository: RepositoryPullRequests
  readonly pullRequest: PullRequestListItem
  readonly selected: boolean
  readonly linkedThreadId: string | undefined
  readonly onSelect: (url: string) => void
}

const workspaceRef = (repository: RepositoryPullRequests, pullRequest: PullRequestListItem) => {
  if (repository.folder === null) return `#${pullRequest.number}`
  return repository.host === "github" ? pullRequest.url : null
}

export function PullRequestsPageRow({
  project,
  repository,
  pullRequest,
  selected,
  linkedThreadId,
  onSelect,
}: PullRequestsPageRowProps) {
  const { host } = repository
  return (
    <li className="group/row relative flex items-start gap-1 rounded-lg hover:bg-muted has-aria-current:bg-muted">
      <button
        type="button"
        {...{ [ROW_ATTRIBUTE]: pullRequest.url }}
        aria-current={selected || undefined}
        onClick={() => onSelect(pullRequest.url)}
        className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 rounded-lg px-2 py-1.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="row-span-2 flex pt-0.5">
          <StatusIcon status={pullRequest.status} colored className="size-4" />
          <span className="sr-only">{pullRequestStatusLabel[pullRequest.status]()}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          <HostMark host={host} />
          <span className="shrink-0 font-mono text-muted-foreground">
            {pullRequestNumberLabel(host, pullRequest.number)}
          </span>
          <span className="min-w-0 truncate text-[0.8125rem] font-medium" title={pullRequest.title}>
            {pullRequest.title}
          </span>
          {pullRequest.checks && <ChecksIndicator checks={pullRequest.checks} />}
          {host === "github" && (
            <span className="ms-auto shrink-0">
              <LineCounts added={pullRequest.additions} removed={pullRequest.deletions} />
            </span>
          )}
        </span>
        <span className="flex min-w-0 items-center gap-2.5 pt-1 text-muted-foreground">
          <span className="flex min-w-0 shrink items-center gap-1.5">
            <Avatar login={pullRequest.author} host={host} />
            <span className="truncate">{pullRequest.author}</span>
          </span>
          <span className="flex min-w-0 shrink-2 items-center gap-1 font-mono" title={pullRequest.headRefName}>
            <BranchIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{pullRequest.headRefName}</span>
          </span>
          {pullRequest.review && <span className="shrink-0">{reviewLabel[pullRequest.review]()}</span>}
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-1 py-1.5 pe-1.5">
        {linkedThreadId && <LinkedThreadChip threadId={linkedThreadId} />}
        <RowMenu project={project} repository={repository} pullRequest={pullRequest} linkedThreadId={linkedThreadId} />
      </div>
    </li>
  )
}

function LinkedThreadChip({ threadId }: { threadId: string }) {
  const title = useThreads((state) => state.byId[threadId]?.title)
  if (title === undefined) return null
  return (
    <Link
      to="/thread/$threadId"
      params={{ threadId }}
      title={title}
      className="flex h-6 max-w-40 items-center gap-1 rounded-full bg-muted px-2 text-xs text-muted-foreground outline-none group-hover/row:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ChatIcon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{title}</span>
    </Link>
  )
}

function RowMenu({
  project,
  repository,
  pullRequest,
  linkedThreadId,
}: Omit<PullRequestsPageRowProps, "selected" | "onSelect">) {
  const navigate = useNavigate()
  const ref = workspaceRef(repository, pullRequest)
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

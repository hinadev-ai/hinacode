import { useAtomValue } from "@effect/atom-react"
import { useParams } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import type { MouseEvent, ReactNode } from "react"
import type { IconType } from "react-icons"
import { RiCheckboxCircleLine, RiGithubFill, RiProhibitedLine, RiRecordCircleLine } from "react-icons/ri"
import type { Issue, IssueStatus, PullRequest } from "../../shared/domain.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { issueUrl, type PullRequestRef } from "../lib/pullRequestRefs.ts"
import { useOpenThreadEnvironment } from "../lib/environments.ts"
import { openPullRequest } from "../lib/openPullRequest.ts"
import { type EnvironmentId, issueAtom, pullRequestStatusAtom } from "../lib/rpc.ts"
import { useBotName } from "../lib/useIsChat.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { useThreads } from "../stores/threads.ts"
import {
  checksIndicator,
  pullRequestStatusLabel,
  reviewLabel,
  StatusIcon,
  statusIndicator,
} from "./pullRequest/indicators.tsx"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./ui/hover-card.tsx"
import { WithLinkIcon } from "./LinkIcon.tsx"
import { LineCounts } from "./LineCounts.tsx"
import { Skeleton } from "./ui/skeleton.tsx"

const pullRequestUrl = ({ owner, name, number }: PullRequestRef) => `https://github.com/${owner}/${name}/pull/${number}`

const opensInBrowser = (event: MouseEvent) =>
  event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey

export function PullRequestLink({
  href,
  pullRequest,
  issue = false,
  children,
}: {
  href: string
  pullRequest: PullRequestRef
  issue?: boolean
  children: ReactNode
}) {
  const environment = useOpenThreadEnvironment()
  const { threadId } = useParams({ strict: false })
  const isBot = useBotName(useThreads((state) => state.byId[threadId ?? ""]?.projectId)) !== null
  const openInApp = (event: MouseEvent) => {
    if (threadId === undefined || isBot || issue || opensInBrowser(event)) return
    event.preventDefault()
    openPullRequest(threadId, pullRequestUrl(pullRequest))
  }
  return (
    <HoverCard>
      <HoverCardTrigger
        href={href}
        target="_blank"
        rel="noreferrer"
        onClick={openInApp}
        delay={300}
        className="text-primary underline underline-offset-2"
      >
        <WithLinkIcon icon={<RiGithubFill className="block size-full" />}>{children}</WithLinkIcon>
      </HoverCardTrigger>
      <HoverCardContent align="start" className="w-80">
        <PullRequestCard pullRequest={pullRequest} href={href} environment={environment} issue={issue} />
      </HoverCardContent>
    </HoverCard>
  )
}

export function PullRequestCard({
  pullRequest,
  href,
  environment,
  issue = false,
}: {
  pullRequest: PullRequestRef
  href: string
  environment: EnvironmentId
  issue?: boolean
}) {
  const { owner, name, number } = pullRequest
  return (
    <div className="flex flex-col gap-1.5 text-xs">
      <p className="text-muted-foreground">
        {owner}/{name}{" "}
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="rounded-sm underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          #{number}
        </a>
      </p>
      {issue ? (
        <IssuePreview reference={pullRequest} environment={environment} />
      ) : (
        <PullRequestPreview reference={pullRequest} environment={environment} />
      )}
    </div>
  )
}

function PullRequestPreview({ reference, environment }: { reference: PullRequestRef; environment: EnvironmentId }) {
  const status = useAtomValue(pullRequestStatusAtom(environment, pullRequestUrl(reference)))
  return AsyncResult.builder(status)
    .onSuccess((details) => <PullRequestDetails pullRequest={details} />)
    .onError(() => <IssuePreview reference={reference} environment={environment} />)
    .orElse(() => <CardSkeleton />)
}

function IssuePreview({ reference, environment }: { reference: PullRequestRef; environment: EnvironmentId }) {
  const status = useAtomValue(issueAtom(environment, issueUrl(reference)))
  return AsyncResult.builder(status)
    .onSuccess((issue) => <IssueDetails issue={issue} />)
    .onError((error) => (
      <p className="text-muted-foreground" title={errorMessage(error)}>
        {m.pr_card_failed()}
      </p>
    ))
    .orElse(() => <CardSkeleton />)
}

function CardSkeleton() {
  return (
    <output aria-label={m.pr_card_loading()} className="flex animate-reveal flex-col gap-1.5">
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-3 w-1/2" />
      <Skeleton className="h-3 w-2/3" />
    </output>
  )
}

const issueIndicator = {
  open: { Icon: RiRecordCircleLine, className: "text-pr-open", label: m.pr_state_open },
  completed: { Icon: RiCheckboxCircleLine, className: "text-pr-merged", label: m.pr_state_closed },
  notPlanned: { Icon: RiProhibitedLine, className: "text-muted-foreground", label: m.issue_state_not_planned },
} satisfies Record<IssueStatus, { Icon: IconType; className: string; label: () => string }>

function IssueDetails({ issue: { title, status, author } }: { issue: Issue }) {
  const { Icon, className, label } = issueIndicator[status]
  return (
    <>
      <p className="line-clamp-2 text-sm font-medium">{title}</p>
      <span className={cn("flex items-center gap-1", className)}>
        <Icon aria-hidden className="size-3.5 shrink-0" />
        {label()}
      </span>
      <p className="truncate text-muted-foreground">{author}</p>
    </>
  )
}

function PullRequestDetails({ pullRequest }: { pullRequest: PullRequest }) {
  const { title, status, checks, review, author, headRefName, baseRefName, additions, deletions } = pullRequest
  const checksStatus = checks && checksIndicator[checks]
  return (
    <>
      <p className="line-clamp-2 text-sm font-medium">{title}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={cn("flex items-center gap-1", statusIndicator[status].className)}>
          <StatusIcon status={status} />
          {pullRequestStatusLabel[status]()}
        </span>
        {checksStatus && (
          <span className="flex items-center gap-1">
            <checksStatus.Icon aria-hidden className={cn("size-3.5", checksStatus.className)} />
            {checksStatus.label()}
          </span>
        )}
        {review && <span className="text-muted-foreground">{reviewLabel[review]()}</span>}
      </div>
      <p className="truncate text-muted-foreground">
        {author} · <span className="font-mono">{`${headRefName} → ${baseRefName}`}</span>
      </p>
      <p>
        <LineCounts added={additions} removed={deletions} />
      </p>
    </>
  )
}

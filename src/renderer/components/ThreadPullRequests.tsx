import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { createContext, type ReactNode, use, useEffect, useTransition } from "react"
import type { PullRequestStatus, Thread } from "../../shared/domain.ts"
import { codeHostOfUrl, pullRequestNumberLabel, repositoryOfPullRequestUrl } from "../../shared/codeHost.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { openPullRequest } from "../lib/openPullRequest.ts"
import { branchPullRequestAtom, gitHubAuthAtom, pullRequestStatusAtom, pullRequestStatusesAtom } from "../lib/rpc.ts"
import { pullRequestStacks, type StackNode } from "../lib/pullRequestStack.ts"
import { cn } from "../lib/utils.ts"
import { useOpenThreadEnvironment, useThreadEnvironment } from "../lib/environments.ts"
import { m } from "../paraglide/messages.js"
import { loadPullRequestsAtom, usePullRequests } from "../stores/pullRequests.ts"
import { recordPullRequestMeta } from "../stores/pullRequestViews.ts"
import { useUi } from "../stores/ui.ts"
import { useWorktrees } from "../stores/worktrees.ts"
import { LineCounts } from "./LineCounts.tsx"
import { Avatar } from "./PullRequestMetadata.tsx"
import { Button } from "./ui/button.tsx"
import { SkeletonList } from "./ui/skeleton.tsx"
import { EyeIcon } from "@hinacode/icons"
import {
  ChecksIndicator,
  HostMark,
  pullRequestStatusLabel,
  StatusIcon,
  ViewerReviewBadge,
} from "./pullRequest/indicators.tsx"
import { PullRequestPanel } from "./pullRequest/PullRequestPanel.tsx"
import { PanelTabStrip } from "./sidePanel/PanelTabStrip.tsx"
import { surfacePanelId, surfaceTabId, useShownSurface } from "./sidePanel/surfaces.ts"

export {
  checksIndicator,
  ChecksIndicator,
  mergeLabel,
  pullRequestStatusLabel,
  reviewLabel,
  StatusIcon,
  statusIndicator,
} from "./pullRequest/indicators.tsx"
export { Comment } from "./pullRequest/Comment.tsx"

const useThreadPullRequestUrls = (thread: Thread) => {
  const links = usePullRequests((state) => state.byThreadId[thread.id])
  const worktree = useWorktrees((state) => (thread.worktreeId ? state.byId[thread.worktreeId] : undefined))
  const live = worktree !== undefined && worktree.status !== "removed"
  const branchPullRequest = AsyncResult.getOrElse(
    useAtomValue(branchPullRequestAtom(live ? worktree.id : null)),
    () => null,
  )
  const urls = [...new Set(links?.map((link) => link.url))]
  if (branchPullRequest && !urls.includes(branchPullRequest.url)) urls.push(branchPullRequest.url)
  return { links, urls, branchPullRequest }
}

export const useLinkedPullRequestsLabel = (threadId: string) => {
  const count = usePullRequests((state) => state.byThreadId[threadId]?.length ?? 0)
  return count === 0 ? null : m.sidebar_pull_request_stack({ count })
}

export function PullRequestsHeader({ thread }: { thread: Thread }) {
  const { urls } = useThreadPullRequestUrls(thread)
  const open = useUi((state) => state.linkedPullRequestsOpen)
  const setOpen = useUi((state) => state.setLinkedPullRequestsOpen)
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 ps-2">
      <h2 className="truncate text-sm font-medium">{m.panel_tab_source_control()}</h2>
      {urls.length > 0 && (
        <Button
          variant={open ? "secondary" : "ghost"}
          size="xs"
          aria-pressed={open}
          className="ms-auto"
          action={() => setOpen(!open)}
        >
          {m.pr_tab_linked()}
          <span className="text-muted-foreground tabular-nums">{urls.length}</span>
        </Button>
      )}
    </div>
  )
}

export function ThreadPullRequests({ thread }: { thread: Thread }) {
  const threadId = thread.id
  const environment = useThreadEnvironment(threadId)
  const loadAtom = loadPullRequestsAtom(threadId)
  const load = useAtomValue(loadAtom)
  const reload = useAtomRefresh(loadAtom)
  const { links, urls, branchPullRequest } = useThreadPullRequestUrls(thread)
  const shown = useShownSurface(threadId, "pullRequests")
  const listOpen = useUi((state) => state.linkedPullRequestsOpen)
  const [, startTransition] = useTransition()

  if (!links) {
    return AsyncResult.builder(load)
      .onError((error) => (
        <div role="alert" className="flex items-center gap-2">
          <p className="min-w-0 flex-1 text-xs wrap-anywhere text-destructive">
            {m.pr_links_failed({ message: errorMessage(error) })}
          </p>
          <Button variant="outline" size="xs" onClick={reload}>
            {m.common_retry()}
          </Button>
        </div>
      ))
      .orElse(() => <SkeletonList label={m.pr_links_loading()} rows={2} rowClassName="h-4" />)
  }

  const selected = (shown?.kind === "pull-request" ? shown.url : undefined) ?? branchPullRequest?.url ?? urls.at(-1)
  const watched = new Set(links.filter((link) => link.watch !== null).map((link) => link.url))

  if (selected === undefined) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-xs text-muted-foreground">{m.pr_links_empty()}</p>
        <GitHubAuthHint />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {listOpen ? (
        <LinkedPullRequests
          urls={urls}
          selected={selected}
          watched={watched}
          onSelect={(url) => startTransition(() => openPullRequest(threadId, url))}
        />
      ) : shown ? (
        <>
          <PanelTabStrip thread={thread} host="pullRequests" />
          <div
            id={surfacePanelId(threadId, "pullRequests")}
            role="tabpanel"
            aria-labelledby={surfaceTabId(threadId, shown.id)}
          >
            <PullRequestPanel key={selected} url={selected} environment={environment} threadId={threadId} />
          </div>
        </>
      ) : (
        <PullRequestPanel key={selected} url={selected} environment={environment} threadId={threadId} />
      )}
      <GitHubAuthHint />
    </div>
  )
}

interface LinkedList {
  readonly selected: string
  readonly watched: ReadonlySet<string>
  readonly order: ReadonlyMap<string, number>
  readonly onSelect: (url: string) => void
}

const LinkedListContext = createContext<LinkedList | null>(null)

const flatten = (stacks: ReadonlyArray<StackNode>): ReadonlyArray<string> =>
  stacks.flatMap((stack) => [stack.url, ...flatten(stack.children)])

const ENTRANCE_STAGGER_MS = 25

function LinkedPullRequests({
  urls,
  selected,
  watched,
  onSelect,
}: {
  urls: ReadonlyArray<string>
  selected: string
  watched: ReadonlySet<string>
  onSelect: (url: string) => void
}) {
  const environment = useOpenThreadEnvironment()
  const branches = useAtomValue(pullRequestStatusesAtom(environment, urls))
  const stacks = pullRequestStacks(urls, branches)
  const list: LinkedList = {
    selected,
    watched,
    order: new Map(flatten(stacks).map((url, index) => [url, index])),
    onSelect,
  }
  return (
    <LinkedListContext value={list}>
      <PullRequestTree stacks={stacks} />
    </LinkedListContext>
  )
}

function PullRequestTree({ stacks, nested = false }: { stacks: ReadonlyArray<StackNode>; nested?: boolean }) {
  return (
    <ul className={cn("flex flex-col gap-0.5", nested && "ms-4 border-s ps-2")}>
      {stacks.map((stack) => (
        <LinkedPullRequestRow key={stack.url} url={stack.url}>
          {stack.children.length > 0 && <PullRequestTree stacks={stack.children} nested />}
        </LinkedPullRequestRow>
      ))}
    </ul>
  )
}

function LinkedPullRequestRow({ url, children }: { url: string; children: ReactNode }) {
  const list = use(LinkedListContext)
  const environment = useOpenThreadEnvironment()
  const status = useAtomValue(pullRequestStatusAtom(environment, url))
  const pullRequest = AsyncResult.isSuccess(status) ? status.value : undefined
  useEffect(() => {
    if (!pullRequest) return
    recordPullRequestMeta([[url, { status: pullRequest.status, title: pullRequest.title, checks: pullRequest.checks }]])
  }, [url, pullRequest])
  if (list === null) return null
  const selected = list.selected === url
  const host = codeHostOfUrl(url)

  return (
    <li
      className="flex animate-fade-in flex-col gap-0.5 [animation-fill-mode:backwards] motion-reduce:animate-none"
      style={{ animationDelay: `${(list.order.get(url) ?? 0) * ENTRANCE_STAGGER_MS}ms` }}
    >
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={() => list.onSelect(url)}
        className="@container/row relative isolate grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-2 rounded-lg px-2 py-1.5 text-left text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-current:selected-bar aria-current:bg-muted"
      >
        <span className="flex h-5 items-center">
          <ChangingStatusIcon status={pullRequest?.status} />
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-[0.8125rem] leading-5 font-medium" title={pullRequest?.title}>
            {pullRequest?.title ?? "…"}
          </span>
          {pullRequest?.checks && <ChecksIndicator checks={pullRequest.checks} />}
          {list.watched.has(url) && (
            <span title={m.pr_watching()} className="flex shrink-0">
              <EyeIcon aria-hidden className="size-3.5 text-muted-foreground" />
              <span className="sr-only">{m.pr_watching()}</span>
            </span>
          )}
        </span>
        {pullRequest && (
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
              className="hidden min-w-0 shrink-2 truncate font-mono text-2xs @[24rem]/row:inline"
              title={repositoryOfPullRequestUrl(url)}
            >
              {repositoryOfPullRequestUrl(url)}
            </span>
            <span
              className="hidden min-w-0 flex-1 truncate font-mono text-2xs @[28rem]/row:inline"
              title={`${pullRequest.baseRefName} ← ${pullRequest.headRefName}`}
            >
              {m.pr_branches_into({ base: pullRequest.baseRefName, head: pullRequest.headRefName })}
            </span>
            <span className="ms-auto shrink-0">
              <LineCounts added={pullRequest.additions} removed={pullRequest.deletions} />
            </span>
          </span>
        )}
        {pullRequest?.viewerReview && (
          <span className="col-start-2 flex min-w-0 flex-wrap items-center gap-1.5 pt-1">
            <ViewerReviewBadge review={pullRequest.viewerReview} />
          </span>
        )}
      </button>
      {children}
    </li>
  )
}

function ChangingStatusIcon({ status }: { status: PullRequestStatus | undefined }) {
  return (
    <span className="relative flex size-4">
      <span key={status ?? "loading"} className="flex animate-fade-in motion-reduce:animate-none">
        <StatusIcon status={status} colored className="size-4" />
        <span className="sr-only">{status && pullRequestStatusLabel[status]()}</span>
      </span>
    </span>
  )
}

function GitHubAuthHint() {
  const environment = useOpenThreadEnvironment()
  const auth = useAtomValue(gitHubAuthAtom(environment))
  if (!AsyncResult.isSuccess(auth)) return null
  switch (auth.value.type) {
    case "missing":
      return <p className="text-xs text-muted-foreground">{m.pr_gh_missing()}</p>
    case "signedOut":
      return (
        <p className="text-xs text-muted-foreground">
          {m.pr_gh_signed_out_before()} <code className="font-mono text-foreground">gh auth login</code>{" "}
          {m.pr_gh_signed_out_after()}
        </p>
      )
    case "signedIn":
      return null
  }
}

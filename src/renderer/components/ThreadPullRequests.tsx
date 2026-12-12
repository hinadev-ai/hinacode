import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { createContext, type ReactNode, use, useEffect, useTransition } from "react"
import type { PullRequest, PullRequestStatus, Thread } from "../../shared/domain.ts"
import { codeHostOfUrl, pullRequestNumberLabel, repositoryOfPullRequestUrl } from "../../shared/codeHost.ts"
import { combinedStatus } from "../../shared/threadStatus.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { openPullRequest } from "../lib/openPullRequest.ts"
import {
  branchPullRequestAtom,
  branchPullRequestsAtom,
  gitHubAuthAtom,
  projectRepositoriesAtom,
  pullRequestStatusAtom,
  pullRequestStatusesAtom,
} from "../lib/rpc.ts"
import { pullRequestStacks, type StackNode } from "../lib/pullRequestStack.ts"
import { cn } from "../lib/utils.ts"
import { useOpenThreadEnvironment, useThreadEnvironment } from "../lib/environments.ts"
import { m } from "../paraglide/messages.js"
import { loadPullRequestsAtom, usePullRequests } from "../stores/pullRequests.ts"
import { recordPullRequestMeta } from "../stores/pullRequestViews.ts"
import { selectThread, useThreads } from "../stores/threads.ts"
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

export type CombinedStatus = NonNullable<ReturnType<typeof combinedStatus>>

export const useCombinedStatus = (threadId: string, pullRequests: ReadonlyArray<PullRequest | undefined>) => {
  const worktreeId = useThreads((state) => selectThread(threadId)(state)?.worktreeId ?? null)
  const branch = useWorktrees((state) => (worktreeId === null ? undefined : state.byId[worktreeId]?.branch))
  const own = pullRequests.filter(
    (pullRequest): pullRequest is PullRequest => pullRequest !== undefined && pullRequest.headRefName === branch,
  )
  return own.length > 1 ? combinedStatus(own) : undefined
}

export const combinedStatusLabel = ({ status, checks }: CombinedStatus) =>
  checks === "failing"
    ? m.pr_combined_checks_failing({ state: pullRequestStatusLabel[status]() })
    : pullRequestStatusLabel[status]()

const noBranchPullRequests: ReadonlyArray<{ readonly name: string; readonly pullRequest: PullRequest }> = []

const useThreadPullRequestUrls = (thread: Thread) => {
  const links = usePullRequests((state) => state.byThreadId[thread.id])
  const worktree = useWorktrees((state) => (thread.worktreeId ? state.byId[thread.worktreeId] : undefined))
  const live = worktree !== undefined && worktree.status !== "removed" ? worktree : undefined
  const multiRepository = live !== undefined && live.repositories.length > 0
  const singlePullRequest = AsyncResult.getOrElse(
    useAtomValue(branchPullRequestAtom(live && !multiRepository ? live.id : null)),
    () => null,
  )
  const repositoryPullRequests = AsyncResult.getOrElse(
    useAtomValue(branchPullRequestsAtom(multiRepository ? live.id : null)),
    () => noBranchPullRequests,
  )
  const branchPullRequests = singlePullRequest
    ? [singlePullRequest]
    : repositoryPullRequests.map(({ pullRequest }) => pullRequest)
  const urls = [...new Set(links?.map((link) => link.url))]
  for (const { url } of branchPullRequests) if (!urls.includes(url)) urls.push(url)
  const repositories = multiRepository
    ? {
        projectId: live.projectId,
        names: live.repositories.map(({ name }) => name),
        known: new Map(repositoryPullRequests.map(({ name, pullRequest }) => [pullRequest.url, name])),
      }
    : null
  return { links, urls, branchPullRequest: branchPullRequests[0] ?? null, repositories }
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
  const { links, urls, branchPullRequest, repositories } = useThreadPullRequestUrls(thread)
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
          repositories={repositories}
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

interface ThreadRepositories {
  readonly projectId: string
  readonly names: ReadonlyArray<string>
  readonly known: ReadonlyMap<string, string>
}

function LinkedPullRequests({
  urls,
  selected,
  watched,
  onSelect,
  repositories,
}: {
  urls: ReadonlyArray<string>
  selected: string
  watched: ReadonlySet<string>
  onSelect: (url: string) => void
  repositories: ThreadRepositories | null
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
      {repositories === null ? (
        <PullRequestTree stacks={stacks} />
      ) : (
        <RepositoryGroups repositories={repositories} urls={urls} branches={branches} />
      )}
    </LinkedListContext>
  )
}

function RepositoryGroups({
  repositories,
  urls,
  branches,
}: {
  repositories: ThreadRepositories
  urls: ReadonlyArray<string>
  branches: ReadonlyArray<PullRequest | undefined>
}) {
  const listed = AsyncResult.getOrElse(useAtomValue(projectRepositoriesAtom(repositories.projectId)), () => [])
  const byRemote = new Map(
    listed.flatMap(({ name, remote }) =>
      remote !== null && repositories.names.includes(name) ? [[remote, name]] : [],
    ),
  )
  const repositoryOf = (url: string) =>
    repositories.known.get(url) ?? byRemote.get(repositoryOfPullRequestUrl(url).toLowerCase()) ?? null
  const groups = [...repositories.names, null]
    .map((name) => ({ name, urls: urls.filter((url) => repositoryOf(url) === name) }))
    .filter((group) => group.urls.length > 0)
  return (
    <div className="flex flex-col gap-3">
      {groups.map((group) => (
        <RepositoryGroup
          key={group.name ?? ""}
          name={group.name}
          stacks={pullRequestStacks(
            group.urls,
            group.urls.map((url) => branches[urls.indexOf(url)]),
          )}
        />
      ))}
    </div>
  )
}

function RepositoryGroup({ name, stacks }: { name: string | null; stacks: ReadonlyArray<StackNode> }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-0.5">
      <legend
        className={cn("mb-0.5 truncate px-2 text-xs font-medium text-muted-foreground", name !== null && "font-mono")}
        title={name ?? undefined}
      >
        {name ?? m.pr_repository_other()}
      </legend>
      <PullRequestTree stacks={stacks} />
    </fieldset>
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
        className="relative isolate grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 rounded-lg px-2 py-1.5 text-left text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-current:bg-muted"
      >
        <span className="row-span-2 flex pt-0.5">
          <ChangingStatusIcon status={pullRequest?.status} />
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          <HostMark host={host} />
          <span className="shrink-0 font-mono text-muted-foreground">
            {pullRequest ? pullRequestNumberLabel(host, pullRequest.number) : "…"}
          </span>
          <span className="min-w-0 truncate text-[0.8125rem] font-medium" title={pullRequest?.title}>
            {pullRequest?.title}
          </span>
          {pullRequest?.checks && <ChecksIndicator checks={pullRequest.checks} />}
          {list.watched.has(url) && (
            <span title={m.pr_watching()} className="flex shrink-0">
              <EyeIcon aria-hidden className="size-3.5 text-muted-foreground" />
              <span className="sr-only">{m.pr_watching()}</span>
            </span>
          )}
          {pullRequest && (
            <span className="ms-auto shrink-0">
              <LineCounts added={pullRequest.additions} removed={pullRequest.deletions} />
            </span>
          )}
        </span>
        {pullRequest && (
          <span className="col-start-2 overflow-hidden">
            <span className="flex min-w-0 items-center gap-2.5 pt-1 text-muted-foreground">
              {pullRequest.viewerReview && <ViewerReviewBadge review={pullRequest.viewerReview} />}
              <span className="flex shrink-0 items-center gap-1.5">
                <Avatar login={pullRequest.author} host={host} />
                {pullRequest.author}
              </span>
              <span className="min-w-0 shrink-2 truncate font-mono" title={repositoryOfPullRequestUrl(url)}>
                {repositoryOfPullRequestUrl(url)}
              </span>
              <span
                className="min-w-0 truncate font-mono"
                title={`${pullRequest.baseRefName} ← ${pullRequest.headRefName}`}
              >
                {m.pr_branches_into({ base: pullRequest.baseRefName, head: pullRequest.headRefName })}
              </span>
            </span>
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

import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult, Atom } from "effect/reactivity"
import { RiGitCommitLine } from "react-icons/ri"
import type { PullRequestComment, PullRequestCommit, PullRequestDetail } from "../../../shared/domain.ts"
import { call, type EnvironmentId, familyOf } from "../../lib/rpc.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import { SkeletonList } from "../ui/skeleton.tsx"
import { ErrorNotice } from "../ErrorNotice.tsx"
import { ChatIcon } from "@hinacode/icons"
import { RelativeTime } from "./Comment.tsx"
import { usePanelScope } from "./panelScope.ts"

const pullRequestTimelineAtom = familyOf((environment: EnvironmentId, url: string, _forHead: string) =>
  Atom.make(call("github.pullRequestTimeline", { url }, { environment })).pipe(Atom.setIdleTTL("10 minutes")),
)

type TimelineEvent =
  | { readonly kind: "commit"; readonly at: string; readonly commit: PullRequestCommit }
  | { readonly kind: "comment"; readonly at: string; readonly comment: PullRequestComment }

const newestFirst = (commits: ReadonlyArray<PullRequestCommit>, comments: ReadonlyArray<PullRequestComment>) =>
  [
    ...commits.map((commit): TimelineEvent => ({ kind: "commit", at: commit.committedAt, commit })),
    ...comments.map((comment): TimelineEvent => ({ kind: "comment", at: comment.createdAt, comment })),
  ].toSorted((a, b) => b.at.localeCompare(a.at))

const firstLine = (text: string) =>
  text
    .replaceAll(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? ""

export function PullRequestTimeline({ pullRequest }: { pullRequest: PullRequestDetail }) {
  const { environment } = usePanelScope()
  const timelineAtom = pullRequestTimelineAtom(environment, pullRequest.url, pullRequest.head)
  const timeline = useAtomValue(timelineAtom)
  const retry = useAtomRefresh(timelineAtom)

  return AsyncResult.builder(timeline)
    .onSuccess(({ commits }) => {
      const events = newestFirst(commits, pullRequest.comments)
      if (events.length === 0) return <p className="text-xs text-muted-foreground">{m.pr_timeline_empty()}</p>
      return (
        <ol aria-label={m.pr_tab_timeline()} className="flex flex-col gap-1">
          {events.map((event) =>
            event.kind === "commit" ? (
              <CommitRow key={`commit:${event.commit.oid}`} commit={event.commit} />
            ) : (
              <CommentRow key={`comment:${event.comment.id}`} comment={event.comment} />
            ),
          )}
        </ol>
      )
    })
    .onError((error) => (
      <div className="flex items-start gap-2">
        <ErrorNotice
          cause={error}
          describe={(message) => m.pr_timeline_failed({ message })}
          className="min-w-0 flex-1"
        />
        <Button variant="outline" size="xs" onClick={retry}>
          {m.common_retry()}
        </Button>
      </div>
    ))
    .orElse(() => <SkeletonList label={m.pr_timeline_loading()} rows={4} rowClassName="h-4" />)
}

const rowClassName = "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 py-1 text-xs"
const linkClassName =
  "rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"

function CommitRow({ commit }: { commit: PullRequestCommit }) {
  return (
    <li className={rowClassName}>
      <RiGitCommitLine aria-hidden className="size-3.5 text-muted-foreground" />
      <span className="flex min-w-0 items-center gap-2">
        <a href={commit.url} target="_blank" rel="noreferrer" className={cn("shrink-0 font-mono", linkClassName)}>
          {commit.oid.slice(0, 7)}
        </a>
        <span className="min-w-0 truncate" title={commit.headline}>
          {commit.headline}
        </span>
        <span className="shrink-0 text-muted-foreground">{commit.author}</span>
      </span>
      <span className="text-muted-foreground">
        <RelativeTime at={commit.committedAt} />
      </span>
    </li>
  )
}

function CommentRow({ comment }: { comment: PullRequestComment }) {
  const excerpt = firstLine(comment.body)
  return (
    <li className={rowClassName}>
      <ChatIcon aria-hidden className="size-3.5 text-muted-foreground" />
      <span className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 font-medium">{comment.author}</span>
        <span className="min-w-0 truncate text-muted-foreground" title={excerpt}>
          {excerpt}
        </span>
      </span>
      <a href={comment.url} target="_blank" rel="noreferrer" className={cn("text-muted-foreground", linkClassName)}>
        <RelativeTime at={comment.createdAt} />
      </a>
    </li>
  )
}

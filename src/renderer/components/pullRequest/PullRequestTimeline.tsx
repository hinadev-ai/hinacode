import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult, Atom } from "effect/reactivity"
import { useState, useTransition } from "react"
import { RiGitCommitLine } from "react-icons/ri"
import type { PullRequestComment, PullRequestCommit, PullRequestDetail } from "../../../shared/domain.ts"
import { call, type EnvironmentId, familyOf } from "../../lib/rpc.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { ErrorNotice } from "../ErrorNotice.tsx"
import { Badge } from "../ui/badge.tsx"
import { Button } from "../ui/button.tsx"
import { SkeletonList } from "../ui/skeleton.tsx"
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs.tsx"
import { ChatIcon, ChevronRightIcon, RobotIcon } from "@hinacode/icons"
import { cleanExcerpt, type TimelineFilter, timelineGroups } from "../../../shared/pullRequestTimeline.ts"
import { commentLocation, RelativeTime } from "./Comment.tsx"
import { usePanelScope } from "./panelScope.ts"

const pullRequestTimelineAtom = familyOf((environment: EnvironmentId, url: string, _forHead: string) =>
  Atom.make(call("github.pullRequestTimeline", { url }, { environment })).pipe(Atom.setIdleTTL("10 minutes")),
)

export function PullRequestTimeline({ pullRequest }: { pullRequest: PullRequestDetail }) {
  const { environment } = usePanelScope()
  const timelineAtom = pullRequestTimelineAtom(environment, pullRequest.url, pullRequest.head)
  const timeline = useAtomValue(timelineAtom)
  const retry = useAtomRefresh(timelineAtom)
  const [filter, setFilter] = useState<TimelineFilter>("all")
  const [, startTransition] = useTransition()

  return AsyncResult.builder(timeline)
    .onSuccess(({ commits }) => {
      if (commits.length === 0 && pullRequest.comments.length === 0)
        return <p className="text-xs text-muted-foreground">{m.pr_timeline_empty()}</p>
      const groups = timelineGroups(commits, pullRequest.comments, filter)
      return (
        <div className="flex flex-col gap-3">
          <Tabs value={filter} changeAction={(next: TimelineFilter) => startTransition(() => setFilter(next))}>
            <TabsList aria-label={m.pr_timeline_filter_label()} className="h-7">
              <TabsTrigger value="all" className="px-2.5 text-xs">
                {m.pr_timeline_filter_all()}
              </TabsTrigger>
              <TabsTrigger value="humans" className="px-2.5 text-xs">
                {m.pr_timeline_filter_humans()}
              </TabsTrigger>
              <TabsTrigger value="commits" className="px-2.5 text-xs">
                {m.pr_timeline_filter_commits()}
              </TabsTrigger>
            </TabsList>
          </Tabs>
          {groups.length === 0 ? (
            <p className="text-xs text-muted-foreground">{m.pr_timeline_empty()}</p>
          ) : (
            <ol aria-label={m.pr_tab_timeline()} className="relative flex flex-col">
              {groups.map((group, index) => {
                const last = index === groups.length - 1
                if (group.kind === "commit") {
                  return <CommitRow key={`commit:${group.commit.oid}`} commit={group.commit} last={last} />
                }
                if (group.kind === "bots") {
                  return <BotGroupRow key={`bots:${group.id}`} comments={group.comments} last={last} />
                }
                return <CommentRow key={`comment:${group.comment.id}`} comment={group.comment} last={last} />
              })}
            </ol>
          )}
        </div>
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

const linkClassName =
  "rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"

function TimelineNode({ icon, last, children }: { icon: React.ReactNode; last: boolean; children: React.ReactNode }) {
  return (
    <li className="relative flex min-w-0 gap-2.5 pb-3 last:pb-0">
      {!last && <span aria-hidden className="absolute top-5 bottom-0 left-[9px] w-px bg-border" />}
      <span className="relative z-10 flex size-5 shrink-0 items-center justify-center rounded-full border border-border bg-background text-muted-foreground">
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 pt-0.5 text-xs">{children}</div>
    </li>
  )
}

function CommitRow({ commit, last }: { commit: PullRequestCommit; last: boolean }) {
  return (
    <TimelineNode icon={<RiGitCommitLine aria-hidden className="size-3" />} last={last}>
      <div className="flex min-w-0 items-center gap-2">
        <a
          href={commit.url}
          target="_blank"
          rel="noreferrer"
          className={cn("shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-2xs", linkClassName)}
        >
          {commit.oid.slice(0, 7)}
        </a>
        <span className="min-w-0 flex-1 truncate font-medium" title={commit.headline}>
          {commit.headline}
        </span>
        <span className="shrink-0 text-muted-foreground">{commit.author}</span>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          <RelativeTime at={commit.committedAt} />
        </span>
      </div>
    </TimelineNode>
  )
}

function CommentRow({ comment, last }: { comment: PullRequestComment; last: boolean }) {
  const excerpt = cleanExcerpt(comment.body)
  const where = commentLocation(comment)
  return (
    <TimelineNode icon={<ChatIcon aria-hidden className="size-3 text-foreground" />} last={last}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 font-medium">{comment.author}</span>
        {where && (
          <Badge variant="secondary" className="h-4 max-w-44 shrink truncate px-1.5 font-mono text-[0.625rem]">
            {where}
          </Badge>
        )}
        <a
          href={comment.url}
          target="_blank"
          rel="noreferrer"
          className={cn("ms-auto shrink-0 text-muted-foreground tabular-nums", linkClassName)}
        >
          <RelativeTime at={comment.createdAt} />
        </a>
      </div>
      {excerpt !== "" && (
        <p className="truncate text-muted-foreground" title={excerpt}>
          {excerpt}
        </p>
      )}
    </TimelineNode>
  )
}

function BotGroupRow({ comments, last }: { comments: ReadonlyArray<PullRequestComment>; last: boolean }) {
  const [open, setOpen] = useState(false)
  const [, startTransition] = useTransition()

  if (comments.length === 1) {
    const single = comments[0]!
    const excerpt = cleanExcerpt(single.body)
    if (excerpt !== "") {
      return (
        <TimelineNode icon={<RobotIcon aria-hidden className="size-3" />} last={last}>
          <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
            <span className="shrink-0 font-medium">{single.author}</span>
            <span className="min-w-0 flex-1 truncate" title={excerpt}>
              {excerpt}
            </span>
            <a
              href={single.url}
              target="_blank"
              rel="noreferrer"
              className={cn("shrink-0 tabular-nums", linkClassName)}
            >
              <RelativeTime at={single.createdAt} />
            </a>
          </div>
        </TimelineNode>
      )
    }
  }

  const authors = [...new Set(comments.map((comment) => comment.author))].join(", ")
  const newest = comments[0]!

  return (
    <TimelineNode icon={<RobotIcon aria-hidden className="size-3" />} last={last}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => startTransition(() => setOpen(!open))}
        className="group/bot flex min-w-0 items-center gap-1.5 rounded-sm text-left text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRightIcon
          aria-hidden
          className="size-3 shrink-0 transition-transform group-aria-expanded/bot:rotate-90 motion-reduce:transition-none"
        />
        <span className="shrink-0 font-medium">{m.pr_timeline_bot_updates({ count: String(comments.length) })}</span>
        <span className="min-w-0 flex-1 truncate" title={authors}>
          {authors}
        </span>
        <span className="shrink-0 tabular-nums">
          <RelativeTime at={newest.createdAt} />
        </span>
      </button>
      {open && (
        <ul className="mt-1.5 flex flex-col gap-1 border-s border-border ps-2.5 text-muted-foreground">
          {comments.map((comment) => {
            const excerpt = cleanExcerpt(comment.body)
            return (
              <li key={comment.id} className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 font-medium">{comment.author}</span>
                <span className="min-w-0 flex-1 truncate" title={excerpt}>
                  {excerpt || m.pr_comment_bot()}
                </span>
                <a
                  href={comment.url}
                  target="_blank"
                  rel="noreferrer"
                  className={cn("shrink-0 tabular-nums", linkClassName)}
                >
                  <RelativeTime at={comment.createdAt} />
                </a>
              </li>
            )
          })}
        </ul>
      )}
    </TimelineNode>
  )
}

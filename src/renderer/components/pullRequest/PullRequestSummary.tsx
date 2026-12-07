import { type ReactNode, useId, useLayoutEffect, useRef, useState, useTransition } from "react"
import { toast } from "sonner"
import type { PullRequestComment, PullRequestDetail, ReviewVerdict } from "../../../shared/domain.ts"
import { codeHostName, codeHostOfUrl } from "../../../shared/codeHost.ts"
import { addressReviewPrompt, fixChecksPrompt, resolveConflictsPrompt } from "../../../shared/pullRequestPrompts.ts"
import { isOpen } from "../../../shared/threadStatus.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise } from "../../lib/rpc.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import {
  toggleOpenThread,
  updatePullRequestView,
  usePullRequestView,
  usePullRequestViews,
} from "../../stores/pullRequestViews.ts"
import { type PullRequestSection, useUi } from "../../stores/ui.ts"
import { Button } from "../ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { ChevronRightIcon } from "@hinacode/icons"
import { Comment, commentLocation, FoldedMarkdown } from "./Comment.tsx"
import { checkRunIndicator, ChecksIndicator } from "./indicators.tsx"
import { useCanWrite, useGitHubLogin, useLoadedHead, usePanelScope } from "./panelScope.ts"

export function PullRequestSummary({ pullRequest }: { pullRequest: PullRequestDetail }) {
  const ref = useRestoredScroll(pullRequest.url)
  return (
    <div ref={ref} className="flex flex-col gap-4">
      <Attention pullRequest={pullRequest} />
      <ChecksSection pullRequest={pullRequest} />
      <Section id="description" title={m.pr_description()}>
        {pullRequest.body.trim() === "" ? (
          <p className="text-xs text-muted-foreground">{m.pr_description_empty()}</p>
        ) : (
          <FoldedMarkdown text={pullRequest.body} className="prose-sm" foldedClassName="max-h-48" />
        )}
      </Section>
      <CommentsSection pullRequest={pullRequest} />
    </div>
  )
}

const scrollParent = (element: HTMLElement | null) => {
  for (let parent = element?.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent)
    if (overflowY === "auto" || overflowY === "scroll") return parent
  }
  return null
}

const useRestoredScroll = (url: string) => {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const scroller = scrollParent(ref.current)
    if (!scroller) return
    scroller.scrollTop = usePullRequestViews.getState().byUrl[url]?.scrollTop ?? 0
    const remember = () => updatePullRequestView(url, { scrollTop: scroller.scrollTop })
    scroller.addEventListener("scroll", remember, { passive: true })
    return () => scroller.removeEventListener("scroll", remember)
  }, [url])
  return ref
}

function Attention({ pullRequest }: { pullRequest: PullRequestDetail }) {
  if (!isOpen(pullRequest.status)) return null
  const failing = pullRequest.checkRuns.filter((run) => run.status === "failing")
  const conflicting = pullRequest.mergeable === "conflicting"
  const changesRequested = pullRequest.review === "changesRequested"
  if (failing.length === 0 && !conflicting && !changesRequested) return null

  return (
    <div className="flex flex-col gap-2">
      {conflicting && (
        <Callout tone="warning" message={m.pr_conflicts({ base: pullRequest.baseRef })}>
          <AskAgentButton prompt={resolveConflictsPrompt(pullRequest)} label={m.pr_resolve_conflicts()} />
        </Callout>
      )}
      {failing.length > 0 && (
        <Callout tone="danger" message={m.pr_checks_failing_count({ count: failing.length })}>
          <AskAgentButton prompt={fixChecksPrompt(pullRequest)} label={m.pr_fix_checks()} />
        </Callout>
      )}
      {changesRequested && (
        <Callout tone="warning" message={m.pr_changes_requested()}>
          <AskAgentButton prompt={addressReviewPrompt(pullRequest)} label={m.pr_address_review()} />
        </Callout>
      )}
    </div>
  )
}

const calloutTone = {
  warning: "border-attention/30 bg-attention/10",
  danger: "border-destructive/30 bg-destructive/10",
} as const

function Callout({
  tone,
  message,
  children,
}: {
  tone: keyof typeof calloutTone
  message: string
  children: ReactNode
}) {
  return (
    <div className={cn("flex flex-col items-start gap-2 rounded-md border p-2.5", calloutTone[tone])}>
      <p className="text-xs">{message}</p>
      {children}
    </div>
  )
}

function AskAgentButton({ prompt, label }: { prompt: string; label: string }) {
  const { threadId } = usePanelScope()
  const [pending, startTransition] = useTransition()
  const [state, setState] = useState<{ type: "idle" } | { type: "sent" } | { type: "failed"; message: string }>({
    type: "idle",
  })
  if (threadId === null) return null

  const send = () =>
    startTransition(async () => {
      try {
        await callPromise("threads.steer", { threadId, text: prompt })
        setState({ type: "sent" })
      } catch (cause) {
        setState({ type: "failed", message: errorMessage(cause) })
      }
    })

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="xs" disabled={pending} onClick={send}>
        {label}
      </Button>
      {state.type === "sent" && <output className="text-xs text-muted-foreground">{m.pr_sent_to_agent()}</output>}
      {state.type === "failed" && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {state.message}
        </p>
      )}
    </div>
  )
}

function ChecksSection({ pullRequest }: { pullRequest: PullRequestDetail }) {
  if (pullRequest.checkRuns.length === 0) return null
  const ran = pullRequest.checkRuns.filter((run) => run.status !== "skipped")
  const skipped = pullRequest.checkRuns.length - ran.length

  return (
    <Section
      id="checks"
      title={m.pr_checks()}
      summary={pullRequest.checks && <ChecksIndicator checks={pullRequest.checks} />}
    >
      <ul className="flex flex-col gap-0.5">
        {ran.map((run, index) => {
          const { Icon, className, label } = checkRunIndicator[run.status]
          return (
            <li
              key={`${index}:${run.name}`}
              className={cn(
                "flex min-w-0 items-center gap-2 text-xs",
                run.status === "failing" ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <Icon aria-label={label()} className={cn("size-3.5 shrink-0", className)} />
              {run.url ? (
                <a
                  href={run.url}
                  target="_blank"
                  rel="noreferrer"
                  title={run.name}
                  className="min-w-0 truncate rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {run.name}
                </a>
              ) : (
                <span className="min-w-0 truncate" title={run.name}>
                  {run.name}
                </span>
              )}
            </li>
          )
        })}
      </ul>
      {skipped > 0 && <p className="text-xs text-muted-foreground">{m.pr_checks_skipped_count({ count: skipped })}</p>}
    </Section>
  )
}

interface CommentGroup {
  readonly comment: PullRequestComment
  readonly replies: Array<PullRequestComment>
}

const groupThreads = (comments: ReadonlyArray<PullRequestComment>) => {
  const groups: Array<CommentGroup> = []
  const threads = new Map<string, CommentGroup>()
  for (const comment of comments) {
    const thread = comment.reviewThread && threads.get(comment.reviewThread.id)
    if (thread) {
      thread.replies.push(comment)
      continue
    }
    const group = { comment, replies: [] }
    groups.push(group)
    if (comment.reviewThread) threads.set(comment.reviewThread.id, group)
  }
  return groups
}

function CommentsSection({ pullRequest }: { pullRequest: PullRequestDetail }) {
  const { comments } = pullRequest
  return (
    <Section
      id="comments"
      title={m.pr_comments()}
      summary={<span className="font-normal tabular-nums">{comments.length}</span>}
    >
      {comments.length === 0 ? (
        <p className="text-xs text-muted-foreground">{m.pr_comments_empty()}</p>
      ) : (
        <ol className="flex flex-col gap-5">
          {groupThreads(comments).map((group) =>
            group.comment.reviewThread ? (
              <ReviewThread
                key={group.comment.id}
                url={pullRequest.url}
                thread={group.comment.reviewThread}
                group={group}
              />
            ) : (
              <Comment key={group.comment.id} comment={group.comment} />
            ),
          )}
        </ol>
      )}
      <CommentComposer pullRequest={pullRequest} />
    </Section>
  )
}

function ReviewThread({
  url,
  thread,
  group,
}: {
  url: string
  thread: NonNullable<PullRequestComment["reviewThread"]>
  group: CommentGroup
}) {
  const unfolded = usePullRequestView(url, "openThreads").includes(thread.id)
  const [, startTransition] = useTransition()
  const folded = thread.resolved && !unfolded
  const where = commentLocation(group.comment)
  const count = 1 + group.replies.length

  return (
    <li className="flex flex-col gap-2">
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        {thread.resolved ? (
          <button
            type="button"
            aria-expanded={!folded}
            onClick={() => startTransition(() => toggleOpenThread(url, thread.id))}
            className="group/fold -mx-1 flex min-w-0 flex-1 items-center gap-1.5 rounded-sm px-1 text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 shrink-0 transition-transform group-aria-expanded/fold:rotate-90 motion-reduce:transition-none"
            />
            <span className="shrink-0 font-medium">{m.pr_thread_resolved()}</span>
            {where && (
              <span className="min-w-0 truncate font-mono" title={where}>
                {where}
              </span>
            )}
            <span className="shrink-0 tabular-nums">{m.pr_thread_comments({ count })}</span>
          </button>
        ) : (
          <span className="flex-1" />
        )}
        <ResolveButton url={url} thread={thread} />
      </div>
      {!folded && (
        <ol className={cn("flex flex-col gap-4", thread.resolved && "border-s ps-3")}>
          <Comment comment={group.comment} />
          {group.replies.map((reply) => (
            <Comment key={reply.id} comment={reply} showLocation={false} />
          ))}
        </ol>
      )}
    </li>
  )
}

function ResolveButton({ url, thread }: { url: string; thread: NonNullable<PullRequestComment["reviewThread"]> }) {
  const { environment } = usePanelScope()
  const gitHubLogin = useGitHubLogin()
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  if (codeHostOfUrl(url) === "gitlab" || gitHubLogin === null) return null

  const toggle = () =>
    startTransition(async () => {
      setError(null)
      try {
        await callPromise(
          "github.resolveReviewThread",
          { url, threadId: thread.id, resolved: !thread.resolved },
          { environment },
        )
      } catch (cause) {
        setError(m.pr_thread_resolve_failed({ message: errorMessage(cause) }))
      }
    })

  return (
    <>
      <Button variant="ghost" size="xs" className="ms-auto shrink-0" disabled={pending} onClick={toggle}>
        {thread.resolved ? m.pr_thread_reopen() : m.pr_thread_resolve()}
      </Button>
      {error && (
        <p role="alert" className="basis-full text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      )}
    </>
  )
}

const reviewSubmitted = {
  approve: m.pr_submitted_approve,
  requestChanges: m.pr_submitted_request_changes,
} satisfies Record<ReviewVerdict, () => string>

function CommentComposer({ pullRequest }: { pullRequest: PullRequestDetail }) {
  const { url } = pullRequest
  const { environment } = usePanelScope()
  const signedIn = useCanWrite(url)
  const gitHubLogin = useGitHubLogin()
  const { head, stale } = useLoadedHead(pullRequest)
  const canReview =
    codeHostOfUrl(url) !== "gitlab" &&
    isOpen(pullRequest.status) &&
    gitHubLogin !== null &&
    gitHubLogin !== pullRequest.author
  const body = usePullRequestView(url, "comment")
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const empty = body.trim() === ""
  const placeholder = m.pr_comment_placeholder({ host: codeHostName(codeHostOfUrl(url)) })

  const post = () =>
    startTransition(async () => {
      setError(null)
      try {
        await callPromise("github.comment", { url, body }, { environment })
        updatePullRequestView(url, { comment: "" })
      } catch (cause) {
        setError(m.pr_comment_failed({ message: errorMessage(cause) }))
      }
    })

  const review = (verdict: ReviewVerdict) =>
    startTransition(async () => {
      setError(null)
      try {
        await callPromise("github.review", { url, review: { verdict, body }, head }, { environment })
        updatePullRequestView(url, { comment: "" })
        toast.success(reviewSubmitted[verdict]())
      } catch (cause) {
        setError(m.pr_submit_review_failed({ message: errorMessage(cause) }))
      }
    })

  return (
    <div className="flex flex-col gap-1.5">
      <Textarea
        value={body}
        onChange={(event) => updatePullRequestView(url, { comment: event.target.value })}
        onKeyDown={(event) => {
          const submit = event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey
          if (submit && !empty && !pending) post()
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        disabled={!signedIn}
        className="max-h-48 text-xs"
      />
      {error && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {canReview && (
          <>
            <Button
              size="xs"
              variant="outline"
              disabled={empty || pending || stale}
              onClick={() => review("requestChanges")}
            >
              {m.pr_submit_request_changes()}
            </Button>
            <Button size="xs" variant="outline" disabled={pending || stale} onClick={() => review("approve")}>
              {m.pr_submit_approve()}
            </Button>
          </>
        )}
        <Button size="xs" disabled={!signedIn || empty || pending} onClick={post}>
          {m.pr_comment_submit()}
        </Button>
      </div>
    </div>
  )
}

function Section({
  id,
  title,
  summary,
  children,
}: {
  id: PullRequestSection
  title: string
  summary?: ReactNode
  children: ReactNode
}) {
  const headingId = useId()
  const open = useUi((state) => !state.collapsedPullRequestSections.includes(id))
  const setOpen = useUi((state) => state.setPullRequestSectionOpen)
  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => setOpen(id, next)}
      render={<section aria-labelledby={headingId} />}
      className="flex flex-col gap-2"
    >
      <h4 className="text-xs font-medium text-muted-foreground">
        <CollapsibleTrigger className="group/trigger -mx-2 flex w-[calc(100%+1rem)] min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring">
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 shrink-0 transition-transform group-data-panel-open/trigger:rotate-90 motion-reduce:transition-none"
          />
          <span id={headingId}>{title}</span>
          {summary}
        </CollapsibleTrigger>
      </h4>
      <CollapsibleContent className="flex flex-col gap-2">{children}</CollapsibleContent>
    </Collapsible>
  )
}

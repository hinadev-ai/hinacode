import type { AnnotationSide, SelectedLineRange } from "@pierre/diffs"
import { createContext, useState, useTransition } from "react"
import { toast } from "sonner"
import type { DiffSide, LineComment, PullRequestFile, ReviewThread } from "../../shared/domain.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { patchLines } from "../lib/patchLines.ts"
import { callPromise, type EnvironmentId } from "../lib/rpc.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { useDrafts } from "../stores/drafts.ts"
import { LineCommentForm } from "./LineComment.tsx"
import { Comment } from "./pullRequest/Comment.tsx"
import { ownsThread } from "../stores/threadWindows.ts"
import { Button } from "./ui/button.tsx"
import { ChevronRightIcon } from "@hinacode/icons"

export interface PullRequestReview {
  readonly environment: EnvironmentId
  readonly url: string
  readonly head: string
  readonly baseRef: string
  readonly threadId: string | undefined
  readonly threads: ReadonlyArray<ReviewThread>
}

export const PullRequestReviewContext = createContext<PullRequestReview | null>(null)

export interface LineSelection {
  readonly side: DiffSide
  readonly startLine: number
  readonly endLine: number
}

const diffSide = (side: AnnotationSide | undefined): DiffSide => (side === "deletions" ? "LEFT" : "RIGHT")

export const annotationSide = (side: DiffSide): AnnotationSide => (side === "LEFT" ? "deletions" : "additions")

export const lineSelection = ({ start, end, side, endSide = side }: SelectedLineRange): LineSelection =>
  diffSide(side) === diffSide(endSide)
    ? { side: diffSide(endSide), startLine: Math.min(start, end), endLine: Math.max(start, end) }
    : { side: diffSide(endSide), startLine: end, endLine: end }

export const threadsOnLines = (threads: ReadonlyArray<ReviewThread>, path: string) => {
  const byLine = new Map<string, { side: AnnotationSide; lineNumber: number; threads: Array<ReviewThread> }>()
  for (const thread of threads) {
    if (thread.path !== path || thread.line === null) continue
    const side = annotationSide(thread.side)
    const key = `${side}:${thread.line}`
    const onLine = byLine.get(key) ?? { side, lineNumber: thread.line, threads: [] }
    onLine.threads.push(thread)
    byLine.set(key, onLine)
  }
  return [...byLine.values()]
}

const addToThread = async (threadId: string, comment: LineComment) => {
  if (ownsThread(threadId)) useDrafts.getState().addComment(threadId, comment)
  else await callPromise("windows.addLineComment", { threadId, comment })
  toast.success(m.pr_review_comment_added())
}

export function ReviewCommentForm({
  review,
  file,
  selection,
  onDone,
}: {
  review: PullRequestReview
  file: PullRequestFile
  selection: LineSelection
  onDone: () => void
}) {
  const { environment, url, threadId } = review
  const { side, startLine, endLine } = selection

  const toReview = async (body: string) => {
    await callPromise(
      "github.reviewComment",
      { url, comment: { body, path: file.path, side, startLine, endLine } },
      { environment },
    )
    onDone()
  }

  const toThread =
    threadId === undefined
      ? undefined
      : async (body: string) => {
          await addToThread(threadId, {
            id: crypto.randomUUID(),
            path: file.path,
            startLine,
            endLine,
            code: patchLines(file.patch, side, startLine, endLine),
            body,
          })
          onDone()
        }

  return (
    <LineCommentForm
      path={file.path}
      startLine={startLine}
      endLine={endLine}
      placeholder={m.pr_review_comment_placeholder()}
      submitLabel={toThread ? m.pr_review_comment_thread() : m.pr_review_add_to_review()}
      onSubmit={toThread ?? toReview}
      alternate={toThread && { label: m.pr_review_add_to_review(), onSubmit: toReview }}
      onCancel={onDone}
    />
  )
}

export function ReviewThreads({
  review,
  threads,
}: {
  review: PullRequestReview
  threads: ReadonlyArray<ReviewThread>
}) {
  return (
    <div className="m-2 flex max-w-xl flex-col gap-2 font-sans">
      {threads.map((thread) => (
        <ReviewThreadCard key={thread.id} review={review} thread={thread} />
      ))}
    </div>
  )
}

function ReviewThreadCard({ review, thread }: { review: PullRequestReview; thread: ReviewThread }) {
  const { environment, url } = review
  const [showResolved, setShowResolved] = useState(false)
  const [replying, setReplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, startTransition] = useTransition()
  const expanded = !thread.resolved || showResolved

  const run = (write: () => Promise<void>) =>
    startTransition(async () => {
      setError(null)
      try {
        await write()
      } catch (cause) {
        setError(errorMessage(cause))
      }
    })

  const toggleResolved = () =>
    run(() =>
      callPromise(
        "github.resolveReviewThread",
        { url, threadId: thread.id, resolved: !thread.resolved },
        { environment },
      ),
    )

  const deleteDraft = (commentId: string) =>
    run(() => callPromise("github.deleteReviewComment", { url, commentId }, { environment }))

  const reply = async (body: string) => {
    await callPromise("github.replyToReviewThread", { url, threadId: thread.id, body }, { environment })
    startTransition(() => setReplying(false))
  }

  return (
    <section
      aria-label={m.pr_thread_label({ location: `${thread.path}:${thread.line}` })}
      className="flex flex-col gap-3 rounded-lg border border-border bg-background p-2.5"
    >
      {thread.resolved && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => startTransition(() => setShowResolved(!showResolved))}
          className="-m-1 flex items-center gap-1.5 rounded-md p-1 text-left text-xs text-muted-foreground outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
          />
          <span className="font-medium">{m.pr_thread_resolved()}</span>
          <span className="tabular-nums">{m.pr_thread_comment_count({ count: thread.comments.length })}</span>
        </button>
      )}
      {expanded && (
        <>
          <ul className="flex flex-col gap-3">
            {thread.comments.map((comment) => (
              <Comment
                key={comment.id}
                comment={comment}
                showLocation={false}
                onDelete={comment.pending && !busy ? () => deleteDraft(comment.id) : undefined}
              />
            ))}
          </ul>
          {replying ? (
            <LineCommentForm
              path={thread.path}
              startLine={thread.line ?? 0}
              endLine={thread.line ?? 0}
              placeholder={m.pr_thread_reply_placeholder()}
              submitLabel={m.pr_thread_reply()}
              onSubmit={reply}
              onCancel={() => startTransition(() => setReplying(false))}
              className="m-0 max-w-none rounded-md border-0 p-0"
            />
          ) : (
            (thread.canReply || thread.canToggleResolved) && (
              <div className="flex justify-end gap-1">
                {thread.canToggleResolved && (
                  <Button variant="ghost" size="xs" disabled={busy} onClick={toggleResolved}>
                    {thread.resolved ? m.pr_thread_unresolve() : m.pr_thread_resolve()}
                  </Button>
                )}
                {thread.canReply && (
                  <Button variant="outline" size="xs" onClick={() => startTransition(() => setReplying(true))}>
                    {m.pr_thread_reply()}
                  </Button>
                )}
              </div>
            )
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}

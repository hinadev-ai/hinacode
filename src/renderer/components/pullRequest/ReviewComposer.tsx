import { useState, useTransition } from "react"
import { toast } from "sonner"
import type { PullRequestDetail, ReviewVerdict } from "../../../shared/domain.ts"
import { codeHostName, codeHostOfUrl } from "../../../shared/codeHost.ts"
import { isOpen } from "../../../shared/threadStatus.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { updatePullRequestView, usePullRequestView } from "../../stores/pullRequestViews.ts"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog.tsx"
import { Button } from "../ui/button.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { ChatIcon, CheckIcon } from "@hinacode/icons"
import { useCanWrite, useGitHubLogin, useLoadedHead, usePanelScope } from "./panelScope.ts"

const pendingDrafts = (pullRequest: PullRequestDetail) =>
  pullRequest.reviewThreads.flatMap((thread) => thread.comments).filter((comment) => comment.pending)

const useCanReview = (pullRequest: PullRequestDetail) => {
  const gitHubLogin = useGitHubLogin()
  return (
    codeHostOfUrl(pullRequest.url) !== "gitlab" &&
    isOpen(pullRequest.status) &&
    gitHubLogin !== null &&
    gitHubLogin !== pullRequest.author
  )
}

const useSubmitReview = (pullRequest: PullRequestDetail) => {
  const { environment } = usePanelScope()
  const { head } = useLoadedHead(pullRequest)
  return (verdict: ReviewVerdict, body: string) =>
    callPromise("github.review", { url: pullRequest.url, review: { verdict, body }, head }, { environment })
}

const reviewSubmitted = {
  comment: m.pr_submitted_comment,
  approve: m.pr_submitted_approve,
  requestChanges: m.pr_submitted_request_changes,
} satisfies Record<ReviewVerdict, () => string>

export function ApproveButton({
  pullRequest,
  onFinishReview,
}: {
  pullRequest: PullRequestDetail
  onFinishReview: () => void
}) {
  const canReview = useCanReview(pullRequest)
  const submitReview = useSubmitReview(pullRequest)
  const { stale } = useLoadedHead(pullRequest)
  const reviewStarted =
    usePullRequestView(pullRequest.url, "comment").trim() !== "" || pendingDrafts(pullRequest).length > 0
  const [pending, startTransition] = useTransition()
  if (!canReview) return null

  if (reviewStarted) {
    return (
      <Button size="xs" variant="outline" onClick={onFinishReview}>
        <ChatIcon aria-hidden />
        {m.pr_review_finish()}
      </Button>
    )
  }
  if (pullRequest.viewerReview === "approved") return null

  const approve = () =>
    startTransition(async () => {
      try {
        await submitReview("approve", "")
        toast.success(reviewSubmitted.approve())
      } catch (cause) {
        toast.error(m.pr_submit_review_failed({ message: errorMessage(cause) }))
      }
    })
  return (
    <Button size="xs" variant="outline" disabled={pending || stale} onClick={approve}>
      <CheckIcon aria-hidden />
      {m.pr_submit_approve()}
    </Button>
  )
}

export function ReviewComposer({
  pullRequest,
  open,
  onOpenChange,
}: {
  pullRequest: PullRequestDetail
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const signedIn = useCanWrite(pullRequest.url)
  const drafts = pendingDrafts(pullRequest).length
  if (!signedIn) return null
  const label = m.pr_composer_open()

  return (
    <div className="pointer-events-none sticky bottom-3 z-10 flex h-0 items-end justify-end">
      <Popover open={open} onOpenChange={(next) => onOpenChange(next)}>
        <PopoverTrigger
          render={
            <Button
              variant="outline"
              size="icon"
              aria-label={drafts > 0 ? `${label}, ${m.pr_review_pending_count({ count: drafts })}` : label}
              title={label}
              className="pointer-events-auto relative rounded-full bg-background shadow-md"
            />
          }
        >
          <ChatIcon aria-hidden className="size-4" />
          {drafts > 0 && (
            <span
              aria-hidden
              className="absolute -end-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-2xs font-medium text-primary-foreground tabular-nums"
            >
              {drafts}
            </span>
          )}
        </PopoverTrigger>
        <PopoverContent side="top" align="end" className="w-96 max-w-[calc(100vw-2rem)]">
          <CommentComposer pullRequest={pullRequest} onSent={() => onOpenChange(false)} />
        </PopoverContent>
      </Popover>
    </div>
  )
}

function CommentComposer({ pullRequest, onSent }: { pullRequest: PullRequestDetail; onSent: () => void }) {
  const { url } = pullRequest
  const { environment } = usePanelScope()
  const { stale } = useLoadedHead(pullRequest)
  const canReview = useCanReview(pullRequest)
  const submitReview = useSubmitReview(pullRequest)
  const body = usePullRequestView(url, "comment")
  const [error, setError] = useState<string | null>(null)
  const [discarding, setDiscarding] = useState(false)
  const [pending, startTransition] = useTransition()
  const empty = body.trim() === ""
  const drafts = pendingDrafts(pullRequest)
  const placeholder = m.pr_comment_placeholder({ host: codeHostName(codeHostOfUrl(url)) })

  const post = () =>
    startTransition(async () => {
      setError(null)
      try {
        await callPromise("github.comment", { url, body }, { environment })
        updatePullRequestView(url, { comment: "" })
        onSent()
      } catch (cause) {
        setError(m.pr_comment_failed({ message: errorMessage(cause) }))
      }
    })

  const review = (verdict: ReviewVerdict) =>
    startTransition(async () => {
      setError(null)
      try {
        await submitReview(verdict, body)
        updatePullRequestView(url, { comment: "" })
        toast.success(reviewSubmitted[verdict]())
        onSent()
      } catch (cause) {
        setError(m.pr_submit_review_failed({ message: errorMessage(cause) }))
      }
    })

  const discard = () =>
    startTransition(async () => {
      setError(null)
      try {
        await callPromise("github.discardReview", { url }, { environment })
      } catch (cause) {
        setError(m.pr_review_discard_failed({ message: errorMessage(cause) }))
      }
      setDiscarding(false)
    })

  const submit = () => (drafts.length > 0 ? review("comment") : post())

  return (
    <div className="flex flex-col gap-1.5">
      <Textarea
        value={body}
        onChange={(event) => updatePullRequestView(url, { comment: event.target.value })}
        onKeyDown={(event) => {
          const submitting =
            event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey
          if (submitting && (!empty || drafts.length > 0) && !pending) submit()
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="max-h-48 text-xs"
      />
      {error && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {drafts.length > 0 && (
          <>
            <span className="me-auto text-xs text-muted-foreground tabular-nums">
              {m.pr_review_pending_count({ count: drafts.length })}
            </span>
            <Button
              size="xs"
              variant="ghost"
              disabled={pending}
              onClick={() => startTransition(() => setDiscarding(true))}
            >
              {m.pr_review_discard()}
            </Button>
          </>
        )}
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
        {drafts.length > 0 ? (
          <Button size="xs" disabled={pending} onClick={() => review("comment")}>
            {m.pr_submit_review()}
          </Button>
        ) : (
          <Button size="xs" disabled={empty || pending} onClick={post}>
            {m.pr_comment_submit()}
          </Button>
        )}
      </div>
      <AlertDialog open={discarding} onOpenChange={(next) => !pending && setDiscarding(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.pr_review_discard_title()}</AlertDialogTitle>
            <AlertDialogDescription>{m.pr_review_discard_description()}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{m.comment_cancel()}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={pending} onClick={discard}>
              {m.pr_review_discard()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

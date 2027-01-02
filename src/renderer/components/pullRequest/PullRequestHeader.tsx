import { RiGitClosePullRequestLine } from "react-icons/ri"
import { type ReactNode, useState, useTransition } from "react"
import { toast } from "sonner"
import type { MergeMethod, PullRequestDetail } from "../../../shared/domain.ts"
import {
  codeHostName,
  codeHostOfUrl,
  mergeMethodsFor,
  offeredMergeMethod,
  pullRequestNumberLabel,
} from "../../../shared/codeHost.ts"
import { isOpen } from "../../../shared/threadStatus.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { usePullRequestHref } from "../../lib/environments.ts"
import { pullRequestName } from "../../lib/pullRequestRefs.ts"
import { callPromise } from "../../lib/rpc.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { LineCounts } from "../LineCounts.tsx"
import { Avatar } from "../PullRequestMetadata.tsx"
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx"
import {
  ChevronDownIcon,
  ExternalIcon,
  EyeFillIcon,
  EyeIcon,
  FileDiffIcon,
  HourglassIcon,
  MoreIcon,
  SpinnerIcon,
  UnlinkIcon,
} from "@hinacode/icons"
import {
  HostMark,
  mergeLabel,
  pullRequestStatusLabel,
  StatusIcon,
  statusIndicator,
  ViewerReviewBadge,
} from "./indicators.tsx"
import { useCanWrite, useLoadedHead, usePanelScope, useThreadLink } from "./panelScope.ts"
import { ApproveButton } from "./ReviewComposer.tsx"

type PendingAction = { type: "merge"; method: MergeMethod; auto: boolean } | { type: "close" }

export function PullRequestHeader({
  pullRequest,
  onFinishReview,
}: {
  pullRequest: PullRequestDetail
  onFinishReview: () => void
}) {
  const signedIn = useCanWrite(pullRequest.url)
  const { environment } = usePanelScope()
  const { stale, head } = useLoadedHead(pullRequest)
  const host = codeHostOfUrl(pullRequest.url)
  const mergeMethods = mergeMethodsFor(host)
  const [chosenMethod, setMethod] = useState<MergeMethod>("squash")
  const method = offeredMergeMethod(chosenMethod, mergeMethods)
  const [confirming, setConfirming] = useState<PendingAction | null>(null)
  const [, startTransition] = useTransition()
  const [running, startRun] = useTransition()
  const [runError, setRunError] = useState<string | null>(null)
  const open = isOpen(pullRequest.status)
  const blocker =
    pullRequest.status === "draft"
      ? m.pr_merge_blocked_draft({ host: codeHostName(host) })
      : pullRequest.mergeable === "conflicting"
        ? m.pr_merge_blocked_conflicts()
        : null
  const cautioned = pullRequest.checks === "failing" || pullRequest.review === "changesRequested"
  const merge = (auto: boolean) => startTransition(() => setConfirming({ type: "merge", method, auto }))

  const run = (action: PendingAction) => {
    setConfirming(null)
    setRunError(null)
    startRun(async () => {
      try {
        if (action.type === "close") await callPromise("github.close", { url: pullRequest.url }, { environment })
        else
          await callPromise(
            "github.merge",
            action.auto
              ? { url: pullRequest.url, method: action.method, head, auto: true }
              : { url: pullRequest.url, method: action.method, head },
            { environment },
          )
      } catch (cause) {
        setRunError(errorMessage(cause))
      }
    })
  }

  return (
    <header className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <HostMark host={host} />
          <NumberLink url={pullRequest.url} className="shrink-0 hover:text-foreground">
            {pullRequestNumberLabel(host, pullRequest.number)}
          </NumberLink>
          <span className="min-w-0 truncate font-mono" title={`${pullRequest.baseRef} ← ${pullRequest.headRef}`}>
            {m.pr_branches_into({ base: pullRequest.baseRef, head: pullRequest.headRef })}
          </span>
          <span className="ms-auto flex shrink-0 items-center gap-1">
            {pullRequest.viewerReview && <ViewerReviewBadge review={pullRequest.viewerReview} />}
            <span
              className={cn(
                "flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-medium capitalize",
                statusIndicator[pullRequest.status].className,
              )}
            >
              <StatusIcon status={pullRequest.status} />
              {pullRequestStatusLabel[pullRequest.status]()}
            </span>
          </span>
          <MoreMenu
            url={pullRequest.url}
            onClose={
              open && signedIn && !running ? () => startTransition(() => setConfirming({ type: "close" })) : null
            }
          />
        </div>
        <h3 className="text-base/snug font-semibold text-pretty">{pullRequest.title}</h3>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="flex min-w-4 items-center gap-2 text-xs">
          <Avatar login={pullRequest.author} host={host} />
          <span className="truncate font-medium">{pullRequest.author}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2 text-xs whitespace-nowrap tabular-nums">
          <span
            className="flex items-center gap-1 text-muted-foreground"
            title={m.pr_code_summary({ count: pullRequest.changedFiles })}
          >
            <FileDiffIcon aria-hidden className="size-3.5" />
            {pullRequest.changedFiles}
            <span className="sr-only">{m.pr_code_summary({ count: pullRequest.changedFiles })}</span>
          </span>
          <span title={m.pr_card_size({ additions: pullRequest.additions, deletions: pullRequest.deletions })}>
            <LineCounts added={pullRequest.additions} removed={pullRequest.deletions} />
          </span>
        </span>
        {open && (
          <div className="ms-auto flex shrink-0 items-center gap-1">
            <ApproveButton pullRequest={pullRequest} onFinishReview={onFinishReview} />
            {pullRequest.autoMerge ? (
              <AutoMergeOn url={pullRequest.url} disabled={!signedIn} />
            ) : (
              <MergeSplitButton
                method={method}
                methods={mergeMethods}
                onMethodChange={(next) => startTransition(() => setMethod(next))}
                disabled={!signedIn || blocker !== null || stale}
                running={running}
                cautioned={cautioned}
                onMerge={() => merge(false)}
                onAutoMerge={pullRequest.checks === "pending" ? () => merge(true) : null}
              />
            )}
            <WatchButton url={pullRequest.url} />
          </div>
        )}
      </div>
      {open && blocker && <p className="text-xs text-muted-foreground">{blocker}</p>}
      {runError && (
        <p role="alert" className="text-end text-xs wrap-anywhere text-destructive">
          {runError}
        </p>
      )}
      <ConfirmDialog
        pullRequest={pullRequest}
        action={confirming}
        onConfirm={run}
        onCancel={() => setConfirming(null)}
      />
    </header>
  )
}

function MoreMenu({ url, onClose }: { url: string; onClose: (() => void) | null }) {
  const { threadId } = usePanelScope()
  const href = usePullRequestHref(threadId, url)
  const linked = useThreadLink(url) !== undefined
  const openLabel = codeHostOfUrl(url) === "gitlab" ? m.pr_open_on_gitlab() : m.pr_open_on_github()
  const [, startTransition] = useTransition()

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-xs" aria-label={m.pr_more_actions()} title={m.pr_more_actions()} />}
      >
        <MoreIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem render={<a href={href} target="_blank" rel="noreferrer" aria-label={openLabel} />}>
          <ExternalIcon aria-hidden />
          {openLabel}
        </DropdownMenuItem>
        {threadId !== null && linked && (
          <DropdownMenuItem onClick={() => startTransition(() => unlink(threadId, url))}>
            <UnlinkIcon aria-hidden />
            {m.pr_unlink()}
          </DropdownMenuItem>
        )}
        {onClose && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={onClose}>
              <RiGitClosePullRequestLine aria-hidden />
              {m.pr_close()}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function NumberLink({ url, className, children }: { url: string; className?: string; children?: ReactNode }) {
  const { threadId } = usePanelScope()
  const href = usePullRequestHref(threadId, url)
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={href}
      className={cn(
        "flex items-center gap-1 rounded-sm font-mono underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <span className="truncate">{children ?? pullRequestName(url)}</span>
      <ExternalIcon aria-hidden className="size-3 shrink-0" />
    </a>
  )
}

const unlink = async (threadId: string, url: string) => {
  try {
    await callPromise("pullRequests.unlink", { threadId, url })
  } catch (cause) {
    toast.error(m.overview_pr_unlink_failed({ message: errorMessage(cause) }))
  }
}

export function UnlinkButton({ url }: { url: string }) {
  const { threadId } = usePanelScope()
  const linked = useThreadLink(url) !== undefined
  if (threadId === null || !linked) return null
  const label = m.pr_links_unlink({ name: pullRequestName(url) })

  return (
    <Button variant="ghost" size="icon-xs" aria-label={label} title={label} action={() => unlink(threadId, url)}>
      <UnlinkIcon aria-hidden />
    </Button>
  )
}

const mergeSegment =
  "flex items-center outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed"

function MergeSplitButton({
  method,
  methods,
  onMethodChange,
  disabled,
  running,
  cautioned,
  onMerge,
  onAutoMerge,
}: {
  method: MergeMethod
  methods: ReadonlyArray<MergeMethod>
  onMethodChange: (method: MergeMethod) => void
  disabled: boolean
  running: boolean
  cautioned: boolean
  onMerge: () => void
  onAutoMerge: (() => void) | null
}) {
  const MergeIcon = statusIndicator.merged.Icon
  return (
    <fieldset
      aria-label={mergeLabel[method]()}
      data-cautioned={cautioned}
      className="merge-pill m-0 flex h-7 min-w-0 rounded-full border-0 p-0 text-xs font-medium"
    >
      <button
        type="button"
        disabled={disabled || running}
        aria-busy={running || undefined}
        onClick={onMerge}
        className={cn(mergeSegment, "gap-1.5 rounded-s-full ps-2.5 pe-2")}
      >
        {running ? (
          <SpinnerIcon aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
        ) : (
          <MergeIcon aria-hidden className="size-3.5" />
        )}
        {mergeLabel[method]()}
      </button>
      <span
        aria-hidden
        className={cn("my-1.5 w-px", disabled || cautioned ? "bg-border" : "bg-primary-foreground/25")}
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label={m.pr_merge_method()}
              title={m.pr_merge_method()}
              disabled={disabled || running}
              className={cn(mergeSegment, "rounded-e-full ps-1.5 pe-2")}
            />
          }
        >
          <ChevronDownIcon aria-hidden className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuRadioGroup value={method} onValueChange={(value: MergeMethod) => onMethodChange(value)}>
            {methods.map((option) => (
              <DropdownMenuRadioItem key={option} value={option} closeOnClick>
                {mergeLabel[option]()}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {onAutoMerge && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onAutoMerge}>
                <HourglassIcon aria-hidden />
                {m.pr_merge_auto()}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </fieldset>
  )
}

function AutoMergeOn({ url, disabled }: { url: string; disabled: boolean }) {
  const { environment } = usePanelScope()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  const cancel = () =>
    startTransition(async () => {
      setError(null)
      try {
        await callPromise("github.disableAutoMerge", { url }, { environment })
      } catch (cause) {
        setError(m.pr_auto_merge_cancel_failed({ message: errorMessage(cause) }))
      }
    })

  return (
    <>
      <span className="flex shrink-0 items-center gap-1 rounded-full bg-attention/10 px-2 py-0.5 text-xs font-medium text-attention">
        <HourglassIcon aria-hidden className="size-3.5" />
        {m.pr_auto_merge_on()}
      </span>
      <Button variant="outline" size="xs" disabled={disabled || pending} onClick={cancel}>
        {m.pr_auto_merge_cancel()}
      </Button>
      {error && (
        <p role="alert" className="basis-full text-end text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      )}
    </>
  )
}

function WatchButton({ url }: { url: string }) {
  const { threadId } = usePanelScope()
  const watching = (useThreadLink(url)?.watch ?? null) !== null
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  if (threadId === null) return null

  const toggle = () =>
    startTransition(async () => {
      setError(null)
      try {
        if (watching) await callPromise("pullRequests.unwatch", { threadId, url })
        else await callPromise("pullRequests.watch", { threadId, url })
      } catch (cause) {
        setError(errorMessage(cause))
      }
    })

  return (
    <>
      <Button
        variant={watching ? "secondary" : "ghost"}
        size="icon-sm"
        aria-pressed={watching}
        aria-label={watching ? m.pr_watching() : m.pr_watch()}
        title={watching ? m.pr_watch_stop({ name: pullRequestName(url) }) : m.pr_watch_hint()}
        disabled={pending}
        onClick={toggle}
      >
        {watching ? <EyeFillIcon aria-hidden /> : <EyeIcon aria-hidden />}
      </Button>
      {error && (
        <p role="alert" className="basis-full text-end text-xs wrap-anywhere text-destructive">
          {m.pr_watch_failed({ message: error })}
        </p>
      )}
    </>
  )
}

function ConfirmDialog({
  pullRequest,
  action,
  onConfirm,
  onCancel,
}: {
  pullRequest: PullRequestDetail
  action: PendingAction | null
  onConfirm: (action: PendingAction) => void
  onCancel: () => void
}) {
  const number = pullRequestNumberLabel(codeHostOfUrl(pullRequest.url), pullRequest.number)
  const host = codeHostName(codeHostOfUrl(pullRequest.url))

  const title =
    action?.type === "close"
      ? m.pr_close_title({ number })
      : action?.auto
        ? m.pr_merge_auto_title({ number, method: mergeLabel[action.method]() })
        : m.pr_merge_title({ number, method: action ? mergeLabel[action.method]() : "" })
  const confirmLabel =
    action?.type === "close"
      ? m.pr_close()
      : action?.auto
        ? m.pr_merge_auto()
        : action
          ? mergeLabel[action.method]()
          : null

  return (
    <AlertDialog open={action !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            {action?.type === "close"
              ? m.pr_close_body({ host })
              : m.pr_merge_body({ head: pullRequest.headRef, base: pullRequest.baseRef, host })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{m.common_cancel()}</AlertDialogCancel>
          <AlertDialogAction
            variant={action?.type === "close" ? "destructive" : "default"}
            onClick={() => action && onConfirm(action)}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

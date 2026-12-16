import { useAtomValue } from "@effect/atom-react"
import {
  BranchIcon,
  CheckIcon,
  CopyIcon,
  LayoutIcon,
  PinIcon,
  PlusIcon,
  SnoozeIcon,
  UnarchiveIcon,
  UnpinIcon,
} from "@hinacode/icons"
import { type ReactElement, type ReactNode, startTransition, useEffect, useRef, useState, useTransition } from "react"
import { toast } from "sonner"
import { pullRequestNumberLabelOfUrl } from "../../shared/codeHost.ts"
import { isThreadBusy, type PullRequest, type PullRequestLink, type Thread } from "../../shared/domain.ts"
import { type RowState, rowEmphasis } from "../../shared/threadStatus.ts"
import { formatWorkDuration } from "../../shared/workDuration.ts"
import { usePullRequestHref } from "../lib/environments.ts"
import { toastError } from "../lib/errorMessage.ts"
import type { RowDetail } from "../lib/rowDetail.ts"
import { type EnvironmentId, pullRequestStatusesAtom } from "../lib/rpc.ts"
import { useSecondsNow } from "../lib/useNow.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { useUi } from "../stores/ui.ts"
import { threadTab, useWorkspaceTabs } from "../stores/workspaceTabs.ts"
import { ProjectIcon } from "./ProjectIcon.tsx"
import { providerLabel, ThreadProviderIcon } from "./ProviderIcon.tsx"
import { StatusIcon, statusIndicator } from "./ThreadPullRequests.tsx"
import { Button } from "./ui/button.tsx"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./ui/hover-card.tsx"

const COPY_FEEDBACK_MS = 1500
const HOVER_OPEN_DELAY_MS = 450
const HOVER_CLOSE_DELAY_MS = 120

const openThreadInSplit = (threadId: string) => {
  const state = useWorkspaceTabs.getState()
  if ("openSplit" in state && typeof state.openSplit === "function") {
    state.openSplit(threadId)
    return
  }
  state.open(threadTab(threadId), { activate: true })
}

export function LiveDuration({ since, className }: { readonly since: string; readonly className?: string }) {
  const now = useSecondsNow()
  const elapsedMs = Math.max(0, now - Date.parse(since))
  return (
    <time dateTime={since} className={cn("font-mono text-2xs text-working tabular-nums", className)}>
      {formatWorkDuration(elapsedMs)}
    </time>
  )
}

export interface ThreadHoverCardProps {
  readonly thread: Thread
  readonly state: RowState
  readonly statusIcon: ReactNode
  readonly statusLabel: string | null
  readonly project: string | null
  readonly branch: string
  readonly detail: RowDetail | null
  readonly links: ReadonlyArray<PullRequestLink>
  readonly environment: EnvironmentId
  readonly pinned: boolean
  readonly archived: boolean
  readonly reopenable: boolean
  readonly suppressed: boolean
  readonly trigger: ReactElement
  readonly onTogglePin: () => Promise<void>
  readonly onSettle: () => Promise<void>
  readonly onReopen: () => Promise<void>
}

export function ThreadHoverCard({
  thread,
  state,
  statusIcon,
  statusLabel,
  project,
  branch,
  detail,
  links,
  environment,
  pinned,
  archived,
  reopenable,
  suppressed,
  trigger,
  onTogglePin,
  onSettle,
  onReopen,
}: ThreadHoverCardProps) {
  const [open, setOpen] = useState(false)
  const close = () => startTransition(() => setOpen(false))

  return (
    <HoverCard
      open={suppressed ? false : open}
      onOpenChange={(next) => {
        if (suppressed) return
        startTransition(() => setOpen(next))
      }}
    >
      <HoverCardTrigger delay={HOVER_OPEN_DELAY_MS} closeDelay={HOVER_CLOSE_DELAY_MS} render={trigger} />
      <HoverCardContent side="right" align="start" sideOffset={10} className="w-76 p-3">
        <ThreadHoverCardBody
          thread={thread}
          state={state}
          statusIcon={statusIcon}
          statusLabel={statusLabel}
          project={project}
          branch={branch}
          detail={detail}
          links={links}
          environment={environment}
          pinned={pinned}
          archived={archived}
          reopenable={reopenable}
          onClose={close}
          onTogglePin={onTogglePin}
          onSettle={onSettle}
          onReopen={onReopen}
        />
      </HoverCardContent>
    </HoverCard>
  )
}

const statusPillClass = (state: RowState) => {
  const emphasis = rowEmphasis[state]
  if (emphasis === "attention") return "border-attention/30 bg-attention/10 text-attention"
  if (emphasis === "working") return "border-working/30 bg-working/10 text-working"
  return "border-border bg-muted/60 text-muted-foreground"
}

function ThreadHoverCardBody({
  thread,
  state,
  statusIcon,
  statusLabel,
  project,
  branch,
  detail,
  links,
  environment,
  pinned,
  archived,
  reopenable,
  onClose,
  onTogglePin,
  onSettle,
  onReopen,
}: Omit<ThreadHoverCardProps, "suppressed" | "trigger"> & { readonly onClose: () => void }) {
  const busy = isThreadBusy(thread.status)
  const urls = links.map((link) => link.url)
  const pullRequests = useAtomValue(pullRequestStatusesAtom(environment, urls))
  const effectiveStatusLabel =
    statusLabel ??
    (archived ? m.thread_status_archived() : reopenable ? m.thread_status_settled() : m.inbox_section_ready())

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-col gap-1.5">
        <p dir="auto" className="text-sm leading-snug font-medium wrap-anywhere text-popover-foreground">
          {thread.title}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-2xs font-medium",
              statusPillClass(state),
            )}
          >
            {statusIcon}
            <span>{effectiveStatusLabel}</span>
            {state === "running" && thread.updatedAt !== "" && <LiveDuration since={thread.updatedAt} />}
          </span>
        </div>
        {detail !== null && (
          <p className={cn("line-clamp-2 text-xs text-muted-foreground", detail.code && "font-mono")}>{detail.text}</p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {project !== null && (
          <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md bg-muted/60 px-2 py-0.5">
            <ProjectIcon projectId={thread.projectId} letterOf={project} className="size-3.5 shrink-0" />
            <span className="truncate font-medium text-popover-foreground">{project}</span>
          </span>
        )}
        <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md bg-muted/60 px-2 py-0.5">
          <ThreadProviderIcon provider={thread.provider} model={thread.model} className="size-3 shrink-0" />
          <span className="truncate">{thread.model !== "" ? thread.model : providerLabel[thread.provider]()}</span>
        </span>
      </div>

      {branch !== "" && <CopyBranchBadge branch={branch} />}

      {links.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {links.map((link, index) => (
            <HoverPullRequestPill key={link.id} threadId={thread.id} url={link.url} pullRequest={pullRequests[index]} />
          ))}
        </div>
      )}

      <div className="flex items-center gap-1 border-t border-border/70 pt-2">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={m.workspace_tab_open_new()}
          title={m.workspace_tab_open_new()}
          onClick={() => {
            useWorkspaceTabs.getState().open(threadTab(thread.id), { activate: false })
            onClose()
          }}
        >
          <PlusIcon aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={m.thread_hover_open_split()}
          title={m.thread_hover_open_split()}
          onClick={() => {
            openThreadInSplit(thread.id)
            onClose()
          }}
        >
          <LayoutIcon aria-hidden />
        </Button>
        <span className="ms-auto flex items-center gap-1">
          {!archived && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={pinned ? m.sidebar_thread_unpin() : m.sidebar_thread_pin()}
              title={pinned ? m.sidebar_thread_unpin() : m.sidebar_thread_pin()}
              action={async () => {
                onClose()
                await onTogglePin()
              }}
            >
              {pinned ? <UnpinIcon aria-hidden /> : <PinIcon aria-hidden />}
            </Button>
          )}
          {!reopenable && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={m.sidebar_thread_snooze()}
              title={m.sidebar_thread_snooze()}
              onClick={() => {
                onClose()
                useUi.getState().setSnoozeThreadId(thread.id)
              }}
            >
              <SnoozeIcon aria-hidden className="size-3.5" />
            </Button>
          )}
          {reopenable ? (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={m.sidebar_thread_unarchive()}
              title={m.sidebar_thread_unarchive()}
              action={async () => {
                onClose()
                await onReopen()
              }}
            >
              <UnarchiveIcon aria-hidden />
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={m.sidebar_thread_settle()}
              title={m.sidebar_thread_settle()}
              disabled={busy}
              action={async () => {
                onClose()
                await onSettle()
              }}
            >
              <CheckIcon aria-hidden className="size-4" />
            </Button>
          )}
        </span>
      </div>
    </div>
  )
}

function CopyBranchBadge({ branch }: { readonly branch: string }) {
  const [copied, setCopied] = useState(false)
  const [copying, startCopy] = useTransition()
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current)
    },
    [],
  )

  const copy = () => {
    startCopy(async () => {
      try {
        await navigator.clipboard.writeText(branch)
        setCopied(true)
        toast.success(m.thread_hover_branch_copied())
        if (timerRef.current !== null) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(() => {
          timerRef.current = null
          startTransition(() => setCopied(false))
        }, COPY_FEEDBACK_MS)
      } catch (cause) {
        toastError(cause)
      }
    })
  }

  return (
    <button
      type="button"
      disabled={copying}
      onClick={copy}
      title={copied ? m.thread_hover_branch_copied() : m.thread_hover_copy_branch()}
      aria-label={copied ? m.thread_hover_branch_copied() : m.thread_hover_copy_branch()}
      className="group/branch flex w-full min-w-0 items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-left font-mono text-2xs text-muted-foreground transition-colors duration-150 ease-out outline-none hover:border-border hover:bg-muted/80 hover:text-popover-foreground focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
    >
      <span className="relative flex size-3.5 shrink-0 items-center justify-center">
        {copied ? (
          <CheckIcon aria-hidden className="size-3.5 text-success" />
        ) : (
          <>
            <BranchIcon
              aria-hidden
              className="size-3.5 transition-opacity duration-100 group-hover/branch:opacity-0 motion-reduce:transition-none"
            />
            <CopyIcon
              aria-hidden
              className="absolute size-3.5 opacity-0 transition-opacity duration-100 group-hover/branch:opacity-100 motion-reduce:transition-none"
            />
          </>
        )}
      </span>
      <span className="min-w-0 flex-1 truncate">{branch}</span>
      {copied && <span className="shrink-0 font-sans text-2xs text-success">{m.thread_hover_branch_copied()}</span>}
    </button>
  )
}

function HoverPullRequestPill({
  threadId,
  url,
  pullRequest,
}: {
  readonly threadId: string
  readonly url: string
  readonly pullRequest: PullRequest | undefined
}) {
  const href = usePullRequestHref(threadId, url)
  const number = pullRequestNumberLabelOfUrl(url)
  const status = pullRequest?.status

  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={pullRequest?.title ?? number}
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-1.5 py-0.5 text-2xs transition-colors duration-150 ease-out outline-none hover:border-border hover:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
        status ? statusIndicator[status].className : "text-muted-foreground hover:text-popover-foreground",
      )}
    >
      <StatusIcon status={status} className="size-3 shrink-0" />
      <span className="shrink-0 font-mono">{number}</span>
      {pullRequest?.title && <span className="truncate text-popover-foreground">{pullRequest.title}</span>}
    </a>
  )
}

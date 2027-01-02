import { useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { Suspense } from "react"
import { toast } from "sonner"
import { type Artifact, artifactKindOf } from "../../../shared/artifact.ts"
import type { PullRequest, PullRequestLink, Thread } from "../../../shared/domain.ts"
import { currentStep } from "../../../shared/threadSteps.ts"
import { useArtifactPreview } from "../../lib/artifactPreview.ts"
import { useCloud, useThreadEnvironment } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import type { useProjectThreads } from "../../lib/projectThreads.ts"
import { rowDetail } from "../../lib/rowDetail.ts"
import { callPromise, closingLineAtom } from "../../lib/rpc.ts"
import { useNow } from "../../lib/useNow.ts"
import { m } from "../../paraglide/messages.js"
import { getLocale } from "../../paraglide/runtime.js"
import { useActivity } from "../../stores/activity.ts"
import { openArtifact } from "../../stores/artifacts.ts"
import { usePullRequests } from "../../stores/pullRequests.ts"
import { lastActivity } from "../../stores/threads.ts"
import { useUi } from "../../stores/ui.ts"
import { ArtifactPreviewThumb } from "../ArtifactPreviewThumb.tsx"
import { CloudMark } from "../CloudMark.tsx"
import { checksIndicator, reviewLabel, StatusIcon } from "../pullRequest/indicators.tsx"
import { SidebarPullRequests } from "../SidebarPullRequests.tsx"
import { ActivityTime, rowStateLabel } from "../SidebarThreadList.tsx"
import { ThreadLink } from "../ThreadLink.tsx"
import { StepDial, useThreadSteps } from "../ThreadSteps.tsx"
import { Button } from "../ui/button.tsx"

const noLinks: ReadonlyArray<PullRequestLink> = []

export const threadRowId = (threadId: string) => `project-thread-${threadId}`

export type ProjectThread = ReturnType<ReturnType<typeof useProjectThreads>>[number]

export const isUnread = ({ state, group }: ProjectThread) =>
  group !== "settled" && (state === "unseen_completed" || state === "unseen_failed")

export const isInterrupted = ({ cause, group }: ProjectThread) => group === "needsYou" && cause === "interrupted"

export async function continueThreads(rows: ReadonlyArray<ProjectThread>) {
  const results = await Promise.allSettled(
    rows.map(({ thread }) => callPromise("threads.continue", { threadId: thread.id })),
  )
  const failed = results.find((result) => result.status === "rejected")
  if (failed !== undefined) toast.error(errorMessage(failed.reason))
}

const ring = { cx: 6, cy: 6, r: 5, fill: "none", stroke: "currentColor", strokeWidth: 1.5 }

const waitingMark = (
  <svg aria-hidden viewBox="0 0 12 12" className="size-3 text-attention">
    <circle {...ring} />
    <path d="M6 3.25a2.75 2.75 0 0 1 0 5.5z" fill="currentColor" />
  </svg>
)

const idleMark = (
  <svg aria-hidden viewBox="0 0 12 12" className="size-3 text-muted-foreground">
    <circle {...ring} strokeLinecap="round" strokeDasharray="0.01 2.61" />
  </svg>
)

function ThreadDial({ threadId, tone }: { threadId: string; tone: "live" | "past" }) {
  return <StepDial steps={useThreadSteps(threadId)} tone={tone} />
}

function ThreadMark({ row: { group, thread } }: { row: ProjectThread }) {
  switch (group) {
    case "needsYou":
      return waitingMark
    case "working":
      return <ThreadDial threadId={thread.id} tone="live" />
    case "review":
      return (
        <span aria-hidden className="flex [&_.sr-only]:hidden">
          <StatusIcon status="open" colored />
        </span>
      )
    case "finished":
      return idleMark
    case "settled":
      return <ThreadDial threadId={thread.id} tone="past" />
  }
}

const reviewSummary = (pullRequests: ReadonlyArray<PullRequest | undefined>) => {
  const open = pullRequests.filter((pullRequest) => pullRequest?.status === "open")
  if (open.some((pullRequest) => pullRequest?.checks === "pending")) return checksIndicator.pending.label()
  if (open.some((pullRequest) => pullRequest?.review === "reviewRequired")) return reviewLabel.reviewRequired()
  if (open.every((pullRequest) => pullRequest?.review === "approved")) return reviewLabel.approved()
  return open.some((pullRequest) => pullRequest?.checks === "passing") ? checksIndicator.passing.label() : null
}

function Line({ children }: { children: string }) {
  return (
    <p
      dir="auto"
      title={children}
      className="truncate text-xs leading-relaxed text-muted-foreground first-letter:uppercase"
    >
      {children}
    </p>
  )
}

function WaitingLine({ thread, cause, attention }: ProjectThread) {
  const line = useActivity((activity) => activity.byThreadId[thread.id])
  const detail = rowDetail({
    state: cause,
    line,
    limit: thread.usageLimit,
    attention,
    showActivity: false,
    now: useNow(),
    locale: getLocale(),
  })
  return detail && <Line>{detail.text}</Line>
}

function WorkingLine({ thread }: ProjectThread) {
  const step = currentStep(useThreadSteps(thread.id))?.text
  const line = useActivity((activity) => activity.byThreadId[thread.id])
  const text = step ?? (line?.kind === "activity" ? line.text : null)
  return text && <Line>{text}</Line>
}

function ClosingLine({ thread, endedAt }: { thread: Thread; endedAt: string }) {
  const environment = useThreadEnvironment(thread.id)
  const text = AsyncResult.getOrElse(useAtomValue(closingLineAtom(environment, thread.id, endedAt)), () => null)
  return text && <Line>{text}</Line>
}

function ThreadLine({ row }: { row: ProjectThread }) {
  const { thread, group } = row
  if (group === "needsYou") return <WaitingLine {...row} />
  if (group === "working") return <WorkingLine {...row} />
  if (group === "settled") return null
  const review = group === "review" ? reviewSummary(row.pullRequests) : null
  if (review !== null) return <Line>{review}</Line>
  return <ClosingLine thread={thread} endedAt={thread.turnEndedAt ?? thread.createdAt} />
}

function UnreadDot({ state }: Pick<ProjectThread, "state">) {
  return (
    <span title={rowStateLabel(state) ?? undefined} className="flex size-3.5 items-center justify-center">
      <span
        aria-hidden
        className={cn("size-2 rounded-full", state === "unseen_failed" ? "bg-destructive" : "bg-success")}
      />
      <span className="sr-only">{rowStateLabel(state)}</span>
    </span>
  )
}

function RowArtifact({ hostId, artifact }: { hostId: string; artifact: Artifact }) {
  const preview = useArtifactPreview(hostId, artifact)
  return (
    <button
      type="button"
      aria-label={m.artifact_open({ title: artifact.title })}
      title={artifact.title}
      onClick={() => openArtifact(hostId, artifact.id, artifact.threadId ?? null)}
      className="group/card relative mt-1.5 mb-1 flex w-fit rounded-md pressable outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ArtifactPreviewThumb
        kind={artifactKindOf(artifact)}
        variant="compact"
        preview={AsyncResult.getOrElse(preview, () => null)}
        loading={AsyncResult.isInitial(preview)}
      />
    </button>
  )
}

const curve = "absolute inset-y-0 start-1/2 w-3.5 rounded-es-lg border-s border-b border-border"

export function ProjectThreadRow({
  hostId,
  row,
  artifact,
}: {
  hostId: string
  row: ProjectThread
  artifact: Artifact | undefined
}) {
  const { thread, group } = row
  const environment = useThreadEnvironment(thread.id)
  const cloud = useCloud(environment)
  const links = usePullRequests((store) => store.byThreadId[thread.id]) ?? noLinks
  const settled = group === "settled"
  const mark = <ThreadMark row={row} />
  const closeOverlay = () => useUi.getState().setSidePanelOverlayOpen(false)

  return (
    <li className="group/row relative flex min-w-0 gap-2.5">
      <span className="flex w-3.5 shrink-0 flex-col items-center">
        {group === "finished" ? (
          <ThreadLink
            thread={thread}
            aria-hidden
            tabIndex={-1}
            title={m.project_threads_idle()}
            onClick={closeOverlay}
            className="relative z-1 flex h-8 shrink-0 items-center"
          >
            {mark}
          </ThreadLink>
        ) : (
          <span className="flex h-8 shrink-0 items-center">{mark}</span>
        )}
        {artifact !== undefined && (
          <span
            aria-hidden
            className={cn(
              "relative -mt-1.5 w-full flex-1",
              artifactKindOf(artifact) === "document" ? "mb-11.75" : "mb-10",
            )}
          >
            <span className={curve} />
          </span>
        )}
      </span>
      <div className="-me-2 flex min-w-0 flex-1 flex-col rounded-md py-1.5 pe-2 transition-colors duration-150 ease-out group-hover/row:bg-muted/50 motion-reduce:transition-none">
        <div className="flex min-w-0 items-center gap-2">
          <ThreadLink
            thread={thread}
            id={threadRowId(thread.id)}
            title={thread.title}
            onClick={closeOverlay}
            className="min-w-0 flex-1 text-sm outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            <span dir="auto" className={cn("block truncate", settled && "text-muted-foreground")}>
              {thread.title}
            </span>
          </ThreadLink>
          <div className="flex h-5 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            {isInterrupted(row) && (
              <Button variant="outline" size="xs" className="relative" action={() => continueThreads([row])}>
                {m.thread_interrupted_continue()}
              </Button>
            )}
            {links.length > 0 && <SidebarPullRequests threadId={thread.id} links={links} environment={environment} />}
            {cloud && <CloudMark cloud={cloud} className="size-3" />}
            {isUnread(row) ? (
              <UnreadDot state={row.state} />
            ) : (
              <ActivityTime updatedAt={lastActivity(thread)} snoozedUntil={null} />
            )}
          </div>
        </div>
        <Suspense>
          <ThreadLine row={row} />
        </Suspense>
        {artifact !== undefined && <RowArtifact hostId={hostId} artifact={artifact} />}
      </div>
    </li>
  )
}

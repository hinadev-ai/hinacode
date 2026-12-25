import { useAtomValue } from "@effect/atom-react"
import { CheckCircleIcon } from "@hinacode/icons"
import { Link } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import type { ReactNode } from "react"
import { isThreadBusy, type Thread } from "../../shared/domain.ts"
import type { RowState } from "../../shared/threadStatus.ts"
import { projectNameOf } from "../lib/projectName.ts"
import { projectsAtom } from "../lib/rpc.ts"
import { lastActivity } from "../stores/threads.ts"
import { BotMark } from "./ProjectMark.tsx"
import { ActivityTime, StatusIndicator, useRowDetail, useThreadRowState } from "./SidebarThreadList.tsx"
import { currentStep, StepList, StepTicks, useThreadSteps } from "./ThreadSteps.tsx"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./ui/hover-card.tsx"

export function ThreadGlyph({ state, settled }: { state: RowState; settled: boolean }) {
  return settled || state === "idle" ? (
    <CheckCircleIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
  ) : (
    <StatusIndicator state={state} />
  )
}

interface ThreadPeekLinkProps {
  readonly thread: Thread
  readonly className: string
  readonly label?: string
  readonly children: ReactNode
}

export function ThreadPeekLink({ thread, className, label, children }: ThreadPeekLinkProps) {
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={300}
        render={<Link to="/thread/$threadId" params={{ threadId: thread.id }} aria-label={label} />}
        className={className}
      >
        {children}
      </HoverCardTrigger>
      <HoverCardContent align="start" className="w-80 p-3">
        <Peek thread={thread} />
      </HoverCardContent>
    </HoverCard>
  )
}

function Peek({ thread }: { thread: Thread }) {
  const state = useThreadRowState(thread)
  const detail = useRowDetail(thread, state, true, true)
  const steps = useThreadSteps(thread.id)
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => [])
  const busy = isThreadBusy(thread.status)

  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-w-0 items-start gap-1.5">
        <span className="flex h-5 items-center">
          <ThreadGlyph state={state} settled={thread.settledAt !== null} />
        </span>
        <p dir="auto" className="line-clamp-2 min-w-0 flex-1 font-medium wrap-anywhere">
          {thread.title}
        </p>
      </div>
      {steps.length > 0 && <StepList thread={thread} steps={steps} />}
      {detail !== null && (steps.length === 0 || !busy) && (
        <p dir="auto" className="line-clamp-3 text-xs wrap-anywhere text-muted-foreground">
          {detail.text}
        </p>
      )}
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <BotMark project={projects.find(({ id }) => id === thread.projectId)} className="size-3.5" />
          <span className="truncate">{projectNameOf(projects, thread.projectId)}</span>
        </span>
        <ActivityTime updatedAt={lastActivity(thread)} snoozedUntil={null} />
      </div>
    </div>
  )
}

export function ThreadProgress({ thread }: { thread: Thread }) {
  const steps = useThreadSteps(thread.id)
  const current = currentStep(steps)
  if (thread.settledAt !== null || current === undefined) return null
  return (
    <>
      <StepTicks steps={steps} live={isThreadBusy(thread.status)} />
      <span dir="auto" className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
        {current.text}
      </span>
    </>
  )
}

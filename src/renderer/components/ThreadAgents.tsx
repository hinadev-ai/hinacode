import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { useAutoAnimate } from "@formkit/auto-animate/react"
import { listMotion } from "../lib/listMotion.ts"
import { AsyncResult } from "effect/reactivity"
import { type ReactNode, useEffect, useState } from "react"
import { toast } from "sonner"
import type { ModelInfo, Subagent, SubagentStatus } from "../../shared/agent.ts"
import type { Thread } from "../../shared/domain.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { useThreadEnvironment } from "../lib/environments.ts"
import { callPromise, modelsAtom } from "../lib/rpc.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { getLocale } from "../paraglide/runtime.js"
import { loadSubagentsAtom, useSubagents } from "../stores/subagents.ts"
import { effortLabel } from "./ComposerControls.tsx"
import { SubagentProviderIcon } from "./ProviderIcon.tsx"
import { useOpenSubagent } from "../lib/subagents.ts"
import { Button } from "./ui/button.tsx"
import { SkeletonList } from "./ui/skeleton.tsx"
import { CheckIcon, StopCircleIcon, StopIcon, WarningIcon } from "@hinacode/icons"

const NO_SUBAGENTS: ReadonlyArray<Subagent> = []

export function useThreadSubagents(threadId: string) {
  const loadAtom = loadSubagentsAtom(threadId)
  const load = useAtomValue(loadAtom)
  const reload = useAtomRefresh(loadAtom)
  const subagents = useSubagents((state) => state.byThreadId[threadId])
  return { load, reload, subagents }
}

export const useRunningSubagentCount = (threadId: string) =>
  (useThreadSubagents(threadId).subagents ?? NO_SUBAGENTS).filter((subagent) => subagent.status === "running").length

export const subagentStatusLabel = {
  running: m.agents_status_running,
  completed: m.agents_status_completed,
  failed: m.agents_status_failed,
  stopped: m.agents_status_stopped,
} satisfies Record<SubagentStatus, () => string>

const statusIcons = {
  running: <span aria-hidden className="size-1/2 rounded-full bg-working" />,
  completed: <CheckIcon aria-hidden className="size-full text-muted-foreground" />,
  failed: <WarningIcon aria-hidden className="size-full text-destructive" />,
  stopped: <StopCircleIcon aria-hidden className="size-full text-muted-foreground" />,
} satisfies Record<SubagentStatus, ReactNode>

export function SubagentStatusIcon({ status, className }: { status: SubagentStatus; className?: string }) {
  return (
    <span
      title={subagentStatusLabel[status]()}
      className={cn("flex size-4 shrink-0 items-center justify-center", className)}
    >
      {statusIcons[status]}
      <span className="sr-only">{subagentStatusLabel[status]()}</span>
    </span>
  )
}

export function useSecondTick(ticking: boolean) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  return now
}

const formatUnit = (value: number, unit: "minute" | "second") =>
  new Intl.NumberFormat(getLocale(), { style: "unit", unit, unitDisplay: "narrow" }).format(value)

export const formatDuration = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  return minutes > 0
    ? `${formatUnit(minutes, "minute")} ${formatUnit(seconds % 60, "second")}`
    : formatUnit(seconds, "second")
}

const firstLine = (text: string) =>
  text
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? ""

export function ThreadAgents({ thread }: { thread: Thread }) {
  const { load, reload, subagents } = useThreadSubagents(thread.id)
  const open = useOpenSubagent(thread.id)
  const now = useSecondTick(subagents?.some((subagent) => subagent.status === "running") ?? false)
  const [listRef] = useAutoAnimate<HTMLUListElement>(listMotion)

  if (!subagents) {
    return AsyncResult.builder(load)
      .onError((error) => (
        <div role="alert" className="flex items-center gap-2">
          <p className="max-h-32 min-w-0 flex-1 scrollbar-gutter-auto overflow-y-auto text-xs wrap-anywhere text-destructive">
            {m.agents_failed({ message: errorMessage(error) })}
          </p>
          <Button variant="outline" size="xs" onClick={reload}>
            {m.common_retry()}
          </Button>
        </div>
      ))
      .orElse(() => <SkeletonList label={m.agents_loading()} rows={2} rowClassName="h-10" />)
  }

  if (subagents.length === 0) return <p className="text-xs text-muted-foreground">{m.agents_empty()}</p>

  return (
    <ul ref={listRef} aria-label={m.agents_list_label()} className="flex flex-col gap-1">
      {subagents.map((subagent) => {
        const { callId } = subagent
        return (
          <SubagentRow
            key={subagent.id}
            threadId={thread.id}
            subagent={subagent}
            thread={thread}
            now={now}
            onOpen={callId === null ? undefined : () => open(callId)}
          />
        )
      })}
    </ul>
  )
}

function useSubagentModel(thread: Thread, subagent: Subagent) {
  const provider = subagent.provider ?? thread.provider
  const listed = AsyncResult.getOrElse(
    useAtomValue(modelsAtom(useThreadEnvironment(thread.id), provider)),
    (): ReadonlyArray<ModelInfo> => [],
  )
  const model = subagent.model ?? (provider === thread.provider ? thread.model : null)
  if (model === null) return null
  const label = listed.find((candidate) => candidate.id === model)?.label ?? model
  return subagent.effort ? `${label} · ${effortLabel(subagent.effort)}` : label
}

export function SubagentStats({ thread, subagent, now }: { thread: Thread; subagent: Subagent; now: number }) {
  return subagentStats(subagent, now, useSubagentModel(thread, subagent))
}

const subagentStats = (subagent: Subagent, now: number, model: string | null) =>
  [
    model,
    formatDuration((subagent.endedAt === null ? now : Date.parse(subagent.endedAt)) - Date.parse(subagent.startedAt)),
  ]
    .filter((stat) => stat !== null)
    .join(" · ")

export const subagentDetail = (subagent: Subagent) =>
  subagent.summary
    ? firstLine(subagent.summary)
    : subagent.lastTool
      ? m.agents_last_tool({ tool: subagent.lastTool })
      : null

export function StopSubagentButton({
  threadId,
  subagent,
  className,
}: {
  threadId: string
  subagent: Subagent
  className?: string
}) {
  const stop = async () => {
    try {
      await callPromise("subagents.stop", { threadId, subagentId: subagent.id })
    } catch (cause) {
      toast.error(m.agents_stop_failed({ message: errorMessage(cause) }))
    }
  }
  const label = m.agents_stop({ label: subagent.label })
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      action={stop}
      aria-label={label}
      title={label}
      className={cn("text-muted-foreground hover:text-foreground", className)}
    >
      <StopIcon aria-hidden className="size-3 fill-current" />
    </Button>
  )
}

function SubagentRow({
  threadId,
  subagent,
  thread,
  now,
  onOpen,
}: {
  threadId: string
  subagent: Subagent
  thread: Thread
  now: number
  onOpen: (() => void) | undefined
}) {
  const detail = subagentDetail(subagent)
  const body = (
    <>
      <span className="mt-0.5">
        <SubagentStatusIcon status={subagent.status} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            "flex min-w-0 items-center gap-1.5 text-sm",
            subagent.status === "running" && "text-muted-foreground",
          )}
        >
          <SubagentProviderIcon subagent={subagent} thread={thread} />
          <span className="truncate" title={subagent.label}>
            {subagent.label}
          </span>
        </span>
        {detail && (
          <span className="truncate text-xs text-muted-foreground" title={subagent.summary ?? undefined}>
            {detail}
          </span>
        )}
        <span className="text-xs text-muted-foreground tabular-nums">
          <SubagentStats thread={thread} subagent={subagent} now={now} />
        </span>
      </span>
    </>
  )

  return (
    <li className="group/row flex items-start gap-1">
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className="-ml-2 flex min-w-0 flex-1 gap-2.5 rounded-md px-2 py-1.5 text-left pressable outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
        >
          {body}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 gap-2.5 py-1.5">{body}</div>
      )}
      {subagent.status === "running" && (
        <StopSubagentButton
          threadId={threadId}
          subagent={subagent}
          className="mt-1 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100"
        />
      )}
    </li>
  )
}

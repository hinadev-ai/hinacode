import { ChevronRightIcon } from "@hinacode/icons"
import type { ReactNode } from "react"
import { formatWorkDuration } from "../../shared/workDuration.ts"
import type { Activity } from "../lib/assistantPresentation.ts"
import { useSecondsNow } from "../lib/useNow.ts"
import { m } from "../paraglide/messages.js"
import { ShimmerText } from "./ShimmerText.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.tsx"

export type RunStatus =
  | { readonly kind: "running"; readonly startedAt: string }
  | { readonly kind: "completed"; readonly durationMs: number }

const summaryClassName = "flex min-h-7 items-center gap-1.5 text-xs text-muted-foreground tabular-nums"

export function RunActivity({
  status,
  latest,
  open,
  onOpenChange,
  children,
}: {
  status: RunStatus
  latest: Activity | undefined
  open: boolean
  onOpenChange: ((open: boolean) => void) | undefined
  children: ReactNode
}) {
  if (onOpenChange === undefined && (status.kind === "running" || status.durationMs < 1000)) return null
  const summary = <RunSummary status={status} />
  if (onOpenChange === undefined) {
    return (
      <div data-slot="worked-for" className={`${summaryClassName} mb-2`}>
        {summary}
      </div>
    )
  }
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="mb-2 flex flex-col">
      <CollapsibleTrigger
        data-slot="worked-for"
        title={open ? m.message_hide_activity() : m.message_show_activity()}
        className={`${summaryClassName} group/trigger -ms-0.5 self-start rounded-md px-0.5 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring`}
      >
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 transition-transform duration-200 ease-out group-data-panel-open/trigger:rotate-90 motion-reduce:transition-none"
        />
        {summary}
      </CollapsibleTrigger>
      {!open && latest !== undefined && (
        <p dir="auto" className="truncate ps-5 text-xs text-muted-foreground">
          {latest.name !== "" && <span className="font-medium text-foreground/80">{latest.name} </span>}
          {latest.detail}
        </p>
      )}
      <CollapsibleContent className="h-(--collapsible-panel-height) overflow-clip transition-[height] duration-200 ease-out data-ending-style:h-0 data-starting-style:h-0 motion-reduce:transition-none">
        <div className="ms-1.5 mt-1 border-s border-border ps-3.5">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function RunSummary({ status }: { status: RunStatus }) {
  return status.kind === "running" ? (
    <Working startedAt={status.startedAt} />
  ) : (
    <span>{m.message_worked_for({ duration: formatWorkDuration(status.durationMs) })}</span>
  )
}

function Working({ startedAt }: { startedAt: string }) {
  const now = useSecondsNow()
  const elapsed = Math.max(0, now - Date.parse(startedAt))
  return <ShimmerText text={m.message_working_for({ duration: formatWorkDuration(elapsed) })} />
}

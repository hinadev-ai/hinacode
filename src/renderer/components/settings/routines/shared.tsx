import type { Routine, RoutineRunSource, RoutineRunStatus, RoutineSchedule } from "../../../../shared/domain.ts"
import { describeSchedule, type ScheduleSummary } from "../../../../shared/routineSchedule.ts"
import { toast } from "sonner"
import { errorMessage } from "../../../lib/errorMessage.ts"
import { callPromise } from "../../../lib/rpc.ts"
import { m } from "../../../paraglide/messages.js"
import { getLocale } from "../../../paraglide/runtime.js"
import { Badge } from "../../ui/badge.tsx"

const runStatusLabel = {
  started: m.routines_run_started,
  skipped: m.routines_run_skipped,
  failed: m.routines_run_failed,
} satisfies Record<RoutineRunStatus, () => string>

const runStatusVariant = {
  started: "secondary",
  skipped: "outline",
  failed: "destructive",
} as const satisfies Record<RoutineRunStatus, "secondary" | "outline" | "destructive">

export const runSourceLabel = {
  schedule: m.routines_source_schedule,
  webhook: m.routines_source_webhook,
  manual: m.routines_source_manual,
} satisfies Record<RoutineRunSource, () => string>

export function RunStatusBadge({ status }: { status: RoutineRunStatus }) {
  return <Badge variant={runStatusVariant[status]}>{runStatusLabel[status]()}</Badge>
}

export const formatTime = (iso: string | Date, timeZone?: string) =>
  new Intl.DateTimeFormat(getLocale(), {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(typeof iso === "string" ? new Date(iso) : iso)

export const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

const summaryText = (summary: ScheduleSummary) => {
  switch (summary.repeat) {
    case "hourly":
      return m.routines_describe_hourly(summary)
    case "daily":
      return m.routines_describe_daily(summary)
    case "weekdays":
      return m.routines_describe_weekdays(summary)
    case "weekly":
      return m.routines_describe_weekly(summary)
    case "custom":
      return summary.cron
  }
}

export const scheduleLabel = ({ cron, timezone }: RoutineSchedule) => {
  const label = summaryText(describeSchedule(cron, getLocale()))
  return timezone === localTimeZone() ? label : `${label} (${timezone})`
}

export const routineTiming = ({ enabled, schedule }: Pick<Routine, "enabled" | "schedule">) => {
  if (!enabled) return m.bot_conductor_routine_paused()
  return schedule === null ? m.bot_conductor_routine_manual() : scheduleLabel(schedule)
}

export const runRoutineNow = async ({ id, name }: Pick<Routine, "id" | "name">) => {
  try {
    await callPromise("routines.run", { id })
    toast.success(m.bot_conductor_routine_started({ name }))
  } catch (cause) {
    toast.error(m.bot_conductor_routine_failed({ name, message: errorMessage(cause) }))
  }
}

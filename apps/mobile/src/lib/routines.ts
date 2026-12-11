import type { RoutineRunSource, RoutineRunStatus, RoutineSchedule } from "@shared/domain.ts"
import { describeSchedule, type ScheduleSummary } from "@shared/routineSchedule.ts"
import { getCalendars } from "expo-localization"
import { copy, locale } from "@/lib/copy"
import { rpcFamily } from "@/lib/remote"

export const routinesAtom = rpcFamily("routines.list", {
  refreshOn: (event) => event.type === "routines.changed" || event.type === "routine.run",
})

export const routineProjectsAtom = rpcFamily("projects.list", {
  refreshOn: (event) => event.type === "routines.changed" || event.type === "projects.changed",
})

export const RUNS_SHOWN = 20

export const routineRunsAtom = rpcFamily("routines.runs", {
  refreshOn: (event, { id }) => event.type === "routine.run" && event.run.routineId === id,
})

export const deviceTimeZone = () =>
  getCalendars()[0].timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone

const summaryText = (summary: ScheduleSummary) => {
  switch (summary.repeat) {
    case "hourly":
      return copy("routines_describe_hourly", summary)
    case "daily":
      return copy("routines_describe_daily", summary)
    case "weekdays":
      return copy("routines_describe_weekdays", summary)
    case "weekly":
      return copy("routines_describe_weekly", summary)
    case "custom":
      return summary.cron
  }
}

export const scheduleLabel = ({ cron, timezone }: RoutineSchedule) => {
  const label = summaryText(describeSchedule(cron, locale))
  return timezone === deviceTimeZone() ? label : `${label} (${timezone})`
}

export const formatRunTime = (time: string | Date, timeZone?: string) =>
  new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(typeof time === "string" ? new Date(time) : time)

export const runStatusLabel: Record<RoutineRunStatus, string> = {
  started: copy("routines_run_started"),
  skipped: copy("routines_run_skipped"),
  failed: copy("routines_run_failed"),
}

export const runSourceLabel: Record<RoutineRunSource, string> = {
  schedule: copy("routines_source_schedule"),
  webhook: copy("routines_source_webhook"),
  manual: copy("routines_source_manual"),
}

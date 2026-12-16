import { m } from "../paraglide/messages.js"
import { bucketOf } from "./dayGroups.ts"

const clock = { hour: "numeric", minute: "2-digit" } as const

export function formatRunTime(iso: string, now: number, locale: string) {
  const at = new Date(iso)
  const day = bucketOf(at.getTime(), now).kind
  if (day === "today") return `${m.sidebar_day_today()} ${at.toLocaleTimeString(locale, clock)}`
  if (day === "yesterday") return `${m.sidebar_day_yesterday()} ${at.toLocaleTimeString(locale, clock)}`
  const year = at.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" as const }
  return at.toLocaleString(locale, { ...year, month: "short", day: "numeric", ...clock })
}

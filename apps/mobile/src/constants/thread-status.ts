import type { ThreadStatus } from "@shared/domain.ts"
import type { Palette } from "@/constants/theme"
import { copy } from "@/lib/copy"

export const threadStatusLabel: Record<ThreadStatus, string> = {
  draft: copy("mobile_status_draft"),
  idle: copy("mobile_status_idle"),
  running: copy("mobile_status_running"),
  awaiting_approval: copy("mobile_status_awaiting"),
  interrupted: copy("mobile_status_interrupted"),
  limited: copy("mobile_status_limited"),
  archived: copy("mobile_status_archived"),
}

export const threadStatusColor = (theme: Palette, status: ThreadStatus) =>
  status === "awaiting_approval" || status === "interrupted" || status === "limited"
    ? theme.attention
    : status === "running"
      ? theme.running
      : theme.textMuted

import { formatWorkDuration } from "@shared/workDuration.ts"
import type { ReactNode } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { Icon } from "@/components/icon"
import { FadeIn, Pulse, Rotate } from "@/components/motion"
import { HIT } from "@/constants/theme"
import { useNow } from "@/hooks/use-now"
import { useTheme } from "@/hooks/use-theme"
import type { Activity } from "@/lib/assistant-activity"
import { copy } from "@/lib/copy"

export type RunStatus =
  | { readonly kind: "running"; readonly startedAt: string }
  | { readonly kind: "completed"; readonly durationMs: number }

const ROW_HEIGHT = 28
const ROW_SLOP = { top: (HIT - ROW_HEIGHT) / 2, bottom: (HIT - ROW_HEIGHT) / 2 }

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
  const theme = useTheme()
  if (onOpenChange === undefined && (status.kind === "running" || status.durationMs < 1000)) return null
  if (onOpenChange === undefined) {
    return (
      <View style={styles.row}>
        <RunSummary status={status} />
      </View>
    )
  }
  return (
    <View style={styles.root}>
      <Pressable
        accessibilityRole="button"
        accessibilityHint={copy(open ? "mobile_chat_hide_activity" : "mobile_chat_show_activity")}
        aria-expanded={open}
        hitSlop={ROW_SLOP}
        onPress={() => onOpenChange(!open)}
        style={styles.row}
      >
        <Rotate turned={open}>
          <Icon name="ChevronRight" size={14} color={theme.textMuted} />
        </Rotate>
        <RunSummary status={status} />
      </Pressable>
      {!open && latest !== undefined && (
        <Text numberOfLines={1} style={[styles.latest, { color: theme.textMuted }]}>
          {latest.name !== "" && (
            <Text style={[styles.latestName, { color: theme.textResting }]}>
              {latest.detail !== "" ? `${latest.name} ` : latest.name}
            </Text>
          )}
          {latest.detail}
        </Text>
      )}
      {open && <FadeIn style={[styles.content, { borderColor: theme.border }]}>{children}</FadeIn>}
    </View>
  )
}

const elapsedSince = (startedAt: string, now: number) => Math.max(0, now - Date.parse(startedAt))

function RunSummary({ status }: { status: RunStatus }) {
  const theme = useTheme()
  if (status.kind === "running") return <Working startedAt={status.startedAt} />
  return (
    <Text numberOfLines={1} style={[styles.summary, { color: theme.textMuted }]}>
      {copy("mobile_chat_worked_for", { duration: formatWorkDuration(status.durationMs) })}
    </Text>
  )
}

function Working({ startedAt }: { startedAt: string }) {
  const now = useNow(1000)
  return (
    <Pulse
      text={copy("mobile_chat_working_for", { duration: formatWorkDuration(elapsedSince(startedAt, now)) })}
      style={styles.summary}
    />
  )
}

const styles = StyleSheet.create({
  root: { gap: 2 },
  row: {
    minHeight: ROW_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
  },
  summary: { flexShrink: 1, fontSize: 13, fontVariant: ["tabular-nums"] },
  latest: { paddingStart: 20, fontSize: 12, lineHeight: 16 },
  latestName: { fontWeight: "500" },
  content: {
    marginStart: 6,
    marginTop: 4,
    borderStartWidth: 1,
    paddingStart: 12,
    gap: 6,
  },
})

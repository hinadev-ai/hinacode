import { formatWorkDuration } from "@shared/workDuration.ts"
import type { ReactNode } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { Icon } from "@/components/icon"
import { FadeIn, Pulse, Rotate } from "@/components/motion"
import { HIT, mono } from "@/constants/theme"
import { useNow } from "@/hooks/use-now"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import type { LatestActivity } from "@/lib/tool-call"

export type RunStatus =
  | { readonly kind: "running"; readonly startedAt: string }
  | { readonly kind: "completed"; readonly durationMs: number }

const TRIGGER_HEIGHT = 28
const TRIGGER_SLOP = { top: (HIT - TRIGGER_HEIGHT) / 2, bottom: (HIT - TRIGGER_HEIGHT) / 2 }

export function RunActivity({
  status,
  latest,
  open,
  onOpenChange,
  children,
}: {
  status: RunStatus
  latest: LatestActivity | undefined
  open: boolean
  onOpenChange: ((open: boolean) => void) | undefined
  children: ReactNode
}) {
  const theme = useTheme()
  if (onOpenChange === undefined && (status.kind === "running" || status.durationMs < 1000)) return null
  if (onOpenChange === undefined) {
    return (
      <View style={styles.row}>
        <Icon name="Clock" size={14} color={theme.textMuted} />
        <RunSummary status={status} />
      </View>
    )
  }
  return (
    <View style={styles.container}>
      <Pressable
        accessibilityRole="button"
        accessibilityHint={copy(open ? "mobile_chat_hide_activity" : "mobile_chat_show_activity")}
        aria-expanded={open}
        hitSlop={TRIGGER_SLOP}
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
          {latest.lead !== "" && <Text style={[styles.latestLead, { color: theme.textResting }]}>{latest.lead}</Text>}
          {latest.lead !== "" && latest.detail !== "" && " "}
          {latest.detail !== "" && <Text style={latest.code ? styles.latestCode : undefined}>{latest.detail}</Text>}
        </Text>
      )}
      {open && <FadeIn style={[styles.body, { borderStartColor: theme.border }]}>{children}</FadeIn>}
    </View>
  )
}

function RunSummary({ status }: { status: RunStatus }) {
  const theme = useTheme()
  if (status.kind === "running") return <Working startedAt={status.startedAt} />
  return (
    <Text numberOfLines={1} style={[styles.summaryText, { color: theme.textMuted }]}>
      {copy("mobile_chat_worked_for", { duration: formatWorkDuration(status.durationMs) })}
    </Text>
  )
}

function Working({ startedAt }: { startedAt: string }) {
  const now = useNow(1000)
  const elapsed = Math.max(0, now - Date.parse(startedAt))
  return (
    <Pulse
      numberOfLines={1}
      text={copy("mobile_chat_working_for", { duration: formatWorkDuration(elapsed) })}
      style={styles.summaryText}
    />
  )
}

const styles = StyleSheet.create({
  container: { gap: 2 },
  row: {
    minHeight: TRIGGER_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
  },
  summaryText: { flexShrink: 1, fontSize: 13, fontVariant: ["tabular-nums"] },
  latest: { paddingStart: 20, fontSize: 12, lineHeight: 17 },
  latestLead: { fontWeight: "500" },
  latestCode: { fontFamily: mono, fontSize: 11.5 },
  body: {
    marginStart: 6,
    marginTop: 4,
    marginBottom: 8,
    borderStartWidth: StyleSheet.hairlineWidth,
    paddingStart: 12,
    gap: 6,
  },
})

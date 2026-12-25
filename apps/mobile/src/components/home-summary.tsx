import type { Thread } from "@shared/domain.ts"
import type { ReactNode } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { Icon } from "@/components/icon"
import { RunningRail } from "@/components/running-rail"
import { WaitingSection } from "@/components/waiting-ticket"
import { BAR_TEXT_MAX_SCALE, radius } from "@/constants/theme"
import { useActiveSignal } from "@/hooks/use-active"
import { useNow } from "@/hooks/use-now"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { answeredOnHome, doneToday, type HomeGroups } from "@/lib/home-groups"
import type { ProjectPlaces } from "@/lib/project-threads"
import { type RowSignals, rowStatus } from "@/lib/row-reason"

export function HomeOverview({
  threads,
  groups,
  signals,
  places,
  projects,
  onShowWaiting,
}: {
  threads: readonly Thread[]
  groups: HomeGroups
  signals: RowSignals
  places: ProjectPlaces
  projects: ReactNode
  onShowWaiting: () => void
}) {
  const now = useNow(30_000, { signal: useActiveSignal() })
  const cards = groups.needsYou.flatMap((thread) => {
    const { reason } = rowStatus(thread, signals)
    return reason !== null && answeredOnHome(thread, signals) ? [{ thread, reason }] : []
  })
  const loose = groups.running.filter(({ id }) => !places.has(id))
  return (
    <>
      <DaySummary
        waiting={groups.needsYou.length}
        running={groups.running.length}
        done={doneToday(threads, groups.needsYou, now)}
        onShowWaiting={onShowWaiting}
      />
      {projects}
      {cards.length > 0 && <WaitingSection waiting={cards} />}
      {loose.length > 0 && <RunningRail threads={loose} />}
    </>
  )
}

function DaySummary({
  waiting,
  running,
  done,
  onShowWaiting,
}: {
  waiting: number
  running: number
  done: number
  onShowWaiting: () => void
}) {
  const theme = useTheme()
  const divider = { borderLeftWidth: StyleSheet.hairlineWidth, borderColor: theme.border }
  const waitingLabel = copy("mobile_home_summary_waiting")
  return (
    <View testID="day-summary" style={[styles.summary, { borderColor: theme.border }]}>
      {waiting > 0 ? (
        <Pressable
          testID="summary-waiting"
          accessibilityRole="button"
          accessibilityLabel={`${waitingLabel}, ${waiting}`}
          accessibilityHint={copy("mobile_home_show_all_hint", { count: String(waiting) })}
          onPress={onShowWaiting}
          style={({ pressed }) => [styles.count, styles.first, pressed && { backgroundColor: theme.surface }]}
        >
          <Count count={waiting} label={waitingLabel} color={theme.attention} leads />
        </Pressable>
      ) : (
        <View accessible style={[styles.count, styles.first]}>
          <Count count={waiting} label={waitingLabel} color={theme.textMuted} />
        </View>
      )}
      <View accessible style={[styles.count, divider]}>
        <Count count={running} label={copy("mobile_status_running")} color={theme.textMuted} />
      </View>
      <View accessible style={[styles.count, divider]}>
        <Count count={done} label={copy("mobile_home_summary_done")} color={theme.running} />
      </View>
    </View>
  )
}

function Count({
  count,
  label,
  color,
  leads = false,
}: {
  count: number
  label: string
  color: string
  leads?: boolean
}) {
  const theme = useTheme()
  return (
    <>
      <View style={styles.numberRow}>
        <Text style={[styles.number, { color }]}>{count}</Text>
        {leads && <Icon name="ChevronDown" size={16} color={theme.textMuted} />}
      </View>
      <Text
        numberOfLines={2}
        maxFontSizeMultiplier={BAR_TEXT_MAX_SCALE}
        style={[styles.label, { color: theme.textMuted }]}
      >
        {label}
      </Text>
    </>
  )
}

const styles = StyleSheet.create({
  summary: {
    flexDirection: "row",
    marginHorizontal: 8,
    marginTop: 4,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  count: { flex: 1, gap: 2, paddingHorizontal: 12, paddingVertical: 6 },
  first: { paddingLeft: 0, borderRadius: radius.md },
  number: { fontSize: 34, lineHeight: 40, fontWeight: "600", fontVariant: ["tabular-nums"] },
  numberRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  label: { fontSize: 13 },
})

import { StyleSheet, Text, View } from "react-native"
import { RunningRail } from "@/components/running-rail"
import { WaitingSection } from "@/components/waiting-ticket"
import { useActiveSignal, useMessagesActive, useThreadsActive } from "@/hooks/use-active"
import { useNow } from "@/hooks/use-now"
import { useThreadFilter } from "@/hooks/use-server"
import { BAR_TEXT_MAX_SCALE } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { firstRequestKinds, homeSummary, type RequestKind } from "@/lib/home-summary"
import { withinFilter } from "@/lib/thread-filter"
import { unpackThreadTags } from "@/lib/thread-tags"
import { listedThreads } from "@/stores/threads"

export function HomeOverview() {
  const signal = useActiveSignal()
  const projects = useThreadsActive((state) => state.projects, signal)
  const byId = useThreadsActive((state) => state.byId, signal)
  const requests = useMessagesActive((state) => firstRequestKinds(state.byThread), signal)
  const filter = useThreadFilter()
  const now = useNow(30_000, { signal })
  const { threads } = withinFilter(filter, projects, listedThreads(byId))
  const summary = homeSummary(threads, unpackThreadTags<RequestKind>(requests), now)
  return (
    <>
      <DaySummary waiting={summary.waiting.length} running={summary.running.length} done={summary.doneToday} />
      {summary.waiting.length > 0 && <WaitingSection threads={summary.waiting} />}
      {summary.running.length > 0 && <RunningRail threads={summary.running} />}
    </>
  )
}

function DaySummary({ waiting, running, done }: { waiting: number; running: number; done: number }) {
  const theme = useTheme()
  const counts = [
    {
      label: copy("mobile_home_summary_waiting"),
      count: waiting,
      color: waiting > 0 ? theme.attention : theme.textMuted,
    },
    { label: copy("mobile_status_running"), count: running, color: theme.textMuted },
    { label: copy("mobile_home_summary_done"), count: done, color: theme.running },
  ]
  return (
    <View
      testID="day-summary"
      accessible
      accessibilityRole="summary"
      accessibilityLabel={copy("mobile_home_summary", {
        waiting: String(waiting),
        running: String(running),
        done: String(done),
      })}
      style={[styles.summary, { borderColor: theme.border }]}
    >
      {counts.map((item, index) => (
        <View
          key={item.label}
          style={[
            styles.count,
            index === 0 ? styles.first : { borderLeftWidth: StyleSheet.hairlineWidth, borderColor: theme.border },
          ]}
        >
          <Text style={[styles.number, { color: item.color }]}>{item.count}</Text>
          <Text numberOfLines={2} maxFontSizeMultiplier={BAR_TEXT_MAX_SCALE} style={[styles.label, { color: theme.textMuted }]}>
            {item.label}
          </Text>
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  summary: {
    flexDirection: "row",
    marginHorizontal: 8,
    marginTop: 4,
    paddingVertical: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  count: { flex: 1, gap: 2, paddingHorizontal: 12 },
  first: { paddingLeft: 0 },
  number: { fontSize: 34, lineHeight: 40, fontWeight: "600", fontVariant: ["tabular-nums"] },
  label: { fontSize: 13 },
})

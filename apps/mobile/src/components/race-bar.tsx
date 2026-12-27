import type { Thread } from "@shared/domain.ts"
import { raceContenders } from "@shared/race.ts"
import { router } from "expo-router"
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from "react-native"
import { dimOnPress } from "@/components/motion"
import { useAction } from "@/components/request-cards"
import { Button, Notice, ProviderMark } from "@/components/ui"
import { threadStatusLabel, threadStatusColor } from "@/constants/thread-status"
import { HIT, radius } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { confirmAction } from "@/lib/confirm"
import { call } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { notifySuccess } from "@/lib/haptics"
import { useThreads } from "@/stores/threads"

const ERROR_LINES = 6
const PILL_HEIGHT = 36
const PILL_SLOP = { top: (HIT - PILL_HEIGHT) / 2, bottom: (HIT - PILL_HEIGHT) / 2 }

export function RaceBar({ thread }: { thread: Thread }) {
  const theme = useTheme()
  const byId = useThreads((state) => (thread.raceId ? state.byId : undefined))
  const contenders = byId === undefined ? [] : raceContenders(byId, thread.raceId)
  const { busy, error, run } = useAction()
  if (contenders.length < 2 || !contenders.some((candidate) => candidate.id === thread.id)) return null

  const others = contenders.filter((candidate) => candidate.id !== thread.id)
  const pickWinner = () =>
    void run(async () => {
      const { winner, archived } = await call("threads.pickRaceWinner", { threadId: thread.id })
      const store = useThreads.getState()
      store.upsert(winner)
      for (const retired of archived) store.upsert(retired)
      notifySuccess()
      AccessibilityInfo.announceForAccessibility(copy("race_winner_picked", { count: String(archived.length) }))
    })
  const confirm = () =>
    confirmAction(
      copy("race_keep", { model: thread.model }),
      [copy("race_warning"), others.map((candidate) => candidate.model).join("\n")].join("\n\n"),
      copy("race_confirm"),
      pickWinner,
      { destructive: true },
    )

  return (
    <View accessibilityLabel={copy("race_bar_label")} style={styles.section}>
      <View style={styles.bar}>
        {contenders.map((candidate) => {
            const active = candidate.id === thread.id
            return (
              <Pressable
                key={candidate.id}
                testID={`race-contender-${candidate.id}`}
                accessibilityRole="button"
                accessibilityLabel={`${candidate.model}, ${threadStatusLabel[candidate.status]}`}
                accessibilityState={{ selected: active }}
                disabled={active}
                hitSlop={PILL_SLOP}
                onPress={() => router.replace({ pathname: "/thread/[id]", params: { id: candidate.id } })}
                style={dimOnPress([
                  styles.pill,
                  { borderColor: active ? theme.border : "transparent" },
                  { backgroundColor: active ? theme.background : theme.surface },
                ])}
              >
                <ProviderMark provider={candidate.provider} size={14} />
                <Text
                  numberOfLines={1}
                  style={[styles.model, { color: active ? theme.text : theme.textMuted }, active && styles.activeModel]}
                >
                  {candidate.model}
                </Text>
                <View style={[styles.dot, { backgroundColor: threadStatusColor(theme, candidate.status) }]} />
              </Pressable>
            )
        })}
        <Button
          testID="race-pick-winner"
          label={copy("race_pick_winner")}
          icon="Check"
          busy={busy}
          onPress={confirm}
        />
      </View>
      {error !== null && (
        <Notice tone="danger" text={copy("race_pick_failed", { message: error })} numberOfLines={ERROR_LINES} />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  section: { gap: 8, paddingHorizontal: 12, paddingBottom: 8 },
  bar: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  pill: {
    minHeight: PILL_HEIGHT,
    maxWidth: 180,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  model: { flexShrink: 1, fontSize: 13 },
  activeModel: { fontWeight: "600" },
  dot: { width: 7, height: 7, borderRadius: radius.full },
})

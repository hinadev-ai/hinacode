import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import type { Routine, RoutineRun, RoutineRunStatus } from "@shared/domain.ts"
import { useState } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { GroupedCard } from "@/components/grouped-card"
import { Icon } from "@/components/icon"
import { Spinner } from "@/components/motion"
import { Footnote, SettingsHeading } from "@/components/settings-rows"
import { Button, Notice, Pill, type Tone } from "@/components/ui"
import { HIT } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { call } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { errorText } from "@/lib/error-text"
import { openThread } from "@/lib/navigation"
import { asLoaded } from "@/lib/remote"
import { formatRunTime, routineRunsAtom, RUNS_SHOWN, runSourceLabel, runStatusLabel } from "@/lib/routines"

const ERROR_LINES = 6
const RUN_ERROR_LINES = 4

export const runStatusTone: Record<RoutineRunStatus, Tone> = {
  started: "running",
  skipped: "neutral",
  failed: "danger",
}

export function RoutineRuns({ routine, server }: { routine: Routine; server: string }) {
  const theme = useTheme()
  const atom = routineRunsAtom({ id: routine.id, limit: RUNS_SHOWN }, server)
  const loaded = asLoaded(useAtomValue(atom))
  const retry = useAtomRefresh(atom)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const runNow = async () => {
    setRunning(true)
    setError(null)
    try {
      await call("routines.run", { id: routine.id }, { server })
    } catch (cause) {
      setError(errorText(cause))
    }
    setRunning(false)
  }

  return (
    <View style={styles.section}>
      <Button
        testID="routine-run-now"
        icon="Play"
        label={copy("routines_run_now")}
        accessibilityLabel={copy("routines_run_now_for", { name: routine.name })}
        busy={running}
        onPress={() => void runNow()}
      />
      {error !== null && <Notice tone="danger" text={error} numberOfLines={ERROR_LINES} />}
      <SettingsHeading title={copy("routines_runs_title")} />
      {loaded === null ? (
        <View style={styles.loading}>
          <Spinner color={theme.textMuted} />
        </View>
      ) : "error" in loaded ? (
        <>
          <Notice tone="danger" text={loaded.error} numberOfLines={ERROR_LINES} />
          <Button icon="Refresh" label={copy("mobile_settings_retry")} onPress={retry} />
        </>
      ) : loaded.value.length === 0 ? (
        <Footnote text={copy("routines_never_run")} />
      ) : (
        <GroupedCard inset={16}>
          {loaded.value.map((run) => (
            <RunRow key={run.id} run={run} />
          ))}
        </GroupedCard>
      )}
    </View>
  )
}

function RunRow({ run }: { run: RoutineRun }) {
  const theme = useTheme()
  const { threadId } = run
  const content = (
    <>
      <View style={styles.runText}>
        <View style={styles.runLine}>
          <Pill label={runStatusLabel[run.status]} tone={runStatusTone[run.status]} />
          <Text numberOfLines={1} style={[styles.meta, { color: theme.textMuted }]}>
            {`${runSourceLabel[run.source]} · ${formatRunTime(run.createdAt)}`}
          </Text>
        </View>
        {run.error !== null && (
          <Text
            numberOfLines={RUN_ERROR_LINES}
            style={[styles.runError, { color: run.status === "failed" ? theme.danger : theme.textMuted }]}
          >
            {run.error}
          </Text>
        )}
      </View>
      {threadId !== null && <Icon name="ChevronRight" size={18} color={theme.textMuted} />}
    </>
  )
  if (threadId === null) return <View style={styles.run}>{content}</View>
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={copy("routines_open_thread")}
      onPress={() => openThread(threadId)}
      style={({ pressed }) => [styles.run, pressed && { backgroundColor: theme.surface }]}
    >
      {content}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  section: { gap: 12 },
  loading: { padding: 16, alignItems: "center" },
  run: { minHeight: HIT + 8, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  runText: { flex: 1, gap: 6 },
  runLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  meta: { flexShrink: 1, fontSize: 14, fontVariant: ["tabular-nums"] },
  runError: { fontSize: 13, lineHeight: 18 },
})

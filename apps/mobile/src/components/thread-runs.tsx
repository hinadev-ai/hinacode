import { routineIdOf, type Thread } from "@shared/domain.ts"
import { routineRuns } from "@shared/routineRuns.ts"
import { rowState } from "@shared/threadStatus.ts"
import { startTransition, useState } from "react"
import { Pressable, StyleSheet, Text } from "react-native"
import { GroupedCard } from "@/components/grouped-card"
import { Icon } from "@/components/icon"
import { Sheet, sheetStyles } from "@/components/sheet"
import { StatusIndicator } from "@/components/thread-row"
import { Button } from "@/components/ui"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { openThread } from "@/lib/navigation"
import { formatRunTime, RUNS_SHOWN } from "@/lib/routines"
import { isIndicated, statusLabel } from "@/lib/row-status"
import { listedThreads, useThreads } from "@/stores/threads"
import { useUnseen } from "@/stores/unseen"

export function ThreadRuns({ thread, open, onClose }: { thread: Thread; open: boolean; onClose: () => void }) {
  const routineId = routineIdOf(thread)
  if (!open || routineId === null) return null
  return <ThreadRunsSheet thread={thread} routineId={routineId} onClose={onClose} />
}

function ThreadRunsSheet({ thread, routineId, onClose }: { thread: Thread; routineId: string; onClose: () => void }) {
  const byId = useThreads((state) => state.byId)
  const runs = routineRuns(listedThreads(byId), routineId)
  const [shown, setShown] = useState(() => Math.max(RUNS_SHOWN, runs.findIndex((run) => run.id === thread.id) + 1))

  return (
    <Sheet title={copy("overview_runs")} open onClose={onClose} fit>
      <GroupedCard inset={16}>
        {runs.slice(0, shown).map((run) => (
          <RunRow
            key={run.id}
            run={run}
            current={run.id === thread.id}
            onPress={() => {
              onClose()
              if (run.id !== thread.id) openThread(run.id)
            }}
          />
        ))}
      </GroupedCard>
      {runs.length > shown && (
        <Button
          label={copy("routines_runs_more", { count: String(Math.min(RUNS_SHOWN, runs.length - shown)) })}
          icon="ChevronDown"
          onPress={() => startTransition(() => setShown(shown + RUNS_SHOWN))}
        />
      )}
    </Sheet>
  )
}

function RunRow({ run, current, onPress }: { run: Thread; current: boolean; onPress: () => void }) {
  const theme = useTheme()
  const unseen = useUnseen((state) => state.byThreadId[run.id])
  const state = rowState(run.status, false, unseen, undefined)
  const time = formatRunTime(run.createdAt)
  return (
    <Pressable
      testID={`run-${run.id}`}
      accessibilityRole="button"
      accessibilityLabel={isIndicated(state) ? `${time}, ${statusLabel[state]}` : time}
      aria-selected={current}
      onPress={onPress}
      style={({ pressed }) => [sheetStyles.option, pressed && { backgroundColor: theme.sheetRaised }]}
    >
      <Icon name="Clock" size={18} color={theme.textMuted} />
      <Text numberOfLines={1} style={[sheetStyles.actionLabel, styles.time, { color: theme.text }]}>
        {time}
      </Text>
      {isIndicated(state) && <StatusIndicator state={state} />}
      {current && <Icon name="Check" size={18} color={theme.text} />}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  time: { fontVariant: ["tabular-nums"] },
})

import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import type { Project, Routine } from "@shared/domain.ts"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { router } from "expo-router"
import { startTransition, useState } from "react"
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import { GroupedCard } from "@/components/grouped-card"
import { Spinner } from "@/components/motion"
import { runStatusTone } from "@/components/routine-runs"
import { Button, EmptyState, Notice, Pill, Toggle } from "@/components/ui"
import { READABLE_WIDTH } from "@/constants/theme"
import { serverName } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { call, type Server } from "@/lib/connection"
import { confirmAction } from "@/lib/confirm"
import { copy } from "@/lib/copy"
import { errorText } from "@/lib/error-text"
import { asLoaded } from "@/lib/remote"
import { formatRunTime, routineProjectsAtom, routinesAtom, runStatusLabel, scheduleLabel } from "@/lib/routines"

const ERROR_LINES = 6

export function RoutineList({ server }: { server: Server }) {
  const theme = useTheme()
  const atom = routinesAtom(undefined, server.id)
  const loaded = asLoaded(useAtomValue(atom))
  const retry = useAtomRefresh(atom)
  const projects = Option.getOrUndefined(AsyncResult.value(useAtomValue(routineProjectsAtom(undefined, server.id))))

  return (
    <ScrollView
      testID="routines"
      style={{ backgroundColor: theme.background }}
      contentContainerStyle={styles.page}
      contentInsetAdjustmentBehavior="automatic"
    >
      {server.status !== "connected" && (
        <Notice text={copy("mobile_settings_server_offline", { server: serverName(server) })} />
      )}
      {loaded === null ? (
        <View style={styles.loading}>
          <Spinner color={theme.textMuted} />
        </View>
      ) : "error" in loaded ? (
        <>
          <Notice
            tone="danger"
            text={copy("routines_load_failed", { message: loaded.error })}
            numberOfLines={ERROR_LINES}
          />
          <Button icon="Refresh" label={copy("mobile_settings_retry")} onPress={retry} />
        </>
      ) : (
        <Routines routines={loaded.value} projects={projects} server={server.id} />
      )}
    </ScrollView>
  )
}

function Routines({
  routines,
  projects,
  server,
}: {
  routines: readonly Routine[]
  projects: readonly Project[] | undefined
  server: string
}) {
  if (routines.length === 0)
    return (
      <EmptyState icon="Clock" title={copy(projects?.length === 0 ? "routines_empty_no_project" : "routines_empty")} />
    )
  return (
    <GroupedCard inset={16}>
      {routines.map((routine) => (
        <RoutineRow
          key={routine.id}
          routine={routine}
          projectName={projects?.find((project) => project.id === routine.projectId)?.name}
          server={server}
        />
      ))}
    </GroupedCard>
  )
}

type Busy = "toggle" | "run" | "delete"

function RoutineRow({
  routine,
  projectName,
  server,
}: {
  routine: Routine
  projectName: string | undefined
  server: string
}) {
  const theme = useTheme()
  const [busy, setBusy] = useState<Busy | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [toggled, setToggled] = useState<{ readonly over: Routine; readonly enabled: boolean } | null>(null)
  const enabled = toggled !== null && toggled.over === routine ? toggled.enabled : routine.enabled
  const { name, lastRun } = routine

  const act = async (kind: Busy, action: () => Promise<unknown>) => {
    setBusy(kind)
    setError(null)
    try {
      await action()
    } catch (cause) {
      setToggled(null)
      setError(errorText(cause))
    }
    setBusy(null)
  }

  const toggle = (next: boolean) => {
    startTransition(() => setToggled({ over: routine, enabled: next }))
    void act("toggle", () => call("routines.update", { id: routine.id, enabled: next }, { server }))
  }

  const edit = () => router.push({ pathname: "/settings/routines/[id]", params: { id: routine.id, server } })

  const remove = () =>
    confirmAction(
      copy("routines_delete_title", { name }),
      copy("routines_delete_description"),
      copy("routines_delete"),
      () => void act("delete", () => call("routines.delete", { id: routine.id }, { server })),
      { destructive: true },
    )

  return (
    <View testID={`routine-${routine.id}`} style={styles.row}>
      <View style={styles.head}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={name}
          accessibilityHint={copy("routines_edit")}
          onPress={edit}
          style={({ pressed }) => [styles.summary, pressed && styles.pressed]}
        >
          <Text numberOfLines={2} style={[styles.name, { color: enabled ? theme.text : theme.textMuted }]}>
            {name}
          </Text>
          {projectName !== undefined && (
            <Text numberOfLines={1} style={[styles.meta, { color: theme.textMuted }]}>
              {projectName}
            </Text>
          )}
          <Text numberOfLines={2} style={[styles.meta, { color: theme.textMuted }]}>
            {routine.schedule === null ? copy("routines_no_schedule") : scheduleLabel(routine.schedule)}
          </Text>
          {routine.nextRunAt !== null && (
            <Text numberOfLines={1} style={[styles.meta, styles.tabular, { color: theme.textMuted }]}>
              {copy("routines_next_run", { time: formatRunTime(routine.nextRunAt) })}
            </Text>
          )}
          {lastRun !== null && (
            <View
              accessible
              accessibilityLabel={copy("routines_last_run", { time: formatRunTime(lastRun.createdAt) })}
              accessibilityValue={{ text: runStatusLabel[lastRun.status] }}
            >
              <Pill label={runStatusLabel[lastRun.status]} tone={runStatusTone[lastRun.status]} />
            </View>
          )}
        </Pressable>
        <Toggle
          accessibilityLabel={copy("routines_enable_for", { name })}
          value={enabled}
          disabled={busy !== null}
          onValueChange={toggle}
        />
      </View>
      <View style={styles.actions}>
        <Button
          variant="ghost"
          icon="Play"
          label={copy("routines_run_now")}
          accessibilityLabel={copy("routines_run_now_for", { name })}
          busy={busy === "run"}
          disabled={busy !== null}
          onPress={() => void act("run", () => call("routines.run", { id: routine.id }, { server }))}
        />
        <Button variant="ghost" icon="Pencil" label={copy("routines_edit")} onPress={edit} />
        <Button
          variant="dangerGhost"
          icon="Trash"
          label={copy("routines_delete")}
          busy={busy === "delete"}
          disabled={busy !== null}
          onPress={remove}
        />
      </View>
      {error !== null && <Notice tone="danger" text={error} numberOfLines={ERROR_LINES} />}
    </View>
  )
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: READABLE_WIDTH, alignSelf: "center", gap: 16, padding: 16, paddingBottom: 40 },
  loading: { padding: 32, alignItems: "center" },
  row: { gap: 8, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8 },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  summary: { flex: 1, minWidth: 0, gap: 3 },
  pressed: { opacity: 0.6 },
  name: { fontSize: 17, fontWeight: "600" },
  meta: { fontSize: 14 },
  tabular: { fontVariant: ["tabular-nums"] },
  actions: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -12 },
})

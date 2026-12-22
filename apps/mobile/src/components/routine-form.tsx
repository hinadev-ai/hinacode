import { useAtomSubscribe, useAtomValue } from "@effect/atom-react"
import type { ProviderId } from "@shared/agent.ts"
import {
  enabledProviders,
  isCronExpression,
  type Project,
  type Routine,
  type RoutineWorkspace,
  startingProvider,
} from "@shared/domain.ts"
import { defaultScheduleDraft, fromCron, type ScheduleDraft, toCron } from "@shared/routineSchedule.ts"
import { Effect, Record } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { router } from "expo-router"
import { useHeaderHeight } from "expo-router/react-navigation"
import { startTransition, useState } from "react"
import { KeyboardAvoidingView, ScrollView, StyleSheet, View } from "react-native"
import { Spinner } from "@/components/motion"
import { projectKindIcon } from "@/components/project-icon"
import { RoutineAgentRow } from "@/components/routine-agent"
import { RoutineRuns } from "@/components/routine-runs"
import { ScheduleFields } from "@/components/schedule-fields"
import { SettingsGroup, SettingsRow, SwitchRow } from "@/components/settings-rows"
import { OptionRow, Sheet } from "@/components/sheet"
import { TextField } from "@/components/text-field"
import { Button, Notice } from "@/components/ui"
import { READABLE_WIDTH } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { call, request } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { errorText } from "@/lib/error-text"
import { beforeFirstHandshake, familyOf, reportFailure } from "@/lib/remote"
import { deviceTimeZone } from "@/lib/routines"

const ERROR_LINES = 8

interface Draft {
  readonly name: string
  readonly projectId: string
  readonly schedule: ScheduleDraft
  readonly prompt: string
  readonly provider: ProviderId | null
  readonly model: string
  readonly effort: string | null
  readonly workspace: RoutineWorkspace
  readonly enabled: boolean
}

const emptyDraft = (projectId: string): Draft => ({
  name: "",
  projectId,
  schedule: defaultScheduleDraft,
  prompt: "",
  provider: null,
  model: "",
  effort: null,
  workspace: "local",
  enabled: true,
})

const draftFrom = (routine: Routine): Draft => ({
  name: routine.name,
  projectId: routine.projectId,
  schedule: fromCron(routine.schedule?.cron ?? null),
  prompt: routine.prompt,
  provider: routine.provider,
  model: routine.model,
  effort: routine.effort,
  workspace: routine.workspace,
  enabled: routine.enabled,
})

const agentOptionsAtom = familyOf((server: string) =>
  Atom.make((get) => {
    if (beforeFirstHandshake(get)) return Effect.never
    return Effect.all(
      {
        settings: request("settings.get", undefined, { server }),
        binaries: request("agents.binaries", undefined, { server }),
      },
      { concurrency: "unbounded" },
    ).pipe(Effect.map(({ settings, binaries }) => ({ settings, installed: Record.map(binaries, (binary) => binary.installed) })))
  }),
)

export function RoutineForm({
  server,
  projects,
  routine,
}: {
  server: string
  projects: readonly Project[]
  routine?: Routine
}) {
  const theme = useTheme()
  // FIXME: KeyboardAvoidingView measures itself against its parent, which starts below the stack header.
  const headerHeight = useHeaderHeight()
  const [draft, setDraft] = useState<Draft>(() =>
    routine === undefined ? emptyDraft(projects[0]?.id ?? "") : draftFrom(routine),
  )
  const [timezone] = useState(() => routine?.schedule?.timezone ?? deviceTimeZone())
  const [pickingProject, setPickingProject] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }))

  const options = AsyncResult.getOrElse(useAtomValue(agentOptionsAtom(server)), () => null)
  useAtomSubscribe(agentOptionsAtom(server), reportFailure(setError))
  const provider =
    draft.provider ?? (options === null ? null : startingProvider(options.settings, options.installed))
  const project = projects.find((candidate) => candidate.id === draft.projectId)
  const cron = toCron(draft.schedule)
  const invalidSchedule = cron !== null && !isCronExpression(cron, timezone)
  const ready =
    draft.name.trim() !== "" && (routine !== undefined || project !== undefined) && provider !== null && !invalidSchedule

  const submit = async () => {
    if (draft.prompt.trim() === "") {
      setError(copy("routines_prompt_required"))
      return
    }
    if (!ready || provider === null || busy) return
    setBusy(true)
    setError(null)
    const fields = {
      name: draft.name.trim(),
      enabled: draft.enabled,
      prompt: draft.prompt,
      provider,
      model: draft.model.trim(),
      effort: draft.effort,
      workspace: draft.workspace,
      schedule: cron === null ? null : { cron, timezone },
    }
    try {
      if (routine === undefined) await call("routines.create", { projectId: draft.projectId, ...fields }, { server })
      else await call("routines.update", { id: routine.id, ...fields }, { server })
      router.back()
    } catch (cause) {
      setError(errorText(cause))
      setBusy(false)
    }
  }

  return (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: theme.background }]}
      behavior="padding"
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <TextField
          id="routine-name"
          label={copy("routines_name_label")}
          value={draft.name}
          onChangeText={(name) => patch({ name })}
          placeholder={copy("routines_name_placeholder")}
          autoCapitalize="sentences"
          editable={!busy}
        />
        <SettingsGroup>
          <SettingsRow
            icon={projectKindIcon[project?.kind ?? "folder"]}
            label={copy("routines_project_label")}
            value={project?.name ?? ""}
            onPress={routine === undefined ? () => startTransition(() => setPickingProject(true)) : undefined}
          />
        </SettingsGroup>
        <ScheduleFields value={draft.schedule} timezone={timezone} onChange={(schedule) => patch({ schedule })} />
        <TextField
          id="routine-prompt"
          label={copy("routines_prompt_label")}
          value={draft.prompt}
          onChangeText={(prompt) => patch({ prompt })}
          placeholder={copy("mobile_routines_prompt_placeholder")}
          multiline
          autoCapitalize="sentences"
          autoCorrect
          spellCheck
          editable={!busy}
        />
        <SettingsGroup>
          {options === null || provider === null ? (
            <View style={styles.loading}>
              <Spinner color={theme.textMuted} />
            </View>
          ) : (
            <RoutineAgentRow
              server={server}
              settings={options.settings}
              choices={enabledProviders(options.settings, options.installed)}
              value={{ provider, model: draft.model, effort: draft.effort }}
              onChange={patch}
              onError={setError}
            />
          )}
          {project?.kind === "folder" && (
            <SwitchRow
              icon="Branch"
              label={copy("mobile_workspace_new_worktree")}
              value={draft.workspace === "worktree"}
              onChange={(on) => patch({ workspace: on ? "worktree" : "local" })}
            />
          )}
          <SwitchRow
            icon="Play"
            label={copy("routines_enabled_label")}
            value={draft.enabled}
            onChange={(enabled) => patch({ enabled })}
          />
        </SettingsGroup>
        {error !== null && <Notice tone="danger" text={error} numberOfLines={ERROR_LINES} />}
        <Button
          testID="routine-submit"
          variant="primary"
          label={copy(routine === undefined ? "routines_create" : "mobile_routines_save")}
          busy={busy}
          disabled={!ready}
          onPress={() => void submit()}
        />
        {routine !== undefined && <RoutineRuns routine={routine} server={server} />}
      </ScrollView>
      <Sheet title={copy("routines_project_label")} open={pickingProject} onClose={() => startTransition(() => setPickingProject(false))} fit>
        <View role="radiogroup">
          {projects.map((candidate) => (
            <OptionRow
              key={candidate.id}
              label={candidate.name}
              icon={projectKindIcon[candidate.kind]}
              selected={candidate.id === draft.projectId}
              onPress={() => {
                startTransition(() => {
                  patch({ projectId: candidate.id })
                  setPickingProject(false)
                })
              }}
            />
          ))}
        </View>
      </Sheet>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  form: { width: "100%", maxWidth: READABLE_WIDTH, alignSelf: "center", gap: 20, padding: 16, paddingBottom: 40 },
  loading: { minHeight: 52, alignItems: "center", justifyContent: "center" },
})

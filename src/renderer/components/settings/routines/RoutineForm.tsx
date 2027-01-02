import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { BranchIcon } from "@hinacode/icons"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { Equal, Option, Schema } from "effect"
import { type FormEvent, lazy, startTransition, Suspense, useActionState, useState } from "react"
import { type AgentCommand, ProviderId } from "../../../../shared/agent.ts"
import {
  asksCheckSuiteForWorkflow,
  enabledProviders,
  hasGitHubConclusion,
  isCronExpression,
  type Project,
  type Routine,
  RoutineWebhookFilter,
  type RoutineWorkspace,
  startingProvider,
} from "../../../../shared/domain.ts"
import { defaultScheduleDraft, fromCron, type ScheduleDraft, toCron } from "../../../../shared/routineSchedule.ts"
import { environmentOf } from "../../../lib/environments.ts"
import { errorMessage } from "../../../lib/errorMessage.ts"
import { BotMark } from "../../ProjectMark.tsx"
import { type EnvironmentId, modelsAtom, projectCommandsAtom, routinesAtom, callPromise } from "../../../lib/rpc.ts"
import { useInstalledProviders, useSettings } from "../../../lib/settings.ts"
import { m } from "../../../paraglide/messages.js"
import { effortLabel } from "../../ComposerControls.tsx"
import { ProjectIcon } from "../../ProjectIcon.tsx"
import { ProviderIcon, providerLabel } from "../../ProviderIcon.tsx"
import { Button } from "../../ui/button.tsx"
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog.tsx"
import { FieldError } from "../../ui/field.tsx"
import { Input } from "../../ui/input.tsx"
import { Label } from "../../ui/label.tsx"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select.tsx"
import { Switch } from "../../ui/switch.tsx"
import { SchedulePicker } from "./SchedulePicker.tsx"
import { localTimeZone } from "./shared.tsx"

const ComposerInput = lazy(() =>
  import("../../ComposerInput.tsx").then((module) => ({ default: module.ComposerInput })),
)

const DEFAULT_EFFORT = "default"
const AGENT_DEFAULT_MODEL = ""
const noCommands: ReadonlyArray<AgentCommand> = []
const noThreads = { sameMachine: [], otherMachines: [] }
const pillClass =
  "h-7 border-0 bg-transparent px-2 text-xs text-muted-foreground shadow-none hover:bg-accent hover:text-foreground dark:bg-transparent dark:hover:bg-accent"
const isProviderId = (value: unknown): value is ProviderId => ProviderId.literals.some((id) => id === value)

interface WebhookFilterDraft {
  readonly mode: "any" | "github"
  readonly saved: RoutineWebhookFilter | null
  readonly events: string
  readonly actions: string | null
  readonly conclusions: string | null
  readonly branches: string | null
  readonly workflows: string
}

const emptyFilterDraft: WebhookFilterDraft = {
  mode: "any",
  saved: null,
  events: "workflow_run",
  actions: null,
  conclusions: null,
  branches: null,
  workflows: "",
}

const hasGitHubBranch = (event: string) =>
  hasGitHubConclusion(event) || event === "push" || event === "workflow_dispatch" || event.startsWith("pull_request")

const defaultsForEvents = (raw: string) => {
  const events = parseFilterValues(raw) ?? []
  return {
    actions: events.length > 0 && events.every(hasGitHubConclusion) ? "completed" : "",
    conclusions: events.some(hasGitHubConclusion) ? "failure" : "",
    branches: events.length > 0 && events.every(hasGitHubBranch) ? "main" : "",
  }
}

const shownFilter = (draft: WebhookFilterDraft) => {
  const defaults = defaultsForEvents(draft.events)
  return {
    events: draft.events,
    actions: draft.actions ?? defaults.actions,
    conclusions: draft.conclusions ?? defaults.conclusions,
    branches: draft.branches ?? defaults.branches,
    workflows: draft.workflows,
  }
}

const joinFilterValues = (values: ReadonlyArray<string> | undefined) => values?.join(", ") ?? ""

const filterDraftFrom = (filter: RoutineWebhookFilter | null): WebhookFilterDraft => {
  if (filter === null) return emptyFilterDraft
  const events = joinFilterValues(filter.events)
  const defaults = defaultsForEvents(events)
  const unlessDefault = (field: keyof typeof defaults) => {
    const value = joinFilterValues(filter[field])
    return value !== "" && value === defaults[field] ? null : value
  }
  return {
    mode: "github",
    saved: filter,
    events,
    actions: unlessDefault("actions"),
    conclusions: unlessDefault("conclusions"),
    branches: unlessDefault("branches"),
    workflows: joinFilterValues(filter.workflows),
  }
}

const parseFilterValues = (raw: string): readonly [string, ...Array<string>] | undefined => {
  const values = raw
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value !== "")
  return values.length > 0 ? [values[0]!, ...values.slice(1)] : undefined
}

const filterValues = (draft: WebhookFilterDraft, field: Exclude<keyof RoutineWebhookFilter, "kind">) => {
  const saved = draft.saved?.[field]
  const shown = shownFilter(draft)[field]
  return saved !== undefined && shown === joinFilterValues(saved) ? saved : parseFilterValues(shown)
}

const toWebhookFilter = (draft: WebhookFilterDraft): RoutineWebhookFilter | null => {
  if (draft.mode === "any") return null
  const events = filterValues(draft, "events")
  if (events === undefined) return null
  const actions = filterValues(draft, "actions")
  const conclusions = filterValues(draft, "conclusions")
  const branches = filterValues(draft, "branches")
  const workflows = filterValues(draft, "workflows")
  return {
    kind: "github",
    events,
    ...(actions !== undefined && { actions }),
    ...(conclusions !== undefined && { conclusions }),
    ...(branches !== undefined && { branches }),
    ...(workflows !== undefined && { workflows }),
  }
}

const decodeWebhookFilter = Schema.decodeUnknownOption(RoutineWebhookFilter)

const webhookFilterError = (draft: WebhookFilterDraft): string | null => {
  if (draft.mode === "any") return null
  if (parseFilterValues(draft.events) === undefined) return m.routines_webhook_events_required()
  const filter = toWebhookFilter(draft)
  if (filter === null || Option.isNone(decodeWebhookFilter(filter))) return m.routines_webhook_filter_invalid()
  return asksCheckSuiteForWorkflow(filter) ? m.routines_webhook_check_suite_workflow() : null
}

interface Draft {
  readonly name: string
  readonly projectId: string
  readonly schedule: ScheduleDraft
  readonly webhookFilter: WebhookFilterDraft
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
  webhookFilter: emptyFilterDraft,
  prompt: "",
  provider: null,
  model: AGENT_DEFAULT_MODEL,
  effort: null,
  workspace: "local",
  enabled: true,
})

const draftFrom = (routine: Routine): Draft => ({
  name: routine.name,
  projectId: routine.projectId,
  schedule: fromCron(routine.schedule?.cron ?? null),
  webhookFilter: filterDraftFrom(routine.webhookFilter),
  prompt: routine.prompt,
  provider: routine.provider,
  model: routine.model,
  effort: routine.effort,
  workspace: routine.workspace,
  enabled: routine.enabled,
})

export type RoutineDialogState = { readonly mode: "create" } | { readonly mode: "edit"; readonly routine: Routine }

interface RoutineDialogProps {
  readonly state: RoutineDialogState
  readonly projects: ReadonlyArray<Project>
  readonly onClose: () => void
}

export function RoutineDialog({ state, projects, onClose }: RoutineDialogProps) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {state.mode === "create" ? m.routines_dialog_create_title() : m.routines_dialog_edit_title()}
          </DialogTitle>
        </DialogHeader>
        <RoutineForm state={state} projects={projects} onDone={onClose} />
      </DialogContent>
    </Dialog>
  )
}

interface RoutineFormProps {
  readonly state: RoutineDialogState
  readonly projects: ReadonlyArray<Project>
  readonly onDone: () => void
}

function RoutineForm({ state, projects, onDone }: RoutineFormProps) {
  const editing = state.mode === "edit"
  const refreshList = useAtomRefresh(routinesAtom)
  const [draft, setDraft] = useState<Draft>(() =>
    editing ? draftFrom(state.routine) : emptyDraft(projects[0]?.id ?? ""),
  )
  const [timezone] = useState(() => (editing ? state.routine.schedule?.timezone : undefined) ?? localTimeZone())
  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }))

  const project = projects.find((candidate) => candidate.id === draft.projectId)
  const environment = environmentOf(project)
  const settings = useSettings(environment)
  const installed = useInstalledProviders(environment)
  const provider = draft.provider ?? startingProvider(settings, installed)
  const commandsResult = useAtomValue(projectCommandsAtom(draft.projectId, provider))
  const commands = AsyncResult.getOrElse(commandsResult, () => noCommands)
  const cron = toCron(draft.schedule)
  const invalidSchedule = cron !== null && !isCronExpression(cron, timezone)
  const filterError = webhookFilterError(draft.webhookFilter)
  const invalidWebhookFilter = filterError !== null

  const [error, submit, isPending] = useActionState(async (_: string | null, input: Draft) => {
    if (input.prompt.trim() === "") return m.routines_prompt_required()
    const webhookFilter = toWebhookFilter(input.webhookFilter)
    const keepsFilter = editing && Equal.equals(webhookFilter, input.webhookFilter.saved)
    const fields = {
      name: input.name.trim(),
      enabled: input.enabled,
      prompt: input.prompt,
      provider,
      model: input.model.trim(),
      effort: input.effort,
      workspace: input.workspace,
      schedule: cron === null ? null : { cron, timezone },
      ...(!keepsFilter && { webhookFilter }),
    }
    try {
      if (editing) await callPromise("routines.update", { id: state.routine.id, ...fields })
      else await callPromise("routines.create", { projectId: input.projectId, ...fields })
      refreshList()
      onDone()
      return null
    } catch (cause) {
      return errorMessage(cause)
    }
  }, null)

  const [submitted, setSubmitted] = useState<Draft | null>(null)
  const visibleError = submitted === draft ? error : null

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    startTransition(() => {
      setSubmitted(draft)
      submit(draft)
    })
  }

  const projectItems = projects.map((candidate) => ({ value: candidate.id, label: candidate.name }))

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <Input
          aria-label={m.routines_name_label()}
          required
          value={draft.name}
          onChange={(event) => patch({ name: event.target.value })}
          placeholder={m.routines_name_placeholder()}
          className="min-w-0 flex-1"
        />
        <Select
          items={projectItems}
          value={draft.projectId}
          disabled={editing}
          onValueChange={(next) => typeof next === "string" && patch({ projectId: next })}
        >
          <SelectTrigger aria-label={m.routines_project_label()} className="max-w-56 shrink-0">
            <ProjectIcon projectId={draft.projectId} letterOf={project?.name} className="size-4" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {projectItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                <BotMark project={projects.find(({ id }) => id === item.value)} className="size-4" />
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <SchedulePicker value={draft.schedule} timezone={timezone} onChange={(schedule) => patch({ schedule })} />
      <WebhookFilterFields
        value={draft.webhookFilter}
        error={filterError}
        onChange={(webhookFilter) => patch({ webhookFilter })}
      />
      <div className="flex flex-col rounded-lg border border-input bg-transparent focus-within:border-ring focus-within:ring-2 focus-within:ring-ring dark:bg-foreground/5 [&_.cm-content]:min-h-32!">
        <Suspense fallback={<div className="min-h-32" />}>
          <ComposerInput
            aria-label={m.routines_prompt_label()}
            placeholder={m.routines_prompt_placeholder()}
            value={draft.prompt}
            onValueChange={(prompt) => patch({ prompt })}
            commands={commands}
            files={[]}
            onMentionStart={() => {}}
            threads={noThreads}
            terminals={[]}
            artifacts={[]}
            projectId={draft.projectId}
          />
        </Suspense>
        {project?.kind !== "bot" && (
          <div className="flex flex-wrap items-center gap-1 p-1.5">
            <AgentFields
              environment={environment}
              providers={enabledProviders(settings, installed)}
              provider={provider}
              defaultModel={settings.defaultModel[provider]}
              model={draft.model}
              effort={draft.effort}
              onChange={patch}
            />
            {project?.kind === "folder" && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-pressed={draft.workspace === "worktree"}
                onClick={() =>
                  startTransition(() => patch({ workspace: draft.workspace === "worktree" ? "local" : "worktree" }))
                }
                className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
              >
                <BranchIcon aria-hidden />
                {m.thread_worktree_toggle()}
              </Button>
            )}
          </div>
        )}
      </div>
      {visibleError && <FieldError>{visibleError}</FieldError>}
      {/* oxlint-disable-next-line hinacode/no-viewport-breakpoint */}
      <DialogFooter className="sm:items-center">
        <Label className="me-auto font-normal">
          <Switch checked={draft.enabled} onCheckedChange={(enabled) => patch({ enabled })} />
          {m.routines_enabled_label()}
        </Label>
        <DialogClose render={<Button type="button" variant="outline" />}>{m.common_cancel()}</DialogClose>
        <Button type="submit" disabled={isPending || invalidSchedule || invalidWebhookFilter || project === undefined}>
          {editing ? m.settings_save() : m.routines_create()}
        </Button>
      </DialogFooter>
    </form>
  )
}

function WebhookFilterFields({
  value,
  error,
  onChange,
}: {
  readonly value: WebhookFilterDraft
  readonly error: string | null
  readonly onChange: (next: WebhookFilterDraft) => void
}) {
  const modeItems = [
    { value: "any", label: m.routines_webhook_filter_any() },
    { value: "github", label: m.routines_webhook_filter_github() },
  ]
  const shown = shownFilter(value)
  const update = (next: Partial<WebhookFilterDraft>) => onChange({ ...value, ...next })
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Label className="shrink-0 text-xs text-muted-foreground">{m.routines_webhook_filter_label()}</Label>
        <Select
          items={modeItems}
          value={value.mode}
          onValueChange={(next) => {
            if (next === "any" || next === "github") update({ mode: next })
          }}
        >
          <SelectTrigger size="sm" aria-label={m.routines_webhook_filter_label()} className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {modeItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {value.mode === "github" && (
        <div className="grid grid-cols-2 gap-2 rounded-lg border border-input bg-muted/30 p-2.5">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{m.routines_webhook_events_label()}</span>
            <Input
              value={shown.events}
              onChange={(event) => update({ events: event.target.value })}
              placeholder={m.routines_webhook_events_placeholder()}
              spellCheck={false}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{m.routines_webhook_actions_label()}</span>
            <Input
              value={shown.actions}
              onChange={(event) => update({ actions: event.target.value })}
              placeholder={m.routines_webhook_actions_placeholder()}
              spellCheck={false}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{m.routines_webhook_conclusions_label()}</span>
            <Input
              value={shown.conclusions}
              onChange={(event) => update({ conclusions: event.target.value })}
              placeholder={m.routines_webhook_conclusions_placeholder()}
              spellCheck={false}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{m.routines_webhook_branches_label()}</span>
            <Input
              value={shown.branches}
              onChange={(event) => update({ branches: event.target.value })}
              placeholder={m.routines_webhook_branches_placeholder()}
              spellCheck={false}
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="col-span-2 flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{m.routines_webhook_workflows_label()}</span>
            <Input
              value={shown.workflows}
              onChange={(event) => update({ workflows: event.target.value })}
              placeholder={m.routines_webhook_workflows_placeholder()}
              spellCheck={false}
              className="h-8 font-mono text-xs"
            />
          </label>
        </div>
      )}
      {error && <FieldError>{error}</FieldError>}
    </div>
  )
}

interface AgentFieldsProps {
  readonly environment: EnvironmentId
  readonly providers: ReadonlyArray<ProviderId>
  readonly provider: ProviderId
  readonly defaultModel: string | null
  readonly model: string
  readonly effort: string | null
  readonly onChange: (next: Partial<Pick<Draft, "provider" | "model" | "effort">>) => void
}

function AgentFields({ environment, providers, provider, defaultModel, model, effort, onChange }: AgentFieldsProps) {
  const models = useAtomValue(modelsAtom(environment, provider))
  const listed = AsyncResult.getOrElse(models, () => [])
  const current = listed.find((candidate) => candidate.id === model)
  const providerItems = (providers.includes(provider) ? providers : [provider, ...providers]).map((id) => ({
    value: id,
    label: providerLabel[id](),
  }))
  const defaultLabel =
    defaultModel === null
      ? m.settings_model_agent_default()
      : m.routines_model_default_named({
          model: listed.find((candidate) => candidate.id === defaultModel)?.label ?? defaultModel,
        })
  const modelItems = [
    { value: AGENT_DEFAULT_MODEL, label: defaultLabel },
    ...listed.map((candidate) => ({ value: candidate.id, label: candidate.label })),
  ]
  if (model !== AGENT_DEFAULT_MODEL && current === undefined) modelItems.push({ value: model, label: model })
  const efforts = current?.efforts ?? []
  const effortItems = [
    {
      value: DEFAULT_EFFORT,
      label: current?.defaultEffort
        ? m.thread_effort_default_named({ effort: effortLabel(current.defaultEffort) })
        : m.thread_effort_default(),
    },
    ...efforts.map((value) => ({ value, label: effortLabel(value) })),
  ]
  const pickModel = (next: string) => {
    const supported = listed.find((candidate) => candidate.id === next)?.efforts ?? []
    onChange({ model: next, ...(effort !== null && !supported.includes(effort) ? { effort: null } : {}) })
  }

  return (
    <>
      <Select
        items={providerItems}
        value={provider}
        onValueChange={(next) =>
          isProviderId(next) && onChange({ provider: next, model: AGENT_DEFAULT_MODEL, effort: null })
        }
      >
        <SelectTrigger size="sm" aria-label={m.thread_provider_label()} className={pillClass}>
          <ProviderIcon provider={provider} />
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {providerItems.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              <ProviderIcon provider={item.value} />
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {listed.length > 0 ? (
        <Select items={modelItems} value={model} onValueChange={(next) => typeof next === "string" && pickModel(next)}>
          <SelectTrigger size="sm" aria-label={m.thread_model_label()} className={cn(pillClass, "max-w-48")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {modelItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input
          aria-label={m.thread_model_label()}
          value={model}
          onChange={(event) => onChange({ model: event.target.value })}
          placeholder={AsyncResult.isInitial(models) ? m.settings_models_loading() : defaultLabel}
          spellCheck={false}
          className="h-7 w-44 font-mono text-xs"
        />
      )}
      {efforts.length > 0 && (
        <Select
          items={effortItems}
          value={effort ?? DEFAULT_EFFORT}
          onValueChange={(next) =>
            typeof next === "string" && onChange({ effort: next === DEFAULT_EFFORT ? null : next })
          }
        >
          <SelectTrigger size="sm" aria-label={m.thread_effort_picker()} className={pillClass}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {effortItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </>
  )
}

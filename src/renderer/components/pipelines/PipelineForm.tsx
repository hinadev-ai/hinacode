import { useAtomRefresh } from "@effect/atom-react"
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, TrashIcon } from "@hinacode/icons"
import { type FormEvent, startTransition, useState } from "react"
import { ProviderId } from "../../../shared/agent.ts"
import { enabledProviders, type Project, type RoutineWorkspace, startingProvider } from "../../../shared/domain.ts"
import {
  type CheckpointPolicy,
  findPipelineStageError,
  type GateFailPolicy,
  type Pipeline,
  type PipelineStage,
  type PipelineStageKind,
  type PipelineStageValidationError,
  type PipelineTemplate,
} from "../../../shared/pipeline.ts"
import { environmentOf } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { projectName } from "../../lib/projectName.ts"
import { callPromise, pipelinesAtom } from "../../lib/rpc.ts"
import { useInstalledProviders, useSettings } from "../../lib/settings.ts"
import { m } from "../../paraglide/messages.js"
import { providerLabel } from "../ProviderIcon.tsx"
import { Badge } from "../ui/badge.tsx"
import { Button } from "../ui/button.tsx"
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog.tsx"
import { Field, FieldError, FieldLabel } from "../ui/field.tsx"
import { Input } from "../ui/input.tsx"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select.tsx"
import { Switch } from "../ui/switch.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { localizeTemplateStages } from "./pipelineCopy.ts"

export type PipelineDialogState =
  | {
      readonly mode: "create"
      readonly template?: PipelineTemplate | undefined
      readonly presetName?: string | undefined
      readonly presetDescription?: string | undefined
    }
  | { readonly mode: "edit"; readonly pipeline: Pipeline }

interface Draft {
  readonly name: string
  readonly description: string
  readonly projectId: string
  readonly workspace: RoutineWorkspace
  readonly provider: ProviderId | null
  readonly model: string
  readonly stages: ReadonlyArray<PipelineStage>
}

const isProviderId = (value: unknown): value is ProviderId => ProviderId.literals.some((id) => id === value)
const isWorkspace = (value: unknown): value is RoutineWorkspace => value === "worktree" || value === "local"
const isGateFailPolicy = (value: unknown): value is GateFailPolicy => value === "fail" || value === "checkpoint"
const isCheckpointPolicy = (value: unknown): value is CheckpointPolicy => value === "always" || value === "if_flagged"

const stageKindLabel = (kind: PipelineStageKind) => {
  switch (kind) {
    case "agent":
      return m.pipelines_stage_agent()
    case "gate":
      return m.pipelines_stage_gate()
    case "proof":
      return m.pipelines_stage_proof()
    case "checkpoint":
      return m.pipelines_stage_checkpoint()
  }
}

const stageErrorText = (issue: PipelineStageValidationError) => {
  switch (issue.code) {
    case "empty":
      return m.pipelines_stage_error_empty()
    case "too_many":
      return m.pipelines_stage_error_too_many({ max: String(issue.max) })
    case "missing_id":
      return m.pipelines_stage_error_missing_id()
    case "duplicate_id":
      return m.pipelines_stage_error_duplicate_id({ id: issue.id })
    case "missing_name":
      return m.pipelines_stage_error_missing_name()
    case "missing_objective":
      return m.pipelines_stage_error_missing_objective({ name: issue.name })
    case "missing_command":
      return m.pipelines_stage_error_missing_command({ name: issue.name })
    case "invalid_timeout":
      return m.pipelines_stage_error_invalid_timeout({ name: issue.name })
    case "invalid_max_files":
      return m.pipelines_stage_error_invalid_max_files({ name: issue.name })
    case "missing_prompt":
      return m.pipelines_stage_error_missing_prompt({ name: issue.name })
  }
}

const createStage = (kind: PipelineStageKind, existing: ReadonlyArray<PipelineStage>): PipelineStage => {
  const id = `${kind}-${existing.length + 1}-${Math.random().toString(36).slice(2, 6)}`
  switch (kind) {
    case "agent":
      return {
        id,
        kind: "agent",
        name: m.pipelines_stage_agent(),
        objective: "",
        doNot: "",
        verifyHint: "",
        provider: null,
        model: null,
        effort: null,
      }
    case "gate":
      return {
        id,
        kind: "gate",
        name: m.pipelines_stage_gate(),
        command: "pnpm typecheck && pnpm lint && pnpm test",
        timeoutSeconds: 600,
        onFail: "checkpoint",
      }
    case "proof":
      return {
        id,
        kind: "proof",
        name: m.pipelines_stage_proof(),
        requirePassingGates: true,
        requireDiff: true,
        requireArtifact: false,
        maxChangedFiles: null,
        captureCommand: "git diff --stat",
      }
    case "checkpoint":
      return {
        id,
        kind: "checkpoint",
        name: m.pipelines_stage_checkpoint(),
        prompt: "",
        policy: "if_flagged",
      }
  }
}

const initialDraft = (state: PipelineDialogState, projects: ReadonlyArray<Project>): Draft => {
  if (state.mode === "edit") {
    const { pipeline } = state
    return {
      name: pipeline.name,
      description: pipeline.description,
      projectId: pipeline.projectId,
      workspace: pipeline.workspace,
      provider: pipeline.provider,
      model: pipeline.model,
      stages: pipeline.stages,
    }
  }
  const firstProjectId = projects[0]?.id ?? ""
  if (state.template !== undefined) {
    return {
      name: state.presetName ?? "",
      description: state.presetDescription ?? "",
      projectId: firstProjectId,
      workspace: state.template.workspace,
      provider: null,
      model: "",
      stages: localizeTemplateStages(state.template),
    }
  }
  return {
    name: "",
    description: "",
    projectId: firstProjectId,
    workspace: "worktree",
    provider: null,
    model: "",
    stages: [
      createStage("agent", []),
      createStage("gate", [
        {
          id: "1",
          kind: "agent",
          name: "",
          objective: "",
          doNot: "",
          verifyHint: "",
          provider: null,
          model: null,
          effort: null,
        },
      ]),
    ],
  }
}

const moveStage = (
  stages: ReadonlyArray<PipelineStage>,
  index: number,
  delta: -1 | 1,
): ReadonlyArray<PipelineStage> => {
  const target = index + delta
  if (target < 0 || target >= stages.length) return stages
  const next = [...stages]
  const current = next[index]
  const swap = next[target]
  if (current === undefined || swap === undefined) return stages
  next[index] = swap
  next[target] = current
  return next
}

interface PipelineDialogProps {
  readonly state: PipelineDialogState
  readonly projects: ReadonlyArray<Project>
  readonly onClose: () => void
}

export function PipelineDialog({ state, projects, onClose }: PipelineDialogProps) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85dvh] max-w-2xl scrollbar-gutter-stable overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {state.mode === "create" ? m.pipelines_dialog_create_title() : m.pipelines_dialog_edit_title()}
          </DialogTitle>
        </DialogHeader>
        <div className="@container">
          <PipelineForm state={state} projects={projects} onDone={onClose} />
        </div>
      </DialogContent>
    </Dialog>
  )
}

function PipelineForm({
  state,
  projects,
  onDone,
}: {
  readonly state: PipelineDialogState
  readonly projects: ReadonlyArray<Project>
  readonly onDone: () => void
}) {
  const editing = state.mode === "edit"
  const refreshList = useAtomRefresh(pipelinesAtom)
  const [draft, setDraft] = useState<Draft>(() => initialDraft(state, projects))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const project = projects.find((candidate) => candidate.id === draft.projectId)
  const environment = environmentOf(project)
  const settings = useSettings(environment)
  const installed = useInstalledProviders(environment)
  const availableProviders = enabledProviders(settings, installed)
  const provider = draft.provider ?? startingProvider(settings, installed)

  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }))
  const updateStage = (index: number, nextStage: PipelineStage) =>
    setDraft((current) => ({
      ...current,
      stages: current.stages.map((item, idx) => (idx === index ? nextStage : item)),
    }))

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (draft.name.trim() === "") {
      startTransition(() => setError(m.pipelines_error_name_required()))
      return
    }
    const stageIssue = findPipelineStageError(draft.stages)
    if (stageIssue !== null) {
      startTransition(() => setError(stageErrorText(stageIssue)))
      return
    }
    startTransition(() => {
      setError(null)
      setSaving(true)
    })
    const fields = {
      name: draft.name.trim(),
      description: draft.description.trim(),
      workspace: draft.workspace,
      provider,
      model: draft.model.trim(),
      effort:
        editing && state.pipeline.provider === provider && state.pipeline.model === draft.model.trim()
          ? state.pipeline.effort
          : null,
      stages: draft.stages,
    }
    const request = editing
      ? callPromise("pipelines.update", { id: state.pipeline.id, ...fields })
      : callPromise("pipelines.create", { projectId: draft.projectId, ...fields })
    void request.then(
      () => {
        startTransition(() => {
          setSaving(false)
          refreshList()
          onDone()
        })
      },
      (cause: unknown) => {
        startTransition(() => {
          setSaving(false)
          setError(errorMessage(cause))
        })
      },
    )
  }

  const projectItems = projects.map((candidate) => ({
    value: candidate.id,
    label: projectName(candidate),
  }))
  const workspaceItems = [
    { value: "worktree", label: m.pipelines_workspace_worktree() },
    { value: "local", label: m.pipelines_workspace_local() },
  ]
  const baseProviders = availableProviders.length > 0 ? availableProviders : ProviderId.literals
  const providerList = baseProviders.includes(provider) ? baseProviders : [provider, ...baseProviders]
  const providerItems = providerList.map((id) => ({
    value: id,
    label: providerLabel[id](),
  }))

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="pipeline-name">{m.pipelines_field_name()}</FieldLabel>
          <Input
            id="pipeline-name"
            required
            value={draft.name}
            onChange={(event) => patch({ name: event.target.value })}
            placeholder={m.pipelines_field_name_placeholder()}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="pipeline-project">{m.pipelines_field_project()}</FieldLabel>
          <Select
            disabled={editing}
            items={projectItems}
            value={draft.projectId}
            onValueChange={(value) => {
              if (typeof value === "string") patch({ projectId: value })
            }}
          >
            <SelectTrigger id="pipeline-project">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {projectItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>

      <Field>
        <FieldLabel htmlFor="pipeline-description">{m.pipelines_field_description()}</FieldLabel>
        <Input
          id="pipeline-description"
          value={draft.description}
          onChange={(event) => patch({ description: event.target.value })}
          placeholder={m.pipelines_field_description_placeholder()}
        />
      </Field>

      <div className="grid grid-cols-1 gap-3 @sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor="pipeline-workspace">{m.pipelines_field_workspace()}</FieldLabel>
          <Select
            items={workspaceItems}
            value={draft.workspace}
            onValueChange={(value) => {
              if (isWorkspace(value)) patch({ workspace: value })
            }}
          >
            <SelectTrigger id="pipeline-workspace">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {workspaceItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="pipeline-provider">{m.pipelines_field_provider()}</FieldLabel>
          <Select
            items={providerItems}
            value={provider}
            onValueChange={(value) => {
              if (isProviderId(value)) patch({ provider: value, model: value === provider ? draft.model : "" })
            }}
          >
            <SelectTrigger id="pipeline-provider">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {providerItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="pipeline-model">{m.pipelines_field_model()}</FieldLabel>
          <Input
            id="pipeline-model"
            value={draft.model}
            onChange={(event) => patch({ model: event.target.value })}
            placeholder={m.pipelines_field_model_placeholder()}
          />
        </Field>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium">{m.pipelines_stages_label()}</span>
          <div className="flex flex-wrap gap-1">
            {(["agent", "gate", "proof", "checkpoint"] as const).map((kind) => (
              <Button
                key={kind}
                type="button"
                variant="outline"
                size="xs"
                onClick={() => patch({ stages: [...draft.stages, createStage(kind, draft.stages)] })}
              >
                <PlusIcon aria-hidden />
                {kind === "agent"
                  ? m.pipelines_stage_add_agent()
                  : kind === "gate"
                    ? m.pipelines_stage_add_gate()
                    : kind === "proof"
                      ? m.pipelines_stage_add_proof()
                      : m.pipelines_stage_add_checkpoint()}
              </Button>
            ))}
          </div>
        </div>

        <ol className="flex flex-col gap-2.5">
          {draft.stages.map((stage, index) => (
            <StageEditorCard
              key={stage.id}
              stage={stage}
              index={index}
              total={draft.stages.length}
              onChange={(nextStage) => updateStage(index, nextStage)}
              onMove={(delta) => patch({ stages: moveStage(draft.stages, index, delta) })}
              onRemove={() => patch({ stages: draft.stages.filter((_, idx) => idx !== index) })}
            />
          ))}
        </ol>
      </div>

      {error !== null && <FieldError>{error}</FieldError>}

      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>{m.pipelines_cancel()}</DialogClose>
        <Button type="submit" disabled={saving || draft.projectId === ""}>
          {editing ? m.pipelines_save() : m.pipelines_create()}
        </Button>
      </DialogFooter>
    </form>
  )
}

function StageEditorCard({
  stage,
  index,
  total,
  onChange,
  onMove,
  onRemove,
}: {
  readonly stage: PipelineStage
  readonly index: number
  readonly total: number
  readonly onChange: (next: PipelineStage) => void
  readonly onMove: (delta: -1 | 1) => void
  readonly onRemove: () => void
}) {
  const [timeoutInput, setTimeoutInput] = useState(() => (stage.kind === "gate" ? String(stage.timeoutSeconds) : "600"))
  const stageLabel = stage.name.trim() || `${index + 1}. ${stageKindLabel(stage.kind)}`
  const gateFailItems = [
    { value: "checkpoint", label: m.pipelines_gate_fail_checkpoint() },
    { value: "fail", label: m.pipelines_gate_fail_stop() },
  ]
  const checkpointPolicyItems = [
    { value: "if_flagged", label: m.pipelines_policy_if_flagged() },
    { value: "always", label: m.pipelines_policy_always() },
  ]

  return (
    <li className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/25 p-3">
      <div className="flex items-center gap-2">
        <Badge variant="secondary" className="tabular-nums">
          {`${index + 1}. ${stageKindLabel(stage.kind)}`}
        </Badge>
        <Input
          aria-label={m.pipelines_stage_name()}
          value={stage.name}
          onChange={(event) => onChange({ ...stage, name: event.target.value })}
          className="h-7 flex-1 text-sm"
        />
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={index === 0}
            aria-label={m.pipelines_stage_move_up({ name: stageLabel })}
            onClick={() => onMove(-1)}
          >
            <ArrowUpIcon aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={index === total - 1}
            aria-label={m.pipelines_stage_move_down({ name: stageLabel })}
            onClick={() => onMove(1)}
          >
            <ArrowDownIcon aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={total <= 1}
            aria-label={m.pipelines_stage_remove({ name: stageLabel })}
            onClick={onRemove}
          >
            <TrashIcon aria-hidden />
          </Button>
        </div>
      </div>

      {stage.kind === "agent" && (
        <div className="flex flex-col gap-2">
          <Field>
            <FieldLabel htmlFor={`stage-${stage.id}-objective`}>{m.pipelines_stage_objective()}</FieldLabel>
            <Textarea
              id={`stage-${stage.id}-objective`}
              rows={2}
              value={stage.objective}
              onChange={(event) => onChange({ ...stage, objective: event.target.value })}
              placeholder={m.pipelines_stage_objective_placeholder()}
            />
          </Field>
          <div className="grid grid-cols-1 gap-2 @sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`stage-${stage.id}-donot`}>{m.pipelines_stage_do_not()}</FieldLabel>
              <Input
                id={`stage-${stage.id}-donot`}
                value={stage.doNot}
                onChange={(event) => onChange({ ...stage, doNot: event.target.value })}
                placeholder={m.pipelines_stage_do_not_placeholder()}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`stage-${stage.id}-verify`}>{m.pipelines_stage_verify_hint()}</FieldLabel>
              <Input
                id={`stage-${stage.id}-verify`}
                value={stage.verifyHint}
                onChange={(event) => onChange({ ...stage, verifyHint: event.target.value })}
                placeholder={m.pipelines_stage_verify_hint_placeholder()}
              />
            </Field>
          </div>
        </div>
      )}

      {stage.kind === "gate" && (
        <div className="flex flex-col gap-2">
          <Field>
            <FieldLabel htmlFor={`stage-${stage.id}-command`}>{m.pipelines_stage_command()}</FieldLabel>
            <Input
              id={`stage-${stage.id}-command`}
              value={stage.command}
              onChange={(event) => onChange({ ...stage, command: event.target.value })}
              placeholder={m.pipelines_stage_command_placeholder()}
              className="font-mono text-xs"
            />
          </Field>
          <div className="grid grid-cols-1 gap-2 @sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`stage-${stage.id}-timeout`}>{m.pipelines_stage_timeout()}</FieldLabel>
              <Input
                id={`stage-${stage.id}-timeout`}
                type="number"
                min={1}
                max={3600}
                value={timeoutInput}
                onChange={(event) => {
                  const raw = event.target.value
                  setTimeoutInput(raw)
                  const parsed = Number(raw)
                  if (raw.trim() !== "" && Number.isFinite(parsed) && parsed >= 1 && parsed <= 3600) {
                    onChange({ ...stage, timeoutSeconds: Math.round(parsed) })
                  }
                }}
                onBlur={() => {
                  const parsed = Number(timeoutInput)
                  const clamped =
                    timeoutInput.trim() === "" || !Number.isFinite(parsed)
                      ? 60
                      : Math.max(1, Math.min(3600, Math.round(parsed)))
                  setTimeoutInput(String(clamped))
                  if (clamped !== stage.timeoutSeconds) {
                    onChange({ ...stage, timeoutSeconds: clamped })
                  }
                }}
                className="font-mono text-xs"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`stage-${stage.id}-onfail`}>{m.pipelines_stage_on_fail()}</FieldLabel>
              <Select
                items={gateFailItems}
                value={stage.onFail}
                onValueChange={(value) => {
                  if (isGateFailPolicy(value)) onChange({ ...stage, onFail: value })
                }}
              >
                <SelectTrigger id={`stage-${stage.id}-onfail`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {gateFailItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
        </div>
      )}

      {stage.kind === "proof" && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-xs">
              <Switch
                checked={stage.requirePassingGates}
                onCheckedChange={(checked) => onChange({ ...stage, requirePassingGates: checked })}
              />
              <span>{m.pipelines_stage_require_gates()}</span>
            </label>
            <label className="flex items-center gap-2 text-xs">
              <Switch
                checked={stage.requireDiff}
                onCheckedChange={(checked) => onChange({ ...stage, requireDiff: checked })}
              />
              <span>{m.pipelines_stage_require_diff()}</span>
            </label>
            <label className="flex items-center gap-2 text-xs">
              <Switch
                checked={stage.requireArtifact}
                onCheckedChange={(checked) => onChange({ ...stage, requireArtifact: checked })}
              />
              <span>{m.pipelines_stage_require_artifact()}</span>
            </label>
          </div>
          <div className="grid grid-cols-1 gap-2 @sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`stage-${stage.id}-maxfiles`}>{m.pipelines_stage_max_files()}</FieldLabel>
              <Input
                id={`stage-${stage.id}-maxfiles`}
                type="number"
                min={1}
                value={stage.maxChangedFiles === null ? "" : String(stage.maxChangedFiles)}
                onChange={(event) => {
                  const trimmed = event.target.value.trim()
                  onChange({
                    ...stage,
                    maxChangedFiles: trimmed === "" ? null : Math.max(1, Number(trimmed) || 1),
                  })
                }}
                className="font-mono text-xs"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`stage-${stage.id}-capture`}>{m.pipelines_stage_capture_command()}</FieldLabel>
              <Input
                id={`stage-${stage.id}-capture`}
                value={stage.captureCommand ?? ""}
                onChange={(event) =>
                  onChange({
                    ...stage,
                    captureCommand: event.target.value.trim() === "" ? null : event.target.value,
                  })
                }
                placeholder={m.pipelines_stage_capture_placeholder()}
                className="font-mono text-xs"
              />
            </Field>
          </div>
        </div>
      )}

      {stage.kind === "checkpoint" && (
        <div className="flex flex-col gap-2">
          <Field>
            <FieldLabel htmlFor={`stage-${stage.id}-prompt`}>{m.pipelines_stage_checkpoint_prompt()}</FieldLabel>
            <Input
              id={`stage-${stage.id}-prompt`}
              value={stage.prompt}
              onChange={(event) => onChange({ ...stage, prompt: event.target.value })}
              placeholder={m.pipelines_stage_checkpoint_prompt_placeholder()}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`stage-${stage.id}-policy`}>{m.pipelines_stage_checkpoint_policy()}</FieldLabel>
            <Select
              items={checkpointPolicyItems}
              value={stage.policy}
              onValueChange={(value) => {
                if (isCheckpointPolicy(value)) onChange({ ...stage, policy: value })
              }}
            >
              <SelectTrigger id={`stage-${stage.id}-policy`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {checkpointPolicyItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
      )}
    </li>
  )
}

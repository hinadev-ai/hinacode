import { Schema } from "effect"
import { ProviderId } from "./agent.ts"
import { ChangedFileStatus, RoutineWorkspace, Timestamp } from "./domain.ts"

export const MAX_PIPELINE_STAGES = 20
export const MAX_PIPELINE_REVISIONS = 10
export const MAX_PROOF_FILES = 50
export const MAX_OUTPUT_BYTES = 16_384

export const AgentStage = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literal("agent"),
  name: Schema.String,
  objective: Schema.String,
  doNot: Schema.String,
  verifyHint: Schema.String,
  provider: Schema.NullOr(ProviderId),
  model: Schema.NullOr(Schema.String),
  effort: Schema.NullOr(Schema.String),
})
export type AgentStage = typeof AgentStage.Type

export const GateFailPolicy = Schema.Literals(["fail", "checkpoint"])
export type GateFailPolicy = typeof GateFailPolicy.Type

export const GateStage = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literal("gate"),
  name: Schema.String,
  command: Schema.String,
  timeoutSeconds: Schema.Int,
  onFail: GateFailPolicy,
})
export type GateStage = typeof GateStage.Type

export const ProofStage = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literal("proof"),
  name: Schema.String,
  requirePassingGates: Schema.Boolean,
  requireDiff: Schema.Boolean,
  requireArtifact: Schema.Boolean,
  maxChangedFiles: Schema.NullOr(Schema.Int),
  captureCommand: Schema.NullOr(Schema.String),
})
export type ProofStage = typeof ProofStage.Type

export const CheckpointPolicy = Schema.Literals(["always", "if_flagged"])
export type CheckpointPolicy = typeof CheckpointPolicy.Type

export const CheckpointStage = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literal("checkpoint"),
  name: Schema.String,
  prompt: Schema.String,
  policy: CheckpointPolicy,
})
export type CheckpointStage = typeof CheckpointStage.Type

export const PipelineStage = Schema.Union([AgentStage, GateStage, ProofStage, CheckpointStage])
export type PipelineStage = typeof PipelineStage.Type
export type PipelineStageKind = PipelineStage["kind"]

export const PipelineStageKindSchema = Schema.Literals(["agent", "gate", "proof", "checkpoint"])

export const PipelineRunStatus = Schema.Literals([
  "queued",
  "running",
  "awaiting_decision",
  "waiting_limit",
  "completed",
  "failed",
  "cancelled",
])
export type PipelineRunStatus = typeof PipelineRunStatus.Type

export const PipelineStageStatus = Schema.Literals([
  "pending",
  "running",
  "passed",
  "flagged",
  "auto_approved",
  "awaiting_decision",
  "approved",
  "revision_requested",
  "failed",
  "skipped",
])
export type PipelineStageStatus = typeof PipelineStageStatus.Type

export const ProofGateEntry = Schema.Struct({
  stageId: Schema.String,
  stageName: Schema.String,
  command: Schema.String,
  passed: Schema.Boolean,
  exitCode: Schema.Int,
  durationMs: Schema.Int,
  outputTail: Schema.String,
})
export type ProofGateEntry = typeof ProofGateEntry.Type

export const ProofArtifactRef = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  kind: Schema.String,
})
export type ProofArtifactRef = typeof ProofArtifactRef.Type

export const ProofDiffSummary = Schema.Struct({
  fileCount: Schema.Int,
  added: Schema.Int,
  modified: Schema.Int,
  deleted: Schema.Int,
  files: Schema.Array(Schema.Struct({ path: Schema.String, status: ChangedFileStatus })),
  truncated: Schema.Boolean,
})
export type ProofDiffSummary = typeof ProofDiffSummary.Type

export const PipelineFlag = Schema.Union([
  Schema.Struct({ code: Schema.Literal("no_passing_gate_after_changes") }),
  Schema.Struct({ code: Schema.Literal("gates_failed"), names: Schema.Array(Schema.String) }),
  Schema.Struct({ code: Schema.Literal("no_repo_changes") }),
  Schema.Struct({ code: Schema.Literal("missing_proof_artifact") }),
  Schema.Struct({ code: Schema.Literal("too_many_changed_files"), count: Schema.Int, limit: Schema.Int }),
  Schema.Struct({ code: Schema.Literal("gate_timed_out"), name: Schema.String, timeoutSeconds: Schema.Int }),
  Schema.Struct({ code: Schema.Literal("gate_exited"), name: Schema.String, exitCode: Schema.Int }),
  Schema.Struct({ code: Schema.Literal("capture_exited"), exitCode: Schema.Int }),
  Schema.Struct({ code: Schema.Literal("capture_snapshot_failed") }),
  Schema.Struct({ code: Schema.Literal("capture_verify_failed") }),
  Schema.Struct({ code: Schema.Literal("capture_modified_workspace") }),
  Schema.Struct({ code: Schema.Literal("capture_outside_gates") }),
  Schema.Struct({ code: Schema.Literal("dirty_submodule"), path: Schema.String }),
  Schema.Struct({ code: Schema.Literal("diff_snapshot_failed") }),
  Schema.Struct({ code: Schema.Literal("workspace_edited_after_verification") }),
  Schema.Struct({ code: Schema.Literal("baseline_snapshot_unavailable") }),
  Schema.Struct({ code: Schema.Literal("no_fresh_passing_gate") }),
  Schema.Struct({ code: Schema.Literal("no_clean_proof_bundle") }),
])
export type PipelineFlag = typeof PipelineFlag.Type
export type PipelineFlagCode = PipelineFlag["code"]

export const PIPELINE_FLAG_CODES: ReadonlyArray<PipelineFlagCode> = [
  "no_passing_gate_after_changes",
  "gates_failed",
  "no_repo_changes",
  "missing_proof_artifact",
  "too_many_changed_files",
  "gate_timed_out",
  "gate_exited",
  "capture_exited",
  "capture_snapshot_failed",
  "capture_verify_failed",
  "capture_modified_workspace",
  "capture_outside_gates",
  "dirty_submodule",
  "diff_snapshot_failed",
  "workspace_edited_after_verification",
  "baseline_snapshot_unavailable",
  "no_fresh_passing_gate",
  "no_clean_proof_bundle",
]

export const PipelineStageSummary = Schema.Union([
  Schema.Struct({ code: Schema.Literal("agent_completed"), threadId: Schema.String }),
  Schema.Struct({ code: Schema.Literal("agent_usage_limit_outside_stage") }),
  Schema.Struct({ code: Schema.Literal("agent_interrupted") }),
  Schema.Struct({ code: Schema.Literal("agent_stopped") }),
  Schema.Struct({ code: Schema.Literal("agent_failed") }),
  Schema.Struct({ code: Schema.Literal("agent_incomplete_after_limit") }),
  Schema.Struct({ code: Schema.Literal("gate_passed"), durationMs: Schema.Int }),
  Schema.Struct({ code: Schema.Literal("gate_timed_out"), timeoutSeconds: Schema.Int }),
  Schema.Struct({ code: Schema.Literal("gate_exited"), exitCode: Schema.Int }),
  Schema.Struct({
    code: Schema.Literal("proof_passed"),
    fileCount: Schema.Int,
    gatesPassed: Schema.Int,
    gatesTotal: Schema.Int,
    artifactCount: Schema.Int,
  }),
  Schema.Struct({ code: Schema.Literal("proof_flagged"), flags: Schema.Array(PipelineFlag) }),
  Schema.Struct({ code: Schema.Literal("proof_failed"), flags: Schema.Array(PipelineFlag) }),
  Schema.Struct({ code: Schema.Literal("checkpoint_auto_approved") }),
  Schema.Struct({ code: Schema.Literal("checkpoint_prompt"), text: Schema.String }),
])
export type PipelineStageSummary = typeof PipelineStageSummary.Type
export type PipelineStageSummaryCode = PipelineStageSummary["code"]

export const PIPELINE_STAGE_SUMMARY_CODES: ReadonlyArray<PipelineStageSummaryCode> = [
  "agent_completed",
  "agent_usage_limit_outside_stage",
  "agent_interrupted",
  "agent_stopped",
  "agent_failed",
  "agent_incomplete_after_limit",
  "gate_passed",
  "gate_timed_out",
  "gate_exited",
  "proof_passed",
  "proof_flagged",
  "proof_failed",
  "checkpoint_auto_approved",
  "checkpoint_prompt",
]

export const encodePipelineStageSummary = Schema.encodeSync(Schema.fromJsonString(PipelineStageSummary))

export const PipelineRunError = Schema.Union([
  Schema.Struct({ code: Schema.Literal("stage_failed"), summary: PipelineStageSummary }),
  Schema.Struct({ code: Schema.Literal("gate_failed"), name: Schema.String, summary: PipelineStageSummary }),
  Schema.Struct({ code: Schema.Literal("cancelled_by_user") }),
  Schema.Struct({ code: Schema.Literal("aborted_at_checkpoint") }),
  Schema.Struct({ code: Schema.Literal("pipeline_deleted") }),
  Schema.Struct({ code: Schema.Literal("custom"), message: Schema.String }),
])
export type PipelineRunError = typeof PipelineRunError.Type
export type PipelineRunErrorCode = PipelineRunError["code"]

export const PIPELINE_RUN_ERROR_CODES: ReadonlyArray<PipelineRunErrorCode> = [
  "stage_failed",
  "gate_failed",
  "cancelled_by_user",
  "aborted_at_checkpoint",
  "pipeline_deleted",
  "custom",
]

export const encodePipelineRunError = Schema.encodeSync(Schema.fromJsonString(PipelineRunError))

export const pipelineFlagKey = (flag: PipelineFlag): string => JSON.stringify(flag)

export const formatPipelineFlagEnglish = (flag: PipelineFlag): string => {
  switch (flag.code) {
    case "no_passing_gate_after_changes":
      return "No passing deterministic gate ran after the latest changes"
    case "gates_failed":
      return `Deterministic gate failed: ${flag.names.join(", ")}`
    case "no_repo_changes":
      return "No repository changes detected"
    case "missing_proof_artifact":
      return "Required proof artifact was not published"
    case "too_many_changed_files":
      return `Changed ${flag.count} files (limit ${flag.limit})`
    case "gate_timed_out":
      return `Gate "${flag.name}": Timed out after ${flag.timeoutSeconds}s`
    case "gate_exited":
      return `Gate "${flag.name}": Exited with code ${flag.exitCode}`
    case "capture_exited":
      return `Proof capture command exited with code ${flag.exitCode}`
    case "capture_snapshot_failed":
      return "Could not snapshot workspace to capture diff stats"
    case "capture_verify_failed":
      return "Could not verify whether proof capture command modified workspace files"
    case "capture_modified_workspace":
      return "Proof capture command modified workspace files after gates ran"
    case "capture_outside_gates":
      return "Custom post-gate capture command ran outside deterministic gates"
    case "dirty_submodule":
      return `Submodule ${flag.path} has uncommitted changes`
    case "diff_snapshot_failed":
      return "Could not snapshot workspace to verify repository diff"
    case "workspace_edited_after_verification":
      return "Workspace was edited after the latest gate or proof stage"
    case "baseline_snapshot_unavailable":
      return "Baseline workspace snapshot was unavailable"
    case "no_fresh_passing_gate":
      return "No fresh passing gate ran before checkpoint"
    case "no_clean_proof_bundle":
      return "No clean proof bundle ran before checkpoint"
  }
}

export const formatPipelineStageSummaryEnglish = (summary: PipelineStageSummary): string => {
  switch (summary.code) {
    case "agent_completed":
      return `Completed in thread ${summary.threadId}`
    case "agent_usage_limit_outside_stage":
      return "Agent turn hit a usage limit outside this stage"
    case "agent_interrupted":
      return "Agent turn was interrupted"
    case "agent_stopped":
      return "Agent turn was stopped"
    case "agent_failed":
      return "Agent turn failed"
    case "agent_incomplete_after_limit":
      return "Agent turn did not complete after usage limit was cleared"
    case "gate_passed":
      return `Passed in ${summary.durationMs}ms`
    case "gate_timed_out":
      return `Timed out after ${summary.timeoutSeconds}s`
    case "gate_exited":
      return `Exited with code ${summary.exitCode}`
    case "proof_passed":
      return `${summary.fileCount} ${summary.fileCount === 1 ? "file" : "files"} changed, ${summary.gatesPassed}/${summary.gatesTotal} gates passed, ${summary.artifactCount} ${summary.artifactCount === 1 ? "artifact" : "artifacts"}`
    case "proof_flagged":
      return summary.flags.map(formatPipelineFlagEnglish).join("; ")
    case "proof_failed":
      return `Proof requirements not met: ${summary.flags.map(formatPipelineFlagEnglish).join("; ")}`
    case "checkpoint_auto_approved":
      return "All deterministic checks passed; skipped human interruption"
    case "checkpoint_prompt":
      return summary.text
  }
}

export const ProofBundle = Schema.Struct({
  capturedAt: Timestamp,
  diff: ProofDiffSummary,
  gates: Schema.Array(ProofGateEntry),
  artifacts: Schema.Array(ProofArtifactRef),
  captureCommand: Schema.NullOr(Schema.String),
  captureOutput: Schema.NullOr(Schema.String),
  flags: Schema.Array(PipelineFlag),
})
export type ProofBundle = typeof ProofBundle.Type

export const PipelineStageRun = Schema.Struct({
  id: Schema.String,
  runId: Schema.String,
  stageId: Schema.String,
  stageIndex: Schema.Int,
  stageKind: PipelineStageKindSchema,
  stageName: Schema.String,
  attempt: Schema.Int,
  status: PipelineStageStatus,
  summary: Schema.NullOr(PipelineStageSummary),
  output: Schema.NullOr(Schema.String),
  exitCode: Schema.NullOr(Schema.Int),
  durationMs: Schema.NullOr(Schema.Int),
  decisionNote: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Timestamp),
  finishedAt: Schema.NullOr(Timestamp),
})
export type PipelineStageRun = typeof PipelineStageRun.Type

export const PipelineRunSummary = Schema.Struct({
  id: Schema.String,
  pipelineId: Schema.String,
  projectId: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  status: PipelineRunStatus,
  input: Schema.String,
  currentStageIndex: Schema.Int,
  revisionCount: Schema.Int,
  flagged: Schema.Boolean,
  flagReasons: Schema.Array(PipelineFlag),
  error: Schema.NullOr(PipelineRunError),
  startedAt: Timestamp,
  updatedAt: Timestamp,
  finishedAt: Schema.NullOr(Timestamp),
})
export type PipelineRunSummary = typeof PipelineRunSummary.Type

export const PipelineRunDetail = Schema.Struct({
  ...PipelineRunSummary.fields,
  pipelineName: Schema.String,
  stageCount: Schema.Int,
  proof: Schema.NullOr(ProofBundle),
  stages: Schema.Array(PipelineStageRun),
})
export type PipelineRunDetail = typeof PipelineRunDetail.Type

export const PipelineDefinitionSnapshot = Schema.Struct({
  name: Schema.String,
  workspace: RoutineWorkspace,
  provider: ProviderId,
  model: Schema.String,
  effort: Schema.NullOr(Schema.String),
  stages: Schema.Array(PipelineStage),
})
export type PipelineDefinitionSnapshot = typeof PipelineDefinitionSnapshot.Type

export const Pipeline = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  name: Schema.String,
  description: Schema.String,
  workspace: RoutineWorkspace,
  provider: ProviderId,
  model: Schema.String,
  effort: Schema.NullOr(Schema.String),
  stages: Schema.Array(PipelineStage),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  lastRun: Schema.NullOr(PipelineRunSummary),
})
export type Pipeline = typeof Pipeline.Type

export const PipelineInput = Schema.Struct({
  projectId: Schema.String,
  name: Schema.String,
  description: Schema.String,
  workspace: RoutineWorkspace,
  provider: ProviderId,
  model: Schema.String,
  effort: Schema.NullOr(Schema.String),
  stages: Schema.Array(PipelineStage),
})
export type PipelineInput = typeof PipelineInput.Type

export const PipelineDecision = Schema.Union([
  Schema.Struct({ action: Schema.Literal("approve"), note: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ action: Schema.Literal("revise"), note: Schema.String }),
  Schema.Struct({ action: Schema.Literal("abort"), note: Schema.optionalKey(Schema.String) }),
])
export type PipelineDecision = typeof PipelineDecision.Type

const PIPELINE_AUTHOR = "pipeline:"
export const pipelineAuthor = (pipelineId: string) => `${PIPELINE_AUTHOR}${pipelineId}`
export const pipelineIdOf = (createdBy: string) =>
  createdBy.startsWith(PIPELINE_AUTHOR) ? createdBy.slice(PIPELINE_AUTHOR.length) : null

const PIPELINE_STAGE_MESSAGE = "pipeline-stage:"
export const pipelineStageMessageId = (stageRunId: string, nonce: string) =>
  `${PIPELINE_STAGE_MESSAGE}${stageRunId}:${nonce}`
export const pipelineStageRunIdOf = (messageId: string | null | undefined) => {
  if (typeof messageId !== "string" || !messageId.startsWith(PIPELINE_STAGE_MESSAGE)) return null
  const rest = messageId.slice(PIPELINE_STAGE_MESSAGE.length)
  const separator = rest.indexOf(":")
  return separator > 0 ? rest.slice(0, separator) : null
}

export const pipelineRunTransitions: Readonly<Record<PipelineRunStatus, ReadonlyArray<PipelineRunStatus>>> = {
  queued: ["running", "failed", "cancelled"],
  running: ["waiting_limit", "awaiting_decision", "completed", "failed", "cancelled"],
  waiting_limit: ["running", "failed", "cancelled"],
  awaiting_decision: ["running", "completed", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
}

export const isRunTerminal = (status: PipelineRunStatus) =>
  status === "completed" || status === "failed" || status === "cancelled"

export const isRunActive = (status: PipelineRunStatus) =>
  status === "queued" || status === "running" || status === "waiting_limit"

export const runNeedsAttention = (status: PipelineRunStatus) => status === "awaiting_decision"

export const hasDownstreamCheckpoint = (stages: ReadonlyArray<PipelineStage>, afterIndex: number) =>
  stages.slice(afterIndex + 1).some((stage) => stage.kind === "checkpoint")

export const revisionTargetIndex = (stages: ReadonlyArray<PipelineStage>, checkpointIndex: number) => {
  for (let index = checkpointIndex - 1; index >= 0; index -= 1) {
    if (stages[index]?.kind === "agent") return index
  }
  return 0
}

export const shouldPauseAtCheckpoint = (policy: CheckpointPolicy, flagged: boolean) => policy === "always" || flagged

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder()

export const truncateOutput = (text: string, maxBytes = MAX_OUTPUT_BYTES) => {
  const bytes = utf8Encoder.encode(text)
  if (bytes.byteLength <= maxBytes) return text
  const marker = "... [truncated]\n"
  const markerBytes = utf8Encoder.encode(marker)
  if (maxBytes <= markerBytes.byteLength) return utf8Decoder.decode(markerBytes.subarray(0, maxBytes))
  const budget = maxBytes - markerBytes.byteLength
  let start = bytes.byteLength - budget
  while (start < bytes.byteLength && (bytes[start]! & 0xc0) === 0x80) start += 1
  return `${marker}${utf8Decoder.decode(bytes.subarray(start))}`
}

export const summarizeDiff = (
  files: ReadonlyArray<{ readonly path: string; readonly status: ChangedFileStatus }>,
): ProofDiffSummary => {
  let added = 0
  let modified = 0
  let deleted = 0
  for (const file of files) {
    if (file.status === "added" || file.status === "untracked") added += 1
    else if (file.status === "deleted") deleted += 1
    else modified += 1
  }
  return {
    fileCount: files.length,
    added,
    modified,
    deleted,
    files: files.slice(0, MAX_PROOF_FILES),
    truncated: files.length > MAX_PROOF_FILES,
  }
}

export const evaluateProofFlags = (
  stage: ProofStage,
  bundle: Pick<ProofBundle, "diff" | "gates" | "artifacts">,
): ReadonlyArray<PipelineFlag> => {
  const flags: Array<PipelineFlag> = []
  if (stage.requirePassingGates) {
    if (bundle.gates.length === 0) {
      flags.push({ code: "no_passing_gate_after_changes" })
    } else if (bundle.gates.some((gate) => !gate.passed)) {
      const failed = bundle.gates.filter((gate) => !gate.passed).map((gate) => gate.stageName)
      flags.push({ code: "gates_failed", names: failed })
    }
  }
  if (stage.requireDiff && bundle.diff.fileCount === 0) {
    flags.push({ code: "no_repo_changes" })
  }
  if (stage.requireArtifact && bundle.artifacts.length === 0) {
    flags.push({ code: "missing_proof_artifact" })
  }
  if (stage.maxChangedFiles !== null && bundle.diff.fileCount > stage.maxChangedFiles) {
    flags.push({ code: "too_many_changed_files", count: bundle.diff.fileCount, limit: stage.maxChangedFiles })
  }
  return flags
}

export const compileAgentStagePrompt = (input: {
  readonly pipelineName: string
  readonly stage: AgentStage
  readonly stageNumber: number
  readonly totalStages: number
  readonly runInput: string
  readonly revisionNote?: string | undefined
  readonly failedGateSummary?: string | undefined
}) => {
  const sections: Array<string> = [
    `[HinaCode Pipeline: ${input.pipelineName} — Stage ${input.stageNumber}/${input.totalStages}: ${input.stage.name}]`,
  ]
  if (input.runInput.trim() !== "") {
    sections.push(`Task context:\n${input.runInput.trim()}`)
  }
  sections.push(`Objective:\n${input.stage.objective.trim()}`)
  if (input.stage.doNot.trim() !== "") {
    sections.push(`Constraints (do not):\n${input.stage.doNot.trim()}`)
  }
  if (input.stage.verifyHint.trim() !== "") {
    sections.push(`Verification target:\n${input.stage.verifyHint.trim()}`)
  }
  if (input.failedGateSummary !== undefined && input.failedGateSummary.trim() !== "") {
    sections.push(`Previous deterministic gate output:\n${input.failedGateSummary.trim()}`)
  }
  if (input.revisionNote !== undefined && input.revisionNote.trim() !== "") {
    sections.push(`Operator revision request:\n${input.revisionNote.trim()}`)
  }
  return sections.join("\n\n")
}

export type PipelineStageValidationError =
  | { readonly code: "empty" }
  | { readonly code: "too_many"; readonly max: number }
  | { readonly code: "missing_id" }
  | { readonly code: "duplicate_id"; readonly id: string }
  | { readonly code: "missing_name" }
  | { readonly code: "missing_objective"; readonly name: string }
  | { readonly code: "missing_command"; readonly name: string }
  | { readonly code: "invalid_timeout"; readonly name: string }
  | { readonly code: "invalid_max_files"; readonly name: string }
  | { readonly code: "missing_prompt"; readonly name: string }

export const findPipelineStageError = (stages: ReadonlyArray<PipelineStage>): PipelineStageValidationError | null => {
  if (stages.length === 0) return { code: "empty" }
  if (stages.length > MAX_PIPELINE_STAGES) return { code: "too_many", max: MAX_PIPELINE_STAGES }
  const seen = new Set<string>()
  for (const stage of stages) {
    if (stage.id.trim() === "") return { code: "missing_id" }
    if (seen.has(stage.id)) return { code: "duplicate_id", id: stage.id }
    seen.add(stage.id)
    if (stage.name.trim() === "") return { code: "missing_name" }
    switch (stage.kind) {
      case "agent":
        if (stage.objective.trim() === "") return { code: "missing_objective", name: stage.name }
        break
      case "gate":
        if (stage.command.trim() === "") return { code: "missing_command", name: stage.name }
        if (stage.timeoutSeconds < 1 || stage.timeoutSeconds > 3600) {
          return { code: "invalid_timeout", name: stage.name }
        }
        break
      case "proof":
        if (stage.maxChangedFiles !== null && stage.maxChangedFiles < 1) {
          return { code: "invalid_max_files", name: stage.name }
        }
        break
      case "checkpoint":
        if (stage.prompt.trim() === "") return { code: "missing_prompt", name: stage.name }
        break
      default: {
        const _exhaustive: never = stage
        return _exhaustive
      }
    }
  }
  return null
}

export const validatePipelineStages = (stages: ReadonlyArray<PipelineStage>): string | null => {
  const issue = findPipelineStageError(stages)
  if (issue === null) return null
  switch (issue.code) {
    case "empty":
      return "A pipeline needs at least one stage"
    case "too_many":
      return `A pipeline can have at most ${issue.max} stages`
    case "missing_id":
      return "Every stage needs an id"
    case "duplicate_id":
      return `Duplicate stage id "${issue.id}"`
    case "missing_name":
      return "Every stage needs a name"
    case "missing_objective":
      return `Agent stage "${issue.name}" needs an objective`
    case "missing_command":
      return `Gate stage "${issue.name}" needs a command`
    case "invalid_timeout":
      return `Gate stage "${issue.name}" timeout must be between 1 and 3600 seconds`
    case "invalid_max_files":
      return `Proof stage "${issue.name}" max changed files must be at least 1`
    case "missing_prompt":
      return `Checkpoint stage "${issue.name}" needs a decision prompt`
  }
}

export interface PipelineTemplate {
  readonly id: string
  readonly workspace: RoutineWorkspace
  readonly stages: ReadonlyArray<PipelineStage>
}

export const PIPELINE_TEMPLATES: ReadonlyArray<PipelineTemplate> = [
  {
    id: "bugfix-proof",
    workspace: "worktree",
    stages: [
      {
        id: "implement",
        kind: "agent",
        name: "Implement fix",
        objective: "Reproduce the issue, implement the minimal root-cause fix, and add a focused regression test.",
        doNot: "Do not refactor unrelated modules or weaken existing tests.",
        verifyHint: "Ensure typecheck, lint, and the targeted test pass before finishing.",
        provider: null,
        model: null,
        effort: null,
      },
      {
        id: "verify-gate",
        kind: "gate",
        name: "Static & test gate",
        command: "pnpm typecheck && pnpm lint && pnpm test",
        timeoutSeconds: 600,
        onFail: "checkpoint",
      },
      {
        id: "proof-bundle",
        kind: "proof",
        name: "Collect proof bundle",
        requirePassingGates: true,
        requireDiff: true,
        requireArtifact: false,
        maxChangedFiles: 15,
        captureCommand: "git diff --stat",
      },
      {
        id: "decision",
        kind: "checkpoint",
        name: "Human sign-off",
        prompt: "Review the diff summary and deterministic gate output before accepting this fix.",
        policy: "if_flagged",
      },
    ],
  },
  {
    id: "pr-hardening",
    workspace: "worktree",
    stages: [
      {
        id: "harden",
        kind: "agent",
        name: "Audit & tighten",
        objective: "Inspect the branch changes, fix edge cases, and confirm every modified behavior is tested.",
        doNot: "Do not expand feature scope or add speculative abstractions.",
        verifyHint: "Leave a concise summary of verified edge cases and publish a proof document if visual.",
        provider: null,
        model: null,
        effort: null,
      },
      {
        id: "ci-gate",
        kind: "gate",
        name: "Build & check gate",
        command: "pnpm typecheck && pnpm lint && pnpm build",
        timeoutSeconds: 600,
        onFail: "fail",
      },
      {
        id: "proof",
        kind: "proof",
        name: "Evidence check",
        requirePassingGates: true,
        requireDiff: true,
        requireArtifact: false,
        maxChangedFiles: null,
        captureCommand: null,
      },
      {
        id: "release-checkpoint",
        kind: "checkpoint",
        name: "Ready to open PR",
        prompt: "Confirm the evidence bundle looks ready to share for review.",
        policy: "always",
      },
    ],
  },
  {
    id: "audited-refactor",
    workspace: "worktree",
    stages: [
      {
        id: "refactor",
        kind: "agent",
        name: "Scoped refactor",
        objective: "Perform the requested structural cleanup while keeping observable behavior identical.",
        doNot: "Do not change external contracts or delete assertions to make tests pass.",
        verifyHint: "Verify existing unit and integration tests stay green without altering expected behavior.",
        provider: null,
        model: null,
        effort: null,
      },
      {
        id: "test-gate",
        kind: "gate",
        name: "Regression gate",
        command: "pnpm typecheck && pnpm test",
        timeoutSeconds: 600,
        onFail: "checkpoint",
      },
      {
        id: "diff-proof",
        kind: "proof",
        name: "Diff & blast-radius proof",
        requirePassingGates: true,
        requireDiff: true,
        requireArtifact: false,
        maxChangedFiles: 25,
        captureCommand: "git diff --shortstat",
      },
      {
        id: "review-checkpoint",
        kind: "checkpoint",
        name: "Blast-radius review",
        prompt: "Approve the refactor or send revision feedback back to the agent stage.",
        policy: "if_flagged",
      },
    ],
  },
]

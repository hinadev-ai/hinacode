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

export const ProofBundle = Schema.Struct({
  capturedAt: Timestamp,
  diff: ProofDiffSummary,
  gates: Schema.Array(ProofGateEntry),
  artifacts: Schema.Array(ProofArtifactRef),
  captureCommand: Schema.NullOr(Schema.String),
  captureOutput: Schema.NullOr(Schema.String),
  flags: Schema.Array(Schema.String),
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
  summary: Schema.NullOr(Schema.String),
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
  flagReasons: Schema.Array(Schema.String),
  error: Schema.NullOr(Schema.String),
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
): ReadonlyArray<string> => {
  const flags: Array<string> = []
  if (stage.requirePassingGates) {
    if (bundle.gates.length === 0) {
      flags.push("No passing deterministic gate ran after the latest changes")
    } else if (bundle.gates.some((gate) => !gate.passed)) {
      const failed = bundle.gates.filter((gate) => !gate.passed).map((gate) => gate.stageName)
      flags.push(`Deterministic gate failed: ${failed.join(", ")}`)
    }
  }
  if (stage.requireDiff && bundle.diff.fileCount === 0) {
    flags.push("No repository changes detected")
  }
  if (stage.requireArtifact && bundle.artifacts.length === 0) {
    flags.push("Required proof artifact was not published")
  }
  if (stage.maxChangedFiles !== null && bundle.diff.fileCount > stage.maxChangedFiles) {
    flags.push(`Changed ${bundle.diff.fileCount} files (limit ${stage.maxChangedFiles})`)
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

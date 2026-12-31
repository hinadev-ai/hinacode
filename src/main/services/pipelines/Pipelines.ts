import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Cause, Clock, Context, Duration, Effect, FiberMap, FileSystem, Layer, Option, Schema, Semaphore } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import { ProviderId } from "../../../shared/agent.ts"
import { RoutineWorkspace, Timestamp, type WorkspaceChoice } from "../../../shared/domain.ts"
import { resetHasPassed, resumeGraceMs } from "../../../shared/limits.ts"
import {
  type AgentStage,
  type CheckpointStage,
  compileAgentStagePrompt,
  encodePipelineActionError,
  encodePipelineRunError,
  encodePipelineStageSummary,
  evaluateProofFlags,
  findPipelineStageError,
  formatGateSummaryEnglish,
  type GateStage,
  hasDownstreamCheckpoint,
  isRunTerminal,
  MAX_OUTPUT_BYTES,
  MAX_PIPELINE_REVISIONS,
  type Pipeline,
  PipelineActionError,
  type PipelineDecision,
  PipelineDefinitionSnapshot,
  PipelineFlag,
  type PipelineInput,
  pipelineAuthor,
  pipelineFlagKey,
  pipelineStageMessageId,
  pipelineStageRunIdOf,
  type PipelineRunDetail,
  PipelineRunError,
  PipelineRunStatus,
  PipelineRunSummary,
  PipelineStage,
  PipelineStageKindSchema,
  PipelineStageRun,
  PipelineStageStatus,
  PipelineStageSummary,
  ProofBundle,
  type ProofGateEntry,
  type ProofStage,
  revisionTargetIndex,
  shouldPauseAtCheckpoint,
  summarizeDiff,
  truncateOutput,
  validatePipelineStages,
} from "../../../shared/pipeline.ts"
import { AgentRunner } from "../AgentRunner.ts"
import { Artifacts } from "../Artifacts.ts"
import { nowIso } from "../clock.ts"
import { NotFoundError, type PersistenceError, persistence } from "../errors.ts"
import { Events } from "../Events.ts"
import { Git } from "../Git.ts"
import { Messages } from "../Messages.ts"
import { newThreadOptions } from "../newThread.ts"
import { Projects } from "../Projects.ts"
import { Settings } from "../Settings.ts"
import { Threads } from "../Threads.ts"
import {
  diffTreesNoFilters,
  pipelineGitObjectEnv,
  type PipelineSnapshotResult,
  snapshotWorkingTreeNoFilters,
} from "../workingTree.ts"
import { Worktrees } from "../Worktrees.ts"
import { GateExecutor } from "./GateExecutor.ts"

export const MAX_PIPELINES = 100
const DEFAULT_RUN_LIMIT = 50
const BASE_TREE_UNAVAILABLE = "unavailable"
const SAFE_GIT_CAPTURE_ARGS = new Map<string, ReadonlyArray<string>>([
  ["git diff --stat", ["--stat"]],
  ["git diff --shortstat", ["--shortstat"]],
])

export class PipelineError extends Schema.TaggedError<PipelineError>()("PipelineError", {
  reason: Schema.String,
  actionError: Schema.optionalKey(PipelineActionError),
  runError: Schema.optionalKey(PipelineRunError),
}) {
  override get message(): string {
    return this.actionError !== undefined ? encodePipelineActionError(this.actionError) : this.reason
  }
}

export interface UpdatePipeline extends Partial<Omit<PipelineInput, "projectId">> {
  readonly id: string
}

type Failure = PersistenceError | NotFoundError | PipelineError

export class Pipelines extends Context.Service<
  Pipelines,
  {
    readonly list: Effect.Effect<ReadonlyArray<Pipeline>, PersistenceError>
    readonly get: (id: string) => Effect.Effect<Pipeline, PersistenceError | NotFoundError>
    readonly create: (input: PipelineInput) => Effect.Effect<Pipeline, Failure>
    readonly update: (input: UpdatePipeline) => Effect.Effect<Pipeline, Failure>
    readonly remove: (id: string) => Effect.Effect<void, PersistenceError>
    readonly startRun: (pipelineId: string, input: string) => Effect.Effect<PipelineRunDetail, Failure>
    readonly listRuns: (options?: {
      readonly limit?: number | undefined
    }) => Effect.Effect<ReadonlyArray<PipelineRunDetail>, PersistenceError>
    readonly attentionRuns: Effect.Effect<ReadonlyArray<PipelineRunDetail>, PersistenceError>
    readonly getRun: (runId: string) => Effect.Effect<PipelineRunDetail, PersistenceError | NotFoundError>
    readonly decide: (
      runId: string,
      stageRunId: string,
      decision: PipelineDecision,
    ) => Effect.Effect<PipelineRunDetail, Failure>
    readonly cancelRun: (runId: string) => Effect.Effect<PipelineRunDetail, Failure>
    readonly resumeRun: (runId: string) => Effect.Effect<PipelineRunDetail, Failure>
  }
>()("hinacode/Pipelines") {}

const PipelineRow = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  name: Schema.String,
  description: Schema.String,
  workspace: RoutineWorkspace,
  provider: ProviderId,
  model: Schema.String,
  effort: Schema.NullOr(Schema.String),
  stages: Schema.fromJsonString(Schema.Array(PipelineStage)),
  createdAt: Timestamp,
  updatedAt: Timestamp,
})
type PipelineRow = typeof PipelineRow.Type

const PipelineRunRow = Schema.Struct({
  id: Schema.String,
  pipelineId: Schema.String,
  projectId: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  baseTree: Schema.NullOr(Schema.String),
  definition: Schema.fromJsonString(PipelineDefinitionSnapshot),
  status: PipelineRunStatus,
  input: Schema.String,
  currentStageIndex: Schema.Int,
  revisionCount: Schema.Int,
  flagged: Schema.BooleanFromBit,
  flagReasons: Schema.fromJsonString(Schema.Array(PipelineFlag)),
  proof: Schema.NullOr(Schema.fromJsonString(ProofBundle)),
  error: Schema.NullOr(Schema.fromJsonString(PipelineRunError)),
  startedAt: Timestamp,
  updatedAt: Timestamp,
  finishedAt: Schema.NullOr(Timestamp),
})
type PipelineRunRow = typeof PipelineRunRow.Type

const PipelineStageRunRow = Schema.Struct({
  id: Schema.String,
  runId: Schema.String,
  stageId: Schema.String,
  stageIndex: Schema.Int,
  stageKind: PipelineStageKindSchema,
  stageName: Schema.String,
  attempt: Schema.Int,
  status: PipelineStageStatus,
  summary: Schema.NullOr(Schema.fromJsonString(PipelineStageSummary)),
  output: Schema.NullOr(Schema.String),
  exitCode: Schema.NullOr(Schema.Int),
  durationMs: Schema.NullOr(Schema.Int),
  decisionNote: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Timestamp),
  finishedAt: Schema.NullOr(Timestamp),
})

const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error)
  if (error.message === "" && error.cause !== undefined) return describeError(error.cause)
  return error.message
}

const runErrorOfCause = (cause: Cause.Cause<unknown>): PipelineRunError => {
  const squashed = Cause.squash(cause)
  if (squashed instanceof PipelineError && squashed.runError !== undefined) return squashed.runError
  if (typeof squashed === "object" && squashed !== null && "_tag" in squashed && typeof squashed._tag === "string") {
    return { code: "tagged_error", tag: squashed._tag, detail: describeError(squashed) }
  }
  return { code: "custom", message: describeError(squashed) }
}

const validateInput = (input: Pick<PipelineInput, "name" | "stages">) => {
  if (input.name.trim() === "") {
    return Effect.fail(
      new PipelineError({
        reason: "Pipeline name is required",
        actionError: { code: "pipeline_name_required" },
      }),
    )
  }
  const stageIssue = findPipelineStageError(input.stages)
  if (stageIssue !== null) {
    return Effect.fail(
      new PipelineError({
        reason: validatePipelineStages(input.stages) ?? "Invalid pipeline stages",
        actionError: { code: "invalid_stage", issue: stageIssue },
      }),
    )
  }
  return Effect.void
}

const toRunSummary = (row: PipelineRunRow): PipelineRunSummary => ({
  id: row.id,
  pipelineId: row.pipelineId,
  projectId: row.projectId,
  threadId: row.threadId,
  status: row.status,
  input: row.input,
  currentStageIndex: row.currentStageIndex,
  revisionCount: row.revisionCount,
  flagged: row.flagged,
  flagReasons: row.flagReasons,
  error: row.error,
  startedAt: row.startedAt,
  updatedAt: row.updatedAt,
  finishedAt: row.finishedAt,
})

const latestStagePerIndex = (stageRuns: ReadonlyArray<PipelineStageRun>) => {
  const latest = new Map<number, PipelineStageRun>()
  for (const stageRun of stageRuns) {
    const existing = latest.get(stageRun.stageIndex)
    if (existing === undefined || stageRun.attempt >= existing.attempt) {
      latest.set(stageRun.stageIndex, stageRun)
    }
  }
  return latest
}

const snapshotOf = (pipeline: PipelineRow): PipelineDefinitionSnapshot => ({
  name: pipeline.name,
  workspace: pipeline.workspace,
  provider: pipeline.provider,
  model: pipeline.model,
  effort: pipeline.effort,
  stages: pipeline.stages,
})

const preservedFlagsBefore = (
  stageRuns: ReadonlyArray<PipelineStageRun>,
  targetIndex: number,
): ReadonlyArray<PipelineFlag> => {
  const latest = latestStagePerIndex(stageRuns)
  const preserved: Array<PipelineFlag> = []
  for (const [index, entry] of latest) {
    if (index >= targetIndex) continue
    if (entry.status !== "flagged" && entry.status !== "failed") continue
    if (entry.stageKind === "gate") {
      if (entry.summary?.code === "gate_timed_out") {
        preserved.push({
          code: "gate_timed_out",
          name: entry.stageName,
          timeoutSeconds: entry.summary.timeoutSeconds,
        })
      } else {
        preserved.push({
          code: "gate_exited",
          name: entry.stageName,
          exitCode: entry.exitCode ?? -1,
        })
      }
      continue
    }
    if (entry.summary?.code === "proof_flagged" || entry.summary?.code === "proof_failed") {
      preserved.push(...entry.summary.flags)
    }
  }
  return mergeUniqueFlags([], preserved)
}

const mergeUniqueFlags = (existing: ReadonlyArray<PipelineFlag>, additions: ReadonlyArray<PipelineFlag>) => {
  const seen = new Set<string>()
  const merged: Array<PipelineFlag> = []
  for (const flag of [...existing, ...additions]) {
    const key = pipelineFlagKey(flag)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(flag)
  }
  return merged
}

const objectDirFor = (root: string | undefined, runId: string) => (root === undefined ? undefined : join(root, runId))

const make = (objectStoreRoot?: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const projects = yield* Projects
    const worktrees = yield* Worktrees
    const threads = yield* Threads
    const messages = yield* Messages
    const artifacts = yield* Artifacts
    const settings = yield* Settings
    const runner = yield* AgentRunner
    const events = yield* Events
    const git = yield* Git
    const fs = yield* FileSystem.FileSystem
    const gateExecutor = yield* GateExecutor
    const activeRuns = yield* FiberMap.make<string>()
    const lifecycleLock = Semaphore.makeUnsafe(1)
    const snapshotContext = Context.make(Git, git).pipe(Context.add(FileSystem.FileSystem, fs))
    const cleanupObjectDir = (runId: string) => {
      const dir = objectDirFor(objectStoreRoot, runId)
      return dir === undefined ? Effect.void : fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore)
    }

    const encodePipeline = Schema.encodeEffect(PipelineRow)
    const encodeDefinition = Schema.encodeSync(Schema.fromJsonString(PipelineDefinitionSnapshot))
    const encodeProof = Schema.encodeSync(Schema.fromJsonString(ProofBundle))
    const encodeFlags = Schema.encodeSync(Schema.fromJsonString(Schema.Array(PipelineFlag)))

    const findPipelines = SqlSchema.findAll({
      Request: Schema.Void,
      Result: PipelineRow,
      execute: () =>
        sql`SELECT * FROM pipeline WHERE ${sql.in("provider", [...ProviderId.literals])} ORDER BY created_at`,
    })

    const findPipeline = SqlSchema.findOneOption({
      Request: Schema.String,
      Result: PipelineRow,
      execute: (id) => sql`SELECT * FROM pipeline WHERE id = ${id}`,
    })

    const findLatestRuns = SqlSchema.findAll({
      Request: Schema.Void,
      Result: PipelineRunRow,
      execute: () => sql`
      SELECT r.* FROM pipeline_run r
      WHERE r.started_at = (SELECT MAX(started_at) FROM pipeline_run WHERE pipeline_id = r.pipeline_id)
    `,
    })

    const findRunRow = SqlSchema.findOneOption({
      Request: Schema.String,
      Result: PipelineRunRow,
      execute: (id) => sql`SELECT * FROM pipeline_run WHERE id = ${id}`,
    })

    const findRunsByPipeline = SqlSchema.findAll({
      Request: Schema.Struct({ pipelineId: Schema.String, limit: Schema.Int }),
      Result: PipelineRunRow,
      execute: ({ pipelineId, limit }) => sql`
      SELECT * FROM pipeline_run
      WHERE pipeline_id = ${pipelineId}
      ORDER BY started_at DESC
      LIMIT ${limit}
    `,
    })

    const findThreadIdsForRuns = (runIds: ReadonlyArray<string>) =>
      runIds.length === 0
        ? Effect.succeed([] as ReadonlyArray<{ readonly threadId: string }>)
        : SqlSchema.findAll({
            Request: Schema.Array(Schema.String),
            Result: Schema.Struct({ threadId: Schema.String }),
            execute: (ids) => sql`
            SELECT DISTINCT thread_id FROM pipeline_run
            WHERE ${sql.in("id", [...ids])} AND thread_id IS NOT NULL
          `,
          })(runIds)

    const findRecentRuns = SqlSchema.findAll({
      Request: Schema.Int,
      Result: PipelineRunRow,
      execute: (limit) => sql`
      SELECT * FROM pipeline_run
      ORDER BY updated_at DESC
      LIMIT ${limit}
    `,
    })

    const findAttentionRuns = SqlSchema.findAll({
      Request: Schema.Void,
      Result: PipelineRunRow,
      execute: () => sql`
      SELECT * FROM pipeline_run
      WHERE status = 'awaiting_decision'
      ORDER BY updated_at DESC
    `,
    })

    const findActiveRunIds = SqlSchema.findAll({
      Request: Schema.Void,
      Result: Schema.Struct({ id: Schema.String }),
      execute: () => sql`
      SELECT id FROM pipeline_run
      WHERE status IN ('queued', 'running', 'waiting_limit')
      ORDER BY updated_at ASC
    `,
    })

    const findStageRuns = SqlSchema.findAll({
      Request: Schema.String,
      Result: PipelineStageRunRow,
      execute: (runId) => sql`
      SELECT * FROM pipeline_stage_run
      WHERE run_id = ${runId}
      ORDER BY stage_index ASC, attempt ASC
    `,
    })

    const findStageRunsBatch = (runIds: ReadonlyArray<string>) =>
      runIds.length === 0
        ? Effect.succeed([] as ReadonlyArray<PipelineStageRun>)
        : SqlSchema.findAll({
            Request: Schema.Array(Schema.String),
            Result: PipelineStageRunRow,
            execute: (ids) => sql`
            SELECT * FROM pipeline_stage_run
            WHERE ${sql.in("run_id", [...ids])}
            ORDER BY stage_index ASC, attempt ASC
          `,
          })(runIds)

    const getPipelineRow = (id: string) =>
      findPipeline(id).pipe(
        Effect.mapError(persistence("pipelines.get")),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(new NotFoundError({ entity: "pipeline", id })),
            onSome: Effect.succeed,
          }),
        ),
      )

    const getRunRow = (id: string) =>
      findRunRow(id).pipe(
        Effect.mapError(persistence("pipelines.getRun")),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(new NotFoundError({ entity: "pipelineRun", id })),
            onSome: Effect.succeed,
          }),
        ),
      )

    const toPipeline = (row: PipelineRow, latest: ReadonlyArray<PipelineRunRow>): Pipeline => {
      const match = latest.find((run) => run.pipelineId === row.id)
      return { ...row, lastRun: match === undefined ? null : toRunSummary(match) }
    }

    const assembleRunDetail = (row: PipelineRunRow, stages: ReadonlyArray<PipelineStageRun>): PipelineRunDetail => ({
      ...toRunSummary(row),
      pipelineName: row.definition.name,
      stageCount: row.definition.stages.length,
      proof: row.proof,
      stages,
    })

    const buildRunDetail = (row: PipelineRunRow): Effect.Effect<PipelineRunDetail, PersistenceError> =>
      findStageRuns(row.id).pipe(
        Effect.mapError(persistence("pipelines.stageRuns")),
        Effect.map((stages) => assembleRunDetail(row, stages)),
      )

    const buildRunDetails = (
      rows: ReadonlyArray<PipelineRunRow>,
    ): Effect.Effect<ReadonlyArray<PipelineRunDetail>, PersistenceError> =>
      Effect.gen(function* () {
        if (rows.length === 0) return []
        const stageRows = yield* findStageRunsBatch(rows.map((row) => row.id)).pipe(
          Effect.mapError(persistence("pipelines.stageRuns")),
        )
        const byRun = Map.groupBy(stageRows, (stage) => stage.runId)
        return rows.map((row) => assembleRunDetail(row, byRun.get(row.id) ?? []))
      })

    const publishRun = (runId: string) =>
      Effect.gen(function* () {
        const row = yield* getRunRow(runId)
        const detail = yield* buildRunDetail(row)
        yield* events.publish({ type: "pipeline.run", run: detail })
        return detail
      })

    const list = Effect.gen(function* () {
      const rows = yield* findPipelines(undefined)
      const latest = yield* findLatestRuns(undefined)
      return rows.map((row) => toPipeline(row, latest))
    }).pipe(Effect.mapError(persistence("pipelines.list")))

    const get = (id: string) =>
      Effect.gen(function* () {
        const row = yield* getPipelineRow(id)
        const latest = yield* findRunsByPipeline({ pipelineId: id, limit: 1 }).pipe(
          Effect.mapError(persistence("pipelines.get")),
        )
        return toPipeline(row, latest)
      })

    const listRuns = (options?: { readonly limit?: number | undefined }) =>
      findRecentRuns(options?.limit ?? DEFAULT_RUN_LIMIT).pipe(
        Effect.mapError(persistence("pipelines.runs")),
        Effect.flatMap(buildRunDetails),
      )

    const attentionRuns = findAttentionRuns(undefined).pipe(
      Effect.mapError(persistence("pipelines.attention")),
      Effect.flatMap(buildRunDetails),
    )

    const getRun = (runId: string) =>
      Effect.gen(function* () {
        const row = yield* getRunRow(runId)
        return yield* buildRunDetail(row)
      })

    const modelFor = (provider: PipelineRow["provider"], model: string) =>
      model.trim() === ""
        ? newThreadOptions(provider).pipe(
            Effect.map((options) => options.model),
            Effect.provideService(Settings, settings),
            Effect.provideService(AgentRunner, runner),
          )
        : Effect.succeed(model.trim())

    const workspaceChoiceFor = (projectId: string, workspace: RoutineWorkspace) =>
      Effect.gen(function* () {
        const project = yield* projects.get(projectId)
        if (project.kind !== "folder") return undefined
        const ref = yield* worktrees.currentBranch(projectId)
        return { mode: workspace, target: { _tag: "branch", ref } } satisfies WorkspaceChoice
      })

    const ensureRunThread = (run: PipelineRunRow, override?: Pick<AgentStage, "provider" | "model" | "effort">) =>
      Effect.gen(function* () {
        const provider = override?.provider ?? run.definition.provider
        const rawModel = override?.model ?? run.definition.model
        const model = yield* modelFor(provider, rawModel)
        const effort = override?.effort ?? run.definition.effort
        const now = yield* nowIso
        const resolved = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const currentOption = yield* findRunRow(run.id)
              if (Option.isNone(currentOption) || isRunTerminal(currentOption.value.status)) return null
              const currentRun = currentOption.value
              if (currentRun.threadId !== null) {
                const existing = yield* threads.get(currentRun.threadId)
                if (existing.provider !== provider || existing.model !== model || existing.effort !== effort) {
                  const updated = yield* threads.update({ id: existing.id, provider, model, effort })
                  return { thread: updated, publish: true }
                }
                return { thread: existing, publish: false }
              }
              const created = yield* threads.create({
                projectId: currentRun.projectId,
                title: `${currentRun.definition.name} ${currentRun.id.slice(0, 5)}`,
                provider,
                model,
                effort,
                createdBy: pipelineAuthor(currentRun.pipelineId),
              })
              const attached = yield* sql<{ readonly id: string }>`
              UPDATE pipeline_run
              SET thread_id = ${created.id}, updated_at = ${now}
              WHERE id = ${currentRun.id} AND thread_id IS NULL AND status NOT IN ('completed', 'failed', 'cancelled')
              RETURNING id
            `
              if (attached.length === 0) {
                return yield* new PipelineError({ reason: "Pipeline run is no longer active." })
              }
              return { thread: created, publish: true }
            }),
          )
          .pipe(
            Effect.catchTag("SqlError", (cause) => Effect.fail(persistence("pipelines.ensureThread")(cause))),
            Effect.catchTag("SchemaError", (cause) => Effect.fail(persistence("pipelines.ensureThread")(cause))),
          )
        if (resolved === null) return null
        if (resolved.publish) yield* events.publish({ type: "thread.updated", thread: resolved.thread })
        return resolved.thread
      })

    const captureBaseTree = (run: PipelineRunRow, cwd: string) =>
      Effect.gen(function* () {
        if (run.baseTree !== null) return run
        if (run.currentStageIndex > 0) {
          yield* sql`UPDATE pipeline_run SET base_tree = ${BASE_TREE_UNAVAILABLE} WHERE id = ${run.id} AND base_tree IS NULL`.pipe(
            Effect.mapError(persistence("pipelines.baseTree")),
          )
          return { ...run, baseTree: BASE_TREE_UNAVAILABLE }
        }
        const existingStages = yield* findStageRuns(run.id).pipe(Effect.mapError(persistence("pipelines.stageRuns")))
        if (existingStages.length > 0) {
          yield* sql`UPDATE pipeline_run SET base_tree = ${BASE_TREE_UNAVAILABLE} WHERE id = ${run.id} AND base_tree IS NULL`.pipe(
            Effect.mapError(persistence("pipelines.baseTree")),
          )
          return { ...run, baseTree: BASE_TREE_UNAVAILABLE }
        }
        const snapped = yield* snapshotWorkingTreeNoFilters(cwd, {
          objectDir: objectDirFor(objectStoreRoot, run.id),
        }).pipe(
          Effect.provideContext(snapshotContext),
          Effect.tapError((cause) =>
            Effect.logWarning("pipeline baseline workspace snapshot failed", { runId: run.id, cwd, cause }),
          ),
          Effect.option,
        )
        const baseTree = Option.isSome(snapped) ? snapped.value.tree : BASE_TREE_UNAVAILABLE
        yield* sql`UPDATE pipeline_run SET base_tree = ${baseTree} WHERE id = ${run.id} AND base_tree IS NULL`.pipe(
          Effect.mapError(persistence("pipelines.baseTree")),
        )
        return { ...run, baseTree }
      })

    const ensureWorkspaceReady = (run: PipelineRunRow) =>
      Effect.gen(function* () {
        const project = yield* projects.get(run.projectId)
        if (run.definition.workspace !== "worktree") {
          return yield* captureBaseTree(run, project.rootPath)
        }
        if (project.kind !== "folder") return run
        if (run.threadId === null && (run.currentStageIndex > 0 || run.baseTree !== null)) {
          return yield* new PipelineError({
            reason: "The isolated worktree thread for this pipeline run was deleted.",
            runError: { code: "worktree_thread_deleted" },
          })
        }
        const thread = run.threadId === null ? yield* ensureRunThread(run) : yield* threads.get(run.threadId)
        if (thread === null) return null
        let worktreeId = thread.worktreeId
        if (worktreeId === null) {
          const choice = yield* workspaceChoiceFor(run.projectId, "worktree")
          if (choice !== undefined) {
            const prepared = yield* threads.prepareWorkspace(thread.id, choice)
            yield* events.publish({ type: "thread.updated", thread: prepared.thread })
            worktreeId = prepared.thread.worktreeId
          }
        }
        if (worktreeId === null) {
          return yield* new PipelineError({
            reason: "The isolated worktree for this pipeline run could not be provisioned.",
            runError: { code: "worktree_provision_failed" },
          })
        }
        let worktree = yield* worktrees
          .whenPrepared(worktreeId)
          .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))
        while (worktree !== null && worktree.status === "preparing") {
          yield* Effect.sleep("25 millis")
          worktree = yield* worktrees
            .whenPrepared(worktreeId)
            .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))
        }
        if (worktree === null || worktree.status === "removed") {
          return yield* new PipelineError({
            reason: "The isolated worktree for this pipeline run is no longer available.",
            runError: { code: "worktree_unavailable" },
          })
        }
        if (worktree.status !== "ready") {
          return yield* new PipelineError({
            reason: "Worktree setup script failed before pipeline stages could run.",
            runError: { code: "worktree_setup_failed" },
          })
        }
        return yield* captureBaseTree({ ...run, threadId: thread.id }, worktree.path)
      })

    const cwdForRun = (run: PipelineRunRow) =>
      Effect.gen(function* () {
        if (run.definition.workspace === "worktree") {
          if (run.threadId === null) {
            return yield* new PipelineError({
              reason: "Isolated worktree was not provisioned for this run.",
              runError: { code: "worktree_provision_failed" },
            })
          }
          const thread = yield* threads
            .get(run.threadId)
            .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))
          if (thread === null || thread.worktreeId === null) {
            return yield* new PipelineError({
              reason: "Isolated worktree is missing for this pipeline run.",
              runError: { code: "worktree_provision_failed" },
            })
          }
          const worktree = yield* worktrees
            .get(thread.worktreeId)
            .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))
          if (worktree === null || worktree.status === "removed") {
            return yield* new PipelineError({
              reason: "Isolated worktree was removed before this stage ran.",
              runError: { code: "worktree_unavailable" },
            })
          }
          if (worktree.status !== "ready") {
            return yield* new PipelineError({
              reason: "Isolated worktree is not ready for this stage to run.",
              runError: { code: "worktree_not_ready" },
            })
          }
          return worktree.path
        }
        const project = yield* projects.get(run.projectId)
        return project.rootPath
      })

    const failRun = (runId: string, error: PipelineRunError) =>
      Effect.gen(function* () {
        const now = yield* nowIso
        const encodedError = encodePipelineRunError(error)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const claimed = yield* sql<{ readonly id: string }>`
            UPDATE pipeline_run
            SET status = 'failed', error = ${encodedError}, updated_at = ${now}, finished_at = ${now}
            WHERE id = ${runId} AND status NOT IN ('completed', 'failed', 'cancelled')
            RETURNING id
          `
            if (claimed.length === 0) return
            yield* sql`
            UPDATE pipeline_stage_run
            SET status = 'failed', finished_at = ${now}
            WHERE run_id = ${runId} AND status IN ('running', 'awaiting_decision')
          `
          }),
        )
        yield* cleanupObjectDir(runId)
        yield* publishRun(runId)
      })

    const completeRun = (runId: string) =>
      Effect.gen(function* () {
        const now = yield* nowIso
        yield* sql`
        UPDATE pipeline_run
        SET status = 'completed', updated_at = ${now}, finished_at = ${now}
        WHERE id = ${runId} AND status NOT IN ('completed', 'failed', 'cancelled')
      `
        yield* cleanupObjectDir(runId)
        yield* publishRun(runId)
      })

    const startOrAdoptStageRun = (
      runId: string,
      stage: PipelineStage,
      stageIndex: number,
    ): Effect.Effect<
      {
        readonly row: PipelineStageRun
        readonly adopted: boolean
        readonly runStatus: PipelineRunRow["status"]
      } | null,
      PersistenceError
    > =>
      Effect.gen(function* () {
        const now = yield* nowIso
        const result = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const runOption = yield* findRunRow(runId)
              if (Option.isNone(runOption)) return null
              const currentRun = runOption.value
              if (
                isRunTerminal(currentRun.status) ||
                currentRun.status === "awaiting_decision" ||
                currentRun.currentStageIndex !== stageIndex
              ) {
                return null
              }
              const existing = yield* findStageRuns(runId)
              const forIndex = existing.filter((item) => item.stageIndex === stageIndex)
              const running = forIndex.findLast((item) => item.status === "running")
              if (running !== undefined) return { row: running, adopted: true, runStatus: currentRun.status }
              const attempt = (forIndex.at(-1)?.attempt ?? 0) + 1
              const id = randomUUID()
              const row: PipelineStageRun = {
                id,
                runId,
                stageId: stage.id,
                stageIndex,
                stageKind: stage.kind,
                stageName: stage.name,
                attempt,
                status: "running",
                summary: null,
                output: null,
                exitCode: null,
                durationMs: null,
                decisionNote: null,
                startedAt: now,
                finishedAt: null,
              }
              yield* sql`INSERT INTO pipeline_stage_run ${sql.insert(row)}`
              return { row, adopted: false, runStatus: currentRun.status }
            }),
          )
          .pipe(
            Effect.catchTag("SqlError", (cause) => Effect.fail(persistence("pipelines.stageStart")(cause))),
            Effect.catchTag("SchemaError", (cause) => Effect.fail(persistence("pipelines.stageStart")(cause))),
          )
        if (result !== null && !result.adopted) {
          yield* publishRun(runId).pipe(Effect.catchTag("NotFoundError", () => Effect.void))
        }
        return result
      })

    interface StageCommit {
      readonly runId: string
      readonly stageRunId: string
      readonly stageStatus: PipelineStageStatus
      readonly summary?: PipelineStageSummary | null | undefined
      readonly output?: string | null | undefined
      readonly exitCode?: number | null | undefined
      readonly durationMs?: number | null | undefined
      readonly decisionNote?: string | null | undefined
      readonly outcome:
        | { readonly kind: "advance"; readonly nextIndex: number; readonly stageCount: number }
        | { readonly kind: "pause" }
        | { readonly kind: "fail"; readonly error: PipelineRunError }
      readonly addFlags?: ReadonlyArray<PipelineFlag> | undefined
      readonly proof?: ProofBundle | undefined
    }

    const commitStageTransition = (commit: StageCommit) =>
      Effect.gen(function* () {
        const now = yield* nowIso
        const committed = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const current = yield* getRunRow(commit.runId)
              if (isRunTerminal(current.status)) return false
              yield* sql`
            UPDATE pipeline_stage_run
            SET status = ${commit.stageStatus},
                summary = ${commit.summary == null ? null : encodePipelineStageSummary(commit.summary)},
                output = ${commit.output ?? null},
                exit_code = ${commit.exitCode ?? null},
                duration_ms = ${commit.durationMs ?? null},
                decision_note = ${commit.decisionNote ?? null},
                finished_at = ${now}
            WHERE id = ${commit.stageRunId}
          `
              const nextFlags =
                commit.addFlags !== undefined && commit.addFlags.length > 0
                  ? mergeUniqueFlags(current.flagReasons, commit.addFlags)
                  : current.flagReasons
              const nextFlagged = current.flagged || nextFlags.length > 0 ? 1 : 0
              const nextProof =
                commit.proof === undefined
                  ? current.proof === null
                    ? null
                    : encodeProof(current.proof)
                  : encodeProof(commit.proof)

              switch (commit.outcome.kind) {
                case "advance": {
                  const completed = commit.outcome.nextIndex >= commit.outcome.stageCount
                  yield* sql`
                UPDATE pipeline_run
                SET current_stage_index = ${commit.outcome.nextIndex},
                    status = ${completed ? "completed" : "running"},
                    flagged = ${nextFlagged},
                    flag_reasons = ${encodeFlags(nextFlags)},
                    proof = ${nextProof},
                    updated_at = ${now},
                    finished_at = ${completed ? now : null}
                WHERE id = ${commit.runId} AND status NOT IN ('completed', 'failed', 'cancelled')
              `
                  return true
                }
                case "pause": {
                  yield* sql`
                UPDATE pipeline_run
                SET status = 'awaiting_decision',
                    flagged = ${nextFlagged},
                    flag_reasons = ${encodeFlags(nextFlags)},
                    proof = ${nextProof},
                    updated_at = ${now}
                WHERE id = ${commit.runId} AND status NOT IN ('completed', 'failed', 'cancelled')
              `
                  return true
                }
                case "fail": {
                  yield* sql`
                UPDATE pipeline_run
                SET status = 'failed',
                    flagged = ${nextFlagged},
                    flag_reasons = ${encodeFlags(nextFlags)},
                    proof = ${nextProof},
                    error = ${encodePipelineRunError(commit.outcome.error)},
                    updated_at = ${now},
                    finished_at = ${now}
                WHERE id = ${commit.runId} AND status NOT IN ('completed', 'failed', 'cancelled')
              `
                  return true
                }
              }
            }),
          )
          .pipe(
            Effect.catchTag("SqlError", (cause) => Effect.fail(persistence("pipelines.commitStageTransition")(cause))),
          )
        if (committed) {
          const becameTerminal =
            commit.outcome.kind === "fail" ||
            (commit.outcome.kind === "advance" && commit.outcome.nextIndex >= commit.outcome.stageCount)
          if (becameTerminal) yield* cleanupObjectDir(commit.runId)
          yield* publishRun(commit.runId)
        }
        return committed
      })

    const revisionContextFor = (runId: string, stageIndex: number, stages: ReadonlyArray<PipelineStage>) =>
      Effect.gen(function* () {
        const history = yield* findStageRuns(runId).pipe(Effect.mapError(persistence("pipelines.stageRuns")))
        let lastRevision: PipelineStageRun | undefined
        for (const item of history) {
          if (item.status !== "revision_requested") continue
          if (revisionTargetIndex(stages, item.stageIndex) !== stageIndex) continue
          const itemTime = item.finishedAt ?? item.startedAt ?? ""
          const bestTime = lastRevision === undefined ? "" : (lastRevision.finishedAt ?? lastRevision.startedAt ?? "")
          if (
            lastRevision === undefined ||
            itemTime > bestTime ||
            (itemTime === bestTime && item.attempt >= lastRevision.attempt)
          ) {
            lastRevision = item
          }
        }
        if (lastRevision === undefined) {
          return { revisionNote: undefined, failedGateSummary: undefined }
        }
        const latest = [...latestStagePerIndex(history).values()].toSorted((a, b) => a.stageIndex - b.stageIndex)
        const failedGate = latest.findLast(
          (item) =>
            item.stageKind === "gate" &&
            item.stageIndex <= lastRevision.stageIndex &&
            (item.status === "failed" || item.status === "flagged" || item.status === "revision_requested"),
        )
        const failedGateSummary =
          failedGate === undefined
            ? undefined
            : `${failedGate.stageName} (exit ${failedGate.exitCode ?? "unknown"}):\n${failedGate.output ?? (failedGate.summary === null ? "" : formatGateSummaryEnglish(failedGate.summary))}`
        return {
          revisionNote: lastRevision.decisionNote ?? undefined,
          failedGateSummary,
        }
      })

    const waitForLimitReset = (
      runId: string,
      threadId: string,
      resetsAt: string | null,
      alreadyAutoResumed: boolean,
      allowImmediateRecovery: boolean,
    ) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const nowStr = new Date(now).toISOString()
        const claimedLimit = yield* sql<{ readonly id: string }>`
        UPDATE pipeline_run SET updated_at = ${nowStr}
        WHERE id = ${runId} AND status = 'waiting_limit'
        RETURNING id
      `
        if (claimedLimit.length === 0) return false
        yield* runner.resumeAtReset(threadId, false).pipe(Effect.ignore)
        yield* publishRun(runId)
        if (alreadyAutoResumed || resetsAt === null) return false
        const target = Date.parse(resetsAt)
        if (!Number.isFinite(target)) return false
        if (resetHasPassed(resetsAt, now)) {
          if (!allowImmediateRecovery) return false
        } else {
          const waitMs = Math.max(0, target + resumeGraceMs - now)
          if (waitMs > 0) yield* Effect.sleep(Duration.millis(waitMs))
        }
        const resumedAt = yield* nowIso
        const claimed = yield* sql<{ readonly id: string }>`
        UPDATE pipeline_run SET status = 'running', updated_at = ${resumedAt}
        WHERE id = ${runId} AND status = 'waiting_limit'
        RETURNING id
      `
        if (claimed.length === 0) return false
        yield* publishRun(runId)
        return true
      })

    const executeAgentStage = (run: PipelineRunRow, stage: AgentStage, stageIndex: number, operatorResumed = false) =>
      Effect.gen(function* () {
        const startedMs = yield* Clock.currentTimeMillis
        const startedStage = yield* startOrAdoptStageRun(run.id, stage, stageIndex)
        if (startedStage === null) return "stop" as const
        const { row: stageRun, adopted, runStatus } = startedStage
        const thread = yield* ensureRunThread(run, stage)
        if (thread === null) return "stop" as const
        const current = yield* threads.get(thread.id)
        let autoResumedLimit = false

        const stagePromptSent = messages
          .list(thread.id)
          .pipe(
            Effect.map((threadMessages) =>
              threadMessages.some(
                (message) => message.role === "user" && pipelineStageRunIdOf(message.id) === stageRun.id,
              ),
            ),
          )

        const stageTurnFinished = findStageRuns(run.id).pipe(
          Effect.mapError(persistence("pipelines.stageRuns")),
          Effect.map((rows) => {
            const summary = rows.find((row) => row.id === stageRun.id)?.summary
            return summary?.code === "agent_completed" && summary.threadId === thread.id
          }),
        )

        let lastObservedLimitSeq: number | null = null
        let continuationSkipped = false
        let allowImmediateLimitRecovery = false

        const sendToThread = (
          prompt: string,
          options: {
            readonly workspace?: WorkspaceChoice
            readonly workspaceIfUnstarted?: boolean
            readonly messageId: string
          },
        ) =>
          Effect.gen(function* () {
            while (true) {
              const latestRun = yield* getRunRow(run.id)
              if (isRunTerminal(latestRun.status) || latestRun.status !== "running") return false
              yield* runner.turnEnded(thread.id)
              const sent = yield* runner.send(thread.id, prompt, [], options).pipe(
                Effect.as(true),
                Effect.catchTag("AgentError", (error) =>
                  error.threadBusy ? Effect.sleep("50 millis").pipe(Effect.as(false)) : Effect.fail(error),
                ),
              )
              if (sent) return true
            }
          })

        const resumeLimitedTurn = (limitSeq: number | null) =>
          Effect.gen(function* () {
            const messageId = pipelineStageMessageId(stageRun.id, randomUUID())
            while (true) {
              const latestRun = yield* getRunRow(run.id)
              if (isRunTerminal(latestRun.status) || latestRun.status !== "running") return "stop" as const
              yield* runner.turnEnded(thread.id)
              const outcome = yield* runner
                .resumeLimited(thread.id, "Continue from where you hit the usage limit.", { messageId, limitSeq })
                .pipe(
                  Effect.map((admitted) => (admitted ? ("sent" as const) : ("skipped" as const))),
                  Effect.catchTag("AgentError", (error) =>
                    error.threadBusy ? Effect.sleep("50 millis").pipe(Effect.as("retry" as const)) : Effect.fail(error),
                  ),
                )
              if (outcome !== "retry") return outcome
            }
          })

        const sendStagePrompt = Effect.gen(function* () {
          const workspace = yield* workspaceChoiceFor(run.projectId, run.definition.workspace)
          const revision = yield* revisionContextFor(run.id, stageIndex, run.definition.stages)
          const prompt = compileAgentStagePrompt({
            pipelineName: run.definition.name,
            stage,
            stageNumber: stageIndex + 1,
            totalStages: run.definition.stages.length,
            runInput: run.input,
            revisionNote: revision.revisionNote,
            failedGateSummary: revision.failedGateSummary,
          })
          return yield* sendToThread(prompt, {
            ...(workspace === undefined ? {} : { workspace, workspaceIfUnstarted: true }),
            messageId: pipelineStageMessageId(stageRun.id, randomUUID()),
          })
        })

        const continueFromLimit = (expectedLimitSeq: number | null) =>
          Effect.gen(function* () {
            yield* runner.turnEnded(thread.id)
            const latestRun = yield* getRunRow(run.id)
            if (isRunTerminal(latestRun.status) || latestRun.status !== "running") return "stop" as const
            if (!(yield* stagePromptSent)) {
              if (!(yield* sendStagePrompt)) return "stop" as const
              yield* runner.turnEnded(thread.id)
              return "sent" as const
            }
            lastObservedLimitSeq = expectedLimitSeq
            const outcome = yield* resumeLimitedTurn(expectedLimitSeq)
            if (outcome === "stop") return "stop" as const
            continuationSkipped = outcome === "skipped"
            if (outcome === "sent") yield* runner.turnEnded(thread.id)
            return outcome
          })

        const claimWaitingLimit = Effect.gen(function* () {
          const nowStr = yield* nowIso
          const claimed = yield* sql<{ readonly id: string }>`
          UPDATE pipeline_run SET status = 'running', updated_at = ${nowStr}
          WHERE id = ${run.id} AND status = 'waiting_limit'
          RETURNING id
        `
          if (claimed.length === 0) return false
          yield* publishRun(run.id)
          return true
        })

        if (adopted) {
          if (yield* stageTurnFinished) {
            if (runStatus === "waiting_limit" && !(yield* claimWaitingLimit)) return "stop" as const
          } else if (!(yield* stagePromptSent)) {
            if (runStatus === "waiting_limit" && !(yield* claimWaitingLimit)) return "stop" as const
            if (!(yield* sendStagePrompt)) return "stop" as const
            yield* runner.turnEnded(thread.id)
          } else if (current.status === "running" || current.status === "awaiting_approval") {
            if (runStatus === "waiting_limit" && !(yield* claimWaitingLimit)) return "stop" as const
            continuationSkipped = true
            yield* runner.turnEnded(thread.id)
          } else if (current.status === "interrupted") {
            if (runStatus === "waiting_limit" && !(yield* claimWaitingLimit)) return "stop" as const
            yield* runner.continueInterrupted(thread.id, {
              messageId: pipelineStageMessageId(stageRun.id, randomUUID()),
            })
            yield* runner.turnEnded(thread.id)
          } else if (current.status === "limited") {
            const limitSeq = current.lastStop?.seq ?? null
            if (runStatus === "running") {
              const continued = yield* continueFromLimit(limitSeq)
              if (continued === "stop") return "stop" as const
            } else {
              const canContinue = yield* waitForLimitReset(
                run.id,
                thread.id,
                current.usageLimit?.reset?.at ?? null,
                autoResumedLimit,
                runStatus === "waiting_limit",
              )
              if (!canContinue) return "stop" as const
              const continued = yield* continueFromLimit(limitSeq)
              if (continued === "stop") return "stop" as const
              if (continued === "sent") autoResumedLimit = true
            }
          } else {
            if (runStatus === "waiting_limit" && !(yield* claimWaitingLimit)) return "stop" as const
            if (operatorResumed && current.lastStop?.reason !== "finished") {
              if (!(yield* sendStagePrompt)) return "stop" as const
              yield* runner.turnEnded(thread.id)
            } else {
              continuationSkipped = true
            }
          }
        } else {
          if (!(yield* sendStagePrompt)) return "stop" as const
          yield* runner.turnEnded(thread.id)
        }

        while (true) {
          const latestRun = yield* getRunRow(run.id)
          if (isRunTerminal(latestRun.status)) return "stop" as const
          const after = yield* threads.get(thread.id)
          if (after.status === "running" || after.status === "awaiting_approval" || (yield* runner.isBusy(thread.id))) {
            yield* runner.turnEnded(thread.id)
            if (yield* runner.isBusy(thread.id)) yield* Effect.sleep("50 millis")
            continue
          }
          if (yield* stageTurnFinished) {
            if (latestRun.status === "waiting_limit" && !(yield* claimWaitingLimit)) return "stop" as const
            const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedMs)
            yield* commitStageTransition({
              runId: run.id,
              stageRunId: stageRun.id,
              stageStatus: "passed",
              summary: { code: "agent_completed", threadId: thread.id },
              durationMs,
              outcome: { kind: "advance", nextIndex: stageIndex + 1, stageCount: run.definition.stages.length },
            })
            return "continue" as const
          }
          if (after.status === "limited") {
            if (latestRun.status === "waiting_limit") {
              const limitSeq = after.lastStop?.seq ?? null
              const immediateRecovery = allowImmediateLimitRecovery
              allowImmediateLimitRecovery = false
              const canContinue = yield* waitForLimitReset(
                run.id,
                thread.id,
                after.usageLimit?.reset?.at ?? null,
                autoResumedLimit,
                immediateRecovery,
              )
              if (!canContinue) return "stop" as const
              const continued = yield* continueFromLimit(limitSeq)
              if (continued === "stop") return "stop" as const
              if (continued === "sent") autoResumedLimit = true
              continue
            }
            if (continuationSkipped && (after.lastStop?.seq ?? null) !== lastObservedLimitSeq) {
              const nowStr = yield* nowIso
              const parked = yield* sql<{ readonly id: string }>`
              UPDATE pipeline_run SET status = 'waiting_limit', updated_at = ${nowStr}
              WHERE id = ${run.id} AND status = 'running'
              RETURNING id
            `
              if (parked.length === 0) return "stop" as const
              continuationSkipped = false
              allowImmediateLimitRecovery = true
              continue
            }
            const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedMs)
            const limitSummary: PipelineStageSummary = { code: "agent_usage_limit_outside_stage" }
            yield* commitStageTransition({
              runId: run.id,
              stageRunId: stageRun.id,
              stageStatus: "failed",
              summary: limitSummary,
              durationMs,
              outcome: { kind: "fail", error: { code: "stage_failed", summary: limitSummary } },
            })
            return "stop" as const
          }
          const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedMs)
          const stopReason = after.lastStop?.reason ?? null
          const resumedTurnSucceeded =
            continuationSkipped &&
            after.status === "idle" &&
            stopReason === "finished" &&
            after.lastStop != null &&
            (lastObservedLimitSeq === null || after.lastStop.seq > lastObservedLimitSeq)
          if (resumedTurnSucceeded) {
            if (latestRun.status === "waiting_limit" && !(yield* claimWaitingLimit)) return "stop" as const
            yield* commitStageTransition({
              runId: run.id,
              stageRunId: stageRun.id,
              stageStatus: "passed",
              summary: { code: "agent_completed", threadId: thread.id },
              durationMs,
              outcome: { kind: "advance", nextIndex: stageIndex + 1, stageCount: run.definition.stages.length },
            })
            return "continue" as const
          }
          if (
            after.status === "idle" &&
            stopReason === null &&
            (continuationSkipped || latestRun.status === "waiting_limit")
          ) {
            if (latestRun.status === "waiting_limit" && !(yield* claimWaitingLimit)) return "stop" as const
            continuationSkipped = false
            if (!(yield* sendStagePrompt)) return "stop" as const
            yield* runner.turnEnded(thread.id)
            continue
          }
          const failureSummary: PipelineStageSummary =
            after.status === "interrupted"
              ? { code: "agent_interrupted" }
              : stopReason === "stopped"
                ? { code: "agent_stopped" }
                : stopReason === "failed"
                  ? { code: "agent_failed" }
                  : continuationSkipped
                    ? { code: "agent_incomplete_after_limit" }
                    : { code: "agent_failed" }
          if (latestRun.status === "waiting_limit" && !(yield* claimWaitingLimit)) return "stop" as const
          yield* commitStageTransition({
            runId: run.id,
            stageRunId: stageRun.id,
            stageStatus: "failed",
            summary: failureSummary,
            durationMs,
            outcome: { kind: "fail", error: { code: "stage_failed", summary: failureSummary } },
          })
          return "stop" as const
        }
      })

    const executeGateStage = (run: PipelineRunRow, stage: GateStage, stageIndex: number) =>
      Effect.gen(function* () {
        const startedStage = yield* startOrAdoptStageRun(run.id, stage, stageIndex)
        if (startedStage === null) return "stop" as const
        const { row: stageRun } = startedStage
        const cwd = yield* cwdForRun(run)
        const result = yield* gateExecutor.run({
          command: stage.command,
          cwd,
          timeoutSeconds: stage.timeoutSeconds,
        })
        const latestRun = yield* getRunRow(run.id)
        if (isRunTerminal(latestRun.status)) return "stop" as const
        if (result.exitCode === 0) {
          yield* commitStageTransition({
            runId: run.id,
            stageRunId: stageRun.id,
            stageStatus: "passed",
            summary: { code: "gate_passed", durationMs: result.durationMs },
            output: result.output,
            exitCode: 0,
            durationMs: result.durationMs,
            outcome: { kind: "advance", nextIndex: stageIndex + 1, stageCount: run.definition.stages.length },
          })
          return "continue" as const
        }
        const summary: PipelineStageSummary = result.timedOut
          ? { code: "gate_timed_out", timeoutSeconds: stage.timeoutSeconds }
          : { code: "gate_exited", exitCode: result.exitCode }
        const flag: PipelineFlag = result.timedOut
          ? { code: "gate_timed_out", name: stage.name, timeoutSeconds: stage.timeoutSeconds }
          : { code: "gate_exited", name: stage.name, exitCode: result.exitCode }
        if (stage.onFail === "checkpoint") {
          if (hasDownstreamCheckpoint(run.definition.stages, stageIndex)) {
            yield* commitStageTransition({
              runId: run.id,
              stageRunId: stageRun.id,
              stageStatus: "flagged",
              summary,
              output: result.output,
              exitCode: result.exitCode,
              durationMs: result.durationMs,
              addFlags: [flag],
              outcome: { kind: "advance", nextIndex: stageIndex + 1, stageCount: run.definition.stages.length },
            })
            return "continue" as const
          }
          yield* commitStageTransition({
            runId: run.id,
            stageRunId: stageRun.id,
            stageStatus: "awaiting_decision",
            summary,
            output: result.output,
            exitCode: result.exitCode,
            durationMs: result.durationMs,
            addFlags: [flag],
            outcome: { kind: "pause" },
          })
          return "stop" as const
        }
        yield* commitStageTransition({
          runId: run.id,
          stageRunId: stageRun.id,
          stageStatus: "failed",
          summary,
          output: result.output,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          outcome: {
            kind: "fail",
            error: { code: "gate_failed", name: stage.name, summary },
          },
        })
        return "stop" as const
      })

    const collectArtifacts = (threadId: string | null) =>
      threadId === null
        ? Effect.succeed([])
        : artifacts.list.pipe(
            Effect.map((all) =>
              all
                .filter((artifact) => artifact.threadId === threadId)
                .map((artifact) => ({ id: artifact.id, title: artifact.title, kind: artifact.kind ?? "page" })),
            ),
          )

    const executeProofStage = (run: PipelineRunRow, stage: ProofStage, stageIndex: number) =>
      Effect.gen(function* () {
        const startedMs = yield* Clock.currentTimeMillis
        const startedStage = yield* startOrAdoptStageRun(run.id, stage, stageIndex)
        if (startedStage === null) return "stop" as const
        const { row: stageRun } = startedStage
        const refreshed = yield* getRunRow(run.id)
        const cwd = yield* cwdForRun(refreshed)
        const objectDir = objectDirFor(objectStoreRoot, run.id)
        const takeSnapshot = snapshotWorkingTreeNoFilters(cwd, { objectDir }).pipe(
          Effect.provideContext(snapshotContext),
          Effect.tapError((cause) =>
            Effect.logWarning("pipeline proof workspace snapshot failed", { runId: run.id, cwd, cause }),
          ),
          Effect.option,
        )
        const stageHistory = yield* findStageRuns(run.id).pipe(Effect.mapError(persistence("pipelines.stageRuns")))
        const latestByIndex = latestStagePerIndex(stageHistory)

        let lastAgentIndex = -1
        for (let idx = stageIndex - 1; idx >= 0; idx -= 1) {
          if (run.definition.stages[idx]?.kind === "agent") {
            lastAgentIndex = idx
            break
          }
        }
        const lastAgentFinishedAt =
          lastAgentIndex === -1 ? null : (latestByIndex.get(lastAgentIndex)?.finishedAt ?? null)

        const gates: Array<ProofGateEntry> = []
        for (const [index, entry] of latestByIndex) {
          if (entry.stageKind !== "gate" || index >= stageIndex) continue
          if (index < lastAgentIndex) continue
          if (lastAgentFinishedAt !== null && entry.startedAt !== null && entry.startedAt < lastAgentFinishedAt)
            continue
          const definition = run.definition.stages[index]
          const command = definition?.kind === "gate" ? definition.command : ""
          gates.push({
            stageId: entry.stageId,
            stageName: entry.stageName,
            command,
            passed: entry.status === "passed",
            exitCode: entry.exitCode ?? -1,
            durationMs: entry.durationMs ?? 0,
            outputTail: truncateOutput(entry.output ?? "", MAX_OUTPUT_BYTES),
          })
        }

        const validBaseTree =
          refreshed.baseTree !== null && refreshed.baseTree !== BASE_TREE_UNAVAILABLE ? refreshed.baseTree : null
        const captureCommand =
          stage.captureCommand !== null && stage.captureCommand.trim() !== "" ? stage.captureCommand : null
        let captureOutput: string | null = null
        const captureFlags: Array<PipelineFlag> = []
        let finalSnapshot: Option.Option<PipelineSnapshotResult> = Option.none()
        if (captureCommand !== null) {
          const safeGitArgs = SAFE_GIT_CAPTURE_ARGS.get(captureCommand.trim())
          if (safeGitArgs !== undefined) {
            finalSnapshot = yield* takeSnapshot
            if (validBaseTree !== null && Option.isSome(finalSnapshot)) {
              const captureEnv = yield* pipelineGitObjectEnv(cwd, objectDir).pipe(
                Effect.provideContext(snapshotContext),
                Effect.orElseSucceed(() => ({}) as Record<string, string>),
              )
              const captured = yield* git
                .run(
                  cwd,
                  [
                    "-c",
                    "core.fsmonitor=false",
                    "-c",
                    "core.hooksPath=/dev/null",
                    "-c",
                    "core.quotePath=false",
                    "diff",
                    "--no-renames",
                    "--no-color",
                    "--no-ext-diff",
                    "--no-textconv",
                    ...safeGitArgs,
                    validBaseTree,
                    finalSnapshot.value.tree,
                  ],
                  { env: captureEnv, timeout: "120 seconds" },
                )
                .pipe(
                  Effect.map((output) => ({ exitCode: 0, output: truncateOutput(output, MAX_OUTPUT_BYTES) })),
                  Effect.catchTag("CommandError", (err) =>
                    Effect.succeed({
                      exitCode: err.exitCode,
                      output: truncateOutput(err.stderr || err.message, MAX_OUTPUT_BYTES),
                    }),
                  ),
                )
              captureOutput = captured.output
              if (captured.exitCode !== 0) {
                captureFlags.push({ code: "capture_exited", exitCode: captured.exitCode })
              }
            } else {
              captureFlags.push({ code: "capture_snapshot_failed" })
            }
          } else {
            const beforeSnapshot = yield* takeSnapshot
            const captured = yield* gateExecutor.run({ command: captureCommand, cwd, timeoutSeconds: 120 })
            const afterSnapshot = yield* takeSnapshot
            finalSnapshot = afterSnapshot
            captureOutput = captured.output
            if (captured.exitCode !== 0) {
              captureFlags.push({ code: "capture_exited", exitCode: captured.exitCode })
            }
            if (Option.isNone(beforeSnapshot) || Option.isNone(afterSnapshot)) {
              captureFlags.push({ code: "capture_verify_failed" })
            } else if (beforeSnapshot.value.tree !== afterSnapshot.value.tree) {
              captureFlags.push({ code: "capture_modified_workspace" })
            } else if (stage.requirePassingGates || gates.length > 0) {
              captureFlags.push({ code: "capture_outside_gates" })
            }
          }
        } else {
          finalSnapshot = yield* takeSnapshot
        }

        if (Option.isSome(finalSnapshot)) {
          for (const subPath of finalSnapshot.value.dirtySubmodules) {
            captureFlags.push({ code: "dirty_submodule", path: subPath })
          }
        }

        let afterChanges: {
          readonly files: ReadonlyArray<{
            readonly path: string
            readonly status: "added" | "modified" | "deleted" | "untracked" | "conflict"
          }>
          readonly patch: string
        } = { files: [], patch: "" }
        let diffVerified = false
        if (validBaseTree !== null && Option.isSome(finalSnapshot)) {
          const treeDiff = yield* diffTreesNoFilters(cwd, validBaseTree, finalSnapshot.value.tree, {
            objectDir,
          }).pipe(
            Effect.provideContext(snapshotContext),
            Effect.tapError((cause) => Effect.logWarning("pipeline proof diff failed", { runId: run.id, cwd, cause })),
            Effect.option,
          )
          if (Option.isSome(treeDiff)) {
            afterChanges = treeDiff.value
            diffVerified = true
          }
        }
        if (
          !diffVerified &&
          (stage.requireDiff || stage.maxChangedFiles !== null || stage.requirePassingGates || gates.length > 0)
        ) {
          captureFlags.push({ code: "diff_snapshot_failed" })
        }
        const diff = summarizeDiff(afterChanges.files)
        const foundArtifacts = yield* collectArtifacts(refreshed.threadId)

        const proofFlags = [...evaluateProofFlags(stage, { diff, gates, artifacts: foundArtifacts }), ...captureFlags]
        const now = yield* nowIso
        const bundle: ProofBundle = {
          capturedAt: now,
          diff,
          gates,
          artifacts: foundArtifacts,
          captureCommand,
          captureOutput,
          flags: proofFlags,
        }
        const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedMs)
        const passedSummary: PipelineStageSummary = {
          code: "proof_passed",
          fileCount: diff.fileCount,
          gatesPassed: gates.filter((gate) => gate.passed).length,
          gatesTotal: gates.length,
          artifactCount: foundArtifacts.length,
        }

        if (proofFlags.length === 0) {
          yield* commitStageTransition({
            runId: run.id,
            stageRunId: stageRun.id,
            stageStatus: "passed",
            summary: passedSummary,
            output: captureOutput,
            durationMs,
            proof: bundle,
            outcome: { kind: "advance", nextIndex: stageIndex + 1, stageCount: run.definition.stages.length },
          })
          return "continue" as const
        }
        if (hasDownstreamCheckpoint(run.definition.stages, stageIndex)) {
          yield* commitStageTransition({
            runId: run.id,
            stageRunId: stageRun.id,
            stageStatus: "flagged",
            summary: { code: "proof_flagged", flags: proofFlags },
            output: captureOutput,
            durationMs,
            proof: bundle,
            addFlags: proofFlags,
            outcome: { kind: "advance", nextIndex: stageIndex + 1, stageCount: run.definition.stages.length },
          })
          return "continue" as const
        }
        const failedSummary: PipelineStageSummary = { code: "proof_failed", flags: proofFlags }
        yield* commitStageTransition({
          runId: run.id,
          stageRunId: stageRun.id,
          stageStatus: "failed",
          summary: failedSummary,
          output: captureOutput,
          durationMs,
          proof: bundle,
          addFlags: proofFlags,
          outcome: { kind: "fail", error: { code: "stage_failed", summary: failedSummary } },
        })
        return "stop" as const
      })

    const executeCheckpointStage = (run: PipelineRunRow, stage: CheckpointStage, stageIndex: number) =>
      Effect.gen(function* () {
        const startedStage = yield* startOrAdoptStageRun(run.id, stage, stageIndex)
        if (startedStage === null) return "stop" as const
        const { row: stageRun } = startedStage
        const refreshed = yield* getRunRow(run.id)
        const history = yield* findStageRuns(run.id).pipe(Effect.mapError(persistence("pipelines.stageRuns")))
        const latestRunAt = (idx: number) => history.findLast((item) => item.stageIndex === idx)
        const priorStages = refreshed.definition.stages.slice(0, stageIndex)
        let lastAgent = -1
        let lastProof = -1
        let lastGate = -1
        for (let idx = 0; idx < priorStages.length; idx += 1) {
          const kind = priorStages[idx]?.kind
          if (kind === "agent") lastAgent = idx
          else if (kind === "proof") lastProof = idx
          else if (kind === "gate") lastGate = idx
        }
        const unverifiedAfterEdit =
          lastAgent !== -1 && ((lastProof !== -1 && lastAgent > lastProof) || (lastGate !== -1 && lastAgent > lastGate))
        const hasCapturedBaseline = refreshed.baseTree !== null && refreshed.baseTree !== BASE_TREE_UNAVAILABLE
        const hasFreshPassingGate =
          lastGate !== -1 && (lastAgent === -1 || lastGate > lastAgent) && latestRunAt(lastGate)?.status === "passed"
        const hasFreshCleanProof =
          lastProof !== -1 &&
          (lastAgent === -1 || lastProof > lastAgent) &&
          lastProof > lastGate &&
          refreshed.proof !== null &&
          refreshed.proof.flags.length === 0 &&
          latestRunAt(lastProof)?.status === "passed"
        const extraFlags: Array<PipelineFlag> = []
        if (unverifiedAfterEdit) extraFlags.push({ code: "workspace_edited_after_verification" })
        if (stage.policy === "if_flagged") {
          if (!hasCapturedBaseline) extraFlags.push({ code: "baseline_snapshot_unavailable" })
          if (!hasFreshPassingGate && !unverifiedAfterEdit) extraFlags.push({ code: "no_fresh_passing_gate" })
          if (!hasFreshCleanProof && !unverifiedAfterEdit) extraFlags.push({ code: "no_clean_proof_bundle" })
        }
        const effectiveFlagged = refreshed.flagged || extraFlags.length > 0
        if (!shouldPauseAtCheckpoint(stage.policy, effectiveFlagged)) {
          yield* commitStageTransition({
            runId: run.id,
            stageRunId: stageRun.id,
            stageStatus: "auto_approved",
            summary: { code: "checkpoint_auto_approved" },
            durationMs: 0,
            outcome: { kind: "advance", nextIndex: stageIndex + 1, stageCount: run.definition.stages.length },
          })
          return "continue" as const
        }
        yield* commitStageTransition({
          runId: run.id,
          stageRunId: stageRun.id,
          stageStatus: "awaiting_decision",
          summary: { code: "checkpoint_prompt", text: stage.prompt },
          addFlags: extraFlags,
          outcome: { kind: "pause" },
        })
        return "stop" as const
      })

    const runLoop = (runId: string, operatorResumed = false) =>
      Effect.gen(function* () {
        let resumedStage = operatorResumed
        while (true) {
          let run = yield* getRunRow(runId)
          if (isRunTerminal(run.status) || run.status === "awaiting_decision") return
          if (run.currentStageIndex >= run.definition.stages.length) {
            yield* completeRun(runId)
            return
          }
          const stage = run.definition.stages[run.currentStageIndex]
          if (stage === undefined) {
            yield* completeRun(runId)
            return
          }
          if (run.status === "queued") {
            const now = yield* nowIso
            const claimed = yield* sql<{ readonly id: string }>`
            UPDATE pipeline_run SET status = 'running', updated_at = ${now}
            WHERE id = ${runId} AND status = 'queued'
            RETURNING id
          `
            if (claimed.length === 0) continue
            run = { ...run, status: "running", updatedAt: now }
            yield* publishRun(runId)
          }
          const ready = yield* ensureWorkspaceReady(run)
          if (ready === null) return
          run = ready
          const isOperatorResumed = resumedStage
          resumedStage = false
          const outcome = yield* (() => {
            switch (stage.kind) {
              case "agent":
                return executeAgentStage(run, stage, run.currentStageIndex, isOperatorResumed)
              case "gate":
                return executeGateStage(run, stage, run.currentStageIndex)
              case "proof":
                return executeProofStage(run, stage, run.currentStageIndex)
              case "checkpoint":
                return executeCheckpointStage(run, stage, run.currentStageIndex)
            }
          })()
          if (outcome !== "continue") return
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : failRun(runId, runErrorOfCause(cause)).pipe(
                Effect.catchCause((inner) =>
                  Effect.logError("pipeline run failure could not be persisted", runId, inner),
                ),
              ),
        ),
      )

    const launchRun = (runId: string, operatorResumed = false) =>
      FiberMap.run(activeRuns, runId, runLoop(runId, operatorResumed), { onlyIfMissing: true }).pipe(Effect.asVoid)

    const create = (input: PipelineInput) =>
      Effect.gen(function* () {
        yield* validateInput(input)
        yield* projects.get(input.projectId)
        const [existing] = yield* sql<{ readonly count: number }>`SELECT COUNT(*) AS count FROM pipeline`.pipe(
          Effect.mapError(persistence("pipelines.create")),
        )
        if ((existing?.count ?? 0) >= MAX_PIPELINES) {
          return yield* new PipelineError({
            reason: `This machine already has ${MAX_PIPELINES} pipelines. Delete one to add another.`,
            actionError: { code: "pipeline_limit_reached", limit: MAX_PIPELINES },
          })
        }
        const now = yield* nowIso
        const row: PipelineRow = {
          id: randomUUID(),
          projectId: input.projectId,
          name: input.name.trim(),
          description: input.description.trim(),
          workspace: input.workspace,
          provider: input.provider,
          model: input.model.trim(),
          effort: input.effort,
          stages: input.stages,
          createdAt: now,
          updatedAt: now,
        }
        const encoded = yield* encodePipeline(row).pipe(Effect.mapError(persistence("pipelines.create")))
        yield* sql`INSERT INTO pipeline ${sql.insert(encoded)}`.pipe(Effect.mapError(persistence("pipelines.create")))
        yield* events.publish({ type: "pipelines.changed" })
        return toPipeline(row, [])
      })

    const update = ({ id, ...patch }: UpdatePipeline) =>
      Effect.gen(function* () {
        const current = yield* getPipelineRow(id)
        const merged: PipelineRow = {
          ...current,
          name: patch.name === undefined ? current.name : patch.name.trim(),
          description: patch.description === undefined ? current.description : patch.description.trim(),
          workspace: patch.workspace ?? current.workspace,
          provider: patch.provider ?? current.provider,
          model: patch.model === undefined ? current.model : patch.model.trim(),
          effort: patch.effort === undefined ? current.effort : patch.effort,
          stages: patch.stages ?? current.stages,
          updatedAt: yield* nowIso,
        }
        yield* validateInput(merged)
        const encoded = yield* encodePipeline(merged).pipe(Effect.mapError(persistence("pipelines.update")))
        yield* sql`
        UPDATE pipeline
        SET name = ${encoded.name}, description = ${encoded.description}, workspace = ${encoded.workspace},
            provider = ${encoded.provider}, model = ${encoded.model}, effort = ${encoded.effort},
            stages = ${encoded.stages}, updated_at = ${encoded.updatedAt}
        WHERE id = ${id}
      `.pipe(Effect.mapError(persistence("pipelines.update")))
        yield* events.publish({ type: "pipelines.changed" })
        return yield* get(id)
      })

    const publishUpdatedThread = (threadId: string) =>
      threads.get(threadId).pipe(
        Effect.flatMap((thread) => events.publish({ type: "thread.updated", thread })),
        Effect.ignore,
      )

    const remove = (id: string) =>
      Semaphore.withPermit(
        lifecycleLock,
        Effect.gen(function* () {
          const now = yield* nowIso
          const { allRunIds, cancelledIds, disarmedThreadIds } = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                const runRows = yield* sql<{ readonly id: string }>`
                SELECT id FROM pipeline_run WHERE pipeline_id = ${id}
              `
                const cancelledRuns = yield* sql<{ readonly id: string }>`
                UPDATE pipeline_run
                SET status = 'cancelled', error = ${encodePipelineRunError({ code: "pipeline_deleted" })}, updated_at = ${now}, finished_at = ${now}
                WHERE pipeline_id = ${id} AND status NOT IN ('completed', 'failed', 'cancelled')
                RETURNING id
              `
                const ids = cancelledRuns.map((row) => row.id)
                let disarmed: ReadonlyArray<string> = []
                if (ids.length > 0) {
                  yield* sql`
                  UPDATE pipeline_stage_run
                  SET status = 'skipped', finished_at = ${now}
                  WHERE ${sql.in("run_id", ids)} AND status IN ('running', 'awaiting_decision')
                `
                  const threadRows = yield* findThreadIdsForRuns(ids)
                  const threadIds = threadRows.map((row) => row.threadId)
                  if (threadIds.length > 0) {
                    const updatedThreads = yield* sql<{ readonly id: string }>`
                    UPDATE thread
                    SET usage_limit = json_set(usage_limit, '$.reset', json('null')), updated_at = ${now}
                    WHERE ${sql.in("id", threadIds)} AND status = 'limited' AND usage_limit IS NOT NULL
                    RETURNING id
                  `
                    disarmed = updatedThreads.map((row) => row.id)
                  }
                }
                return { allRunIds: runRows.map((row) => row.id), cancelledIds: ids, disarmedThreadIds: disarmed }
              }),
            )
            .pipe(
              Effect.catchTag("SqlError", (cause) => Effect.fail(persistence("pipelines.delete")(cause))),
              Effect.catchTag("SchemaError", (cause) => Effect.fail(persistence("pipelines.delete")(cause))),
            )
          yield* Effect.forEach(cancelledIds, (runId) => FiberMap.remove(activeRuns, runId), { discard: true })
          const threadRows = yield* findThreadIdsForRuns(cancelledIds).pipe(
            Effect.mapError(persistence("pipelines.delete")),
          )
          yield* Effect.forEach(
            threadRows,
            ({ threadId }) =>
              Effect.gen(function* () {
                if (yield* runner.isBusy(threadId)) yield* runner.stop(threadId)
              }),
            { discard: true },
          )
          yield* Effect.forEach(disarmedThreadIds, publishUpdatedThread, { discard: true })
          yield* sql`DELETE FROM pipeline WHERE id = ${id}`.pipe(Effect.mapError(persistence("pipelines.delete")))
          yield* Effect.forEach(allRunIds, cleanupObjectDir, { discard: true })
          yield* events.publish({ type: "pipelines.changed" })
        }),
      )

    const startRun = (pipelineId: string, input: string) =>
      Semaphore.withPermit(
        lifecycleLock,
        Effect.gen(function* () {
          const pipeline = yield* getPipelineRow(pipelineId)
          const now = yield* nowIso
          const runId = randomUUID()
          const definition = encodeDefinition(snapshotOf(pipeline))
          yield* sql`INSERT INTO pipeline_run ${sql.insert({
            id: runId,
            pipelineId: pipeline.id,
            projectId: pipeline.projectId,
            threadId: null,
            baseTree: null,
            definition,
            status: "queued",
            input: input.trim(),
            currentStageIndex: 0,
            revisionCount: 0,
            flagged: 0,
            flagReasons: "[]",
            proof: null,
            error: null,
            startedAt: now,
            updatedAt: now,
            finishedAt: null,
          })}`.pipe(Effect.mapError(persistence("pipelines.run")))
          const detail = yield* publishRun(runId)
          yield* launchRun(runId)
          return detail
        }),
      )

    const decide = (runId: string, stageRunId: string, decision: PipelineDecision) =>
      Effect.gen(function* () {
        const now = yield* nowIso
        const shouldLaunch = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const run = yield* getRunRow(runId)
              if (run.status !== "awaiting_decision") {
                return yield* new PipelineError({
                  reason: `Run ${runId} is not awaiting a decision`,
                  actionError: { code: "not_awaiting_decision" },
                })
              }
              if (decision.action === "revise") {
                if (decision.note.trim() === "") {
                  return yield* new PipelineError({
                    reason: "Revision feedback note is required",
                    actionError: { code: "revision_note_required" },
                  })
                }
                if (run.revisionCount >= MAX_PIPELINE_REVISIONS) {
                  return yield* new PipelineError({
                    reason: `Reached the limit of ${MAX_PIPELINE_REVISIONS} revisions for this run`,
                    actionError: { code: "revision_limit_reached", limit: MAX_PIPELINE_REVISIONS },
                  })
                }
              }

              const nextStageStatus: PipelineStageStatus =
                decision.action === "approve"
                  ? "approved"
                  : decision.action === "revise"
                    ? "revision_requested"
                    : "failed"
              const noteValue = decision.action === "revise" ? decision.note.trim() : (decision.note ?? null)

              const claimedStage = yield* sql<{ readonly id: string; readonly stageIndex: number }>`
            UPDATE pipeline_stage_run
            SET status = ${nextStageStatus}, decision_note = ${noteValue}, finished_at = ${now}
            WHERE id = ${stageRunId}
              AND run_id = ${runId}
              AND stage_index = ${run.currentStageIndex}
              AND status = 'awaiting_decision'
            RETURNING id, stage_index
          `
              if (claimedStage.length === 0) {
                return yield* new PipelineError({
                  reason: "This checkpoint decision is stale or was already handled.",
                  actionError: { code: "checkpoint_stale" },
                })
              }

              switch (decision.action) {
                case "approve": {
                  const nextIndex = run.currentStageIndex + 1
                  const completed = nextIndex >= run.definition.stages.length
                  const claimedRun = yield* sql<{ readonly id: string }>`
                UPDATE pipeline_run
                SET status = ${completed ? "completed" : "running"},
                    current_stage_index = ${nextIndex},
                    updated_at = ${now},
                    finished_at = ${completed ? now : null}
                WHERE id = ${runId} AND status = 'awaiting_decision'
                RETURNING id
              `
                  if (claimedRun.length === 0) {
                    return yield* new PipelineError({
                      reason: "This checkpoint decision is stale or was already handled.",
                      actionError: { code: "checkpoint_stale" },
                    })
                  }
                  return !completed
                }
                case "revise": {
                  const targetIndex = revisionTargetIndex(run.definition.stages, run.currentStageIndex)
                  const history = yield* findStageRuns(runId)
                  const keptFlags = preservedFlagsBefore(history, targetIndex)
                  const clearsProof = run.definition.stages.some(
                    (stage, index) => index >= targetIndex && index <= run.currentStageIndex && stage.kind === "proof",
                  )
                  const claimedRun = yield* sql<{ readonly id: string }>`
                UPDATE pipeline_run
                SET status = 'running',
                    current_stage_index = ${targetIndex},
                    revision_count = ${run.revisionCount + 1},
                    flagged = ${keptFlags.length > 0 ? 1 : 0},
                    flag_reasons = ${encodeFlags(keptFlags)},
                    proof = CASE WHEN ${clearsProof ? 1 : 0} = 1 THEN NULL ELSE proof END,
                    error = NULL,
                    updated_at = ${now}
                WHERE id = ${runId} AND status = 'awaiting_decision'
                RETURNING id
              `
                  if (claimedRun.length === 0) {
                    return yield* new PipelineError({
                      reason: "This checkpoint decision is stale or was already handled.",
                      actionError: { code: "checkpoint_stale" },
                    })
                  }
                  return true
                }
                case "abort": {
                  const abortError: PipelineRunError =
                    decision.note !== undefined && decision.note.trim() !== ""
                      ? { code: "custom", message: decision.note }
                      : { code: "aborted_at_checkpoint" }
                  const claimedRun = yield* sql<{ readonly id: string }>`
                UPDATE pipeline_run
                SET status = 'cancelled',
                    error = ${encodePipelineRunError(abortError)},
                    updated_at = ${now},
                    finished_at = ${now}
                WHERE id = ${runId} AND status = 'awaiting_decision'
                RETURNING id
              `
                  if (claimedRun.length === 0) {
                    return yield* new PipelineError({
                      reason: "This checkpoint decision is stale or was already handled.",
                      actionError: { code: "checkpoint_stale" },
                    })
                  }
                  return false
                }
              }
            }),
          )
          .pipe(
            Effect.catchTag("SqlError", (cause) => Effect.fail(persistence("pipelines.decide")(cause))),
            Effect.catchTag("SchemaError", (cause) => Effect.fail(persistence("pipelines.decide")(cause))),
          )

        if (!shouldLaunch) yield* cleanupObjectDir(runId)
        const detail = yield* publishRun(runId)
        if (shouldLaunch) {
          yield* FiberMap.remove(activeRuns, runId)
          yield* launchRun(runId)
        }
        return detail
      })

    const cancelRun = (runId: string) =>
      Effect.gen(function* () {
        const run = yield* getRunRow(runId)
        if (isRunTerminal(run.status)) return yield* buildRunDetail(run)
        const now = yield* nowIso
        const { claimed, threadId, disarmed } = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const rows = yield* sql<{ readonly id: string; readonly threadId: string | null }>`
              UPDATE pipeline_run
              SET status = 'cancelled', error = ${encodePipelineRunError({ code: "cancelled_by_user" })}, updated_at = ${now}, finished_at = ${now}
              WHERE id = ${runId} AND status NOT IN ('completed', 'failed', 'cancelled')
              RETURNING id, thread_id
            `
              const claimedRow = rows[0]
              if (claimedRow === undefined) return { claimed: false, threadId: null, disarmed: false }
              yield* sql`
              UPDATE pipeline_stage_run
              SET status = 'skipped', finished_at = ${now}
              WHERE run_id = ${runId} AND status IN ('running', 'awaiting_decision')
            `
              let resetCleared = false
              if (claimedRow.threadId !== null) {
                const updatedThreads = yield* sql<{ readonly id: string }>`
                UPDATE thread
                SET usage_limit = json_set(usage_limit, '$.reset', json('null')), updated_at = ${now}
                WHERE id = ${claimedRow.threadId} AND status = 'limited' AND usage_limit IS NOT NULL
                RETURNING id
              `
                resetCleared = updatedThreads.length > 0
              }
              return { claimed: true, threadId: claimedRow.threadId, disarmed: resetCleared }
            }),
          )
          .pipe(Effect.mapError(persistence("pipelines.cancelRun")))
        if (!claimed) return yield* getRun(runId)
        yield* FiberMap.remove(activeRuns, runId)
        if (threadId !== null) {
          if (yield* runner.isBusy(threadId)) {
            yield* runner.stop(threadId)
          }
          if (disarmed) yield* publishUpdatedThread(threadId)
        }
        yield* cleanupObjectDir(runId)
        return yield* publishRun(runId)
      })

    const resumeRun = (runId: string) =>
      Effect.gen(function* () {
        const now = yield* nowIso
        const claimed = yield* sql<{ readonly id: string }>`
        UPDATE pipeline_run
        SET status = 'running', updated_at = ${now}
        WHERE id = ${runId} AND status = 'waiting_limit'
        RETURNING id
      `.pipe(Effect.mapError(persistence("pipelines.resumeRun")))
        if (claimed.length === 0) {
          const current = yield* getRunRow(runId)
          if (current.status === "queued" || current.status === "running") {
            return yield* buildRunDetail(current)
          }
          if (current.status === "awaiting_decision") {
            return yield* new PipelineError({
              reason: "This run is waiting for an explicit checkpoint decision",
              actionError: { code: "resume_awaiting_decision" },
            })
          }
          return yield* new PipelineError({
            reason: `Cannot resume a ${current.status} pipeline run`,
            actionError: { code: "resume_invalid_status", status: current.status },
          })
        }
        yield* FiberMap.remove(activeRuns, runId)
        const detail = yield* publishRun(runId)
        yield* launchRun(runId, true)
        return detail
      })

    const sweepOrphanObjectDirs = Effect.gen(function* () {
      if (objectStoreRoot === undefined) return
      if (!(yield* fs.exists(objectStoreRoot))) return
      const entries = yield* fs.readDirectory(objectStoreRoot)
      if (entries.length === 0) return
      const liveRows = yield* sql<{ readonly id: string }>`
        SELECT id FROM pipeline_run WHERE status NOT IN ('completed', 'failed', 'cancelled')
      `
      const liveIds = new Set(liveRows.map((row) => row.id))
      yield* Effect.forEach(
        entries,
        (entry) =>
          liveIds.has(entry)
            ? Effect.void
            : fs
                .remove(join(objectStoreRoot, entry), { recursive: true, force: true })
                .pipe(
                  Effect.catch((error) =>
                    Effect.logWarning("could not remove orphan pipeline snapshot directory", { entry, error }),
                  ),
                ),
        { discard: true },
      )
    })

    const resumeActiveRuns = Effect.gen(function* () {
      yield* sweepOrphanObjectDirs.pipe(
        Effect.catch((error) => Effect.logWarning("could not sweep orphan pipeline snapshot objects", error)),
      )
      const active = yield* findActiveRunIds(undefined)
      yield* Effect.forEach(active, ({ id }) => launchRun(id), { discard: true })
    })
    yield* resumeActiveRuns.pipe(
      Effect.catch((error) => Effect.logError("could not resume active pipeline runs", error)),
    )

    return Pipelines.of({
      list,
      get,
      create,
      update,
      remove,
      startRun,
      listRuns,
      attentionRuns,
      getRun,
      decide,
      cancelRun,
      resumeRun,
    })
  })

export const layer = (objectStoreRoot?: string) => Layer.effect(Pipelines, make(objectStoreRoot))

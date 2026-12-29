import { randomUUID } from "node:crypto"
import { Cause, Clock, Context, Duration, Effect, FiberMap, Layer, Option, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import { ProviderId } from "../../../shared/agent.ts"
import { RoutineWorkspace, Timestamp, type WorkspaceChoice } from "../../../shared/domain.ts"
import {
  type AgentStage,
  type CheckpointStage,
  compileAgentStagePrompt,
  evaluateProofFlags,
  type GateStage,
  hasDownstreamCheckpoint,
  isRunTerminal,
  MAX_OUTPUT_BYTES,
  MAX_PIPELINE_REVISIONS,
  type Pipeline,
  type PipelineDecision,
  type PipelineInput,
  pipelineAuthor,
  type PipelineRunDetail,
  PipelineRunStatus,
  PipelineRunSummary,
  PipelineStage,
  PipelineStageKindSchema,
  PipelineStageRun,
  PipelineStageStatus,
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
import { Messages } from "../Messages.ts"
import { newThreadOptions } from "../newThread.ts"
import { Projects } from "../Projects.ts"
import { Settings } from "../Settings.ts"
import { Threads } from "../Threads.ts"
import { Worktrees } from "../Worktrees.ts"
import { GateExecutor } from "./GateExecutor.ts"

export const MAX_PIPELINES = 100
const DEFAULT_RUN_LIMIT = 50
const MAX_LIMIT_SLEEP_MS = 6 * 60 * 60 * 1000
const MIN_LIMIT_SLEEP_MS = 25

export class PipelineError extends Schema.TaggedError<PipelineError>()("PipelineError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason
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
      readonly pipelineId?: string | undefined
      readonly limit?: number | undefined
    }) => Effect.Effect<ReadonlyArray<PipelineRunDetail>, PersistenceError>
    readonly getRun: (runId: string) => Effect.Effect<PipelineRunDetail, PersistenceError | NotFoundError>
    readonly decide: (runId: string, decision: PipelineDecision) => Effect.Effect<PipelineRunDetail, Failure>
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
  status: PipelineRunStatus,
  input: Schema.String,
  currentStageIndex: Schema.Int,
  revisionCount: Schema.Int,
  flagged: Schema.BooleanFromBit,
  flagReasons: Schema.fromJsonString(Schema.Array(Schema.String)),
  proof: Schema.NullOr(Schema.fromJsonString(ProofBundle)),
  error: Schema.NullOr(Schema.String),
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
  summary: Schema.NullOr(Schema.String),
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

const describeCause = (cause: Cause.Cause<unknown>) => describeError(Cause.squash(cause))

const validateInput = (input: Pick<PipelineInput, "name" | "stages">) => {
  if (input.name.trim() === "") return Effect.fail(new PipelineError({ reason: "Pipeline name is required" }))
  const stageIssue = validatePipelineStages(input.stages)
  if (stageIssue !== null) return Effect.fail(new PipelineError({ reason: stageIssue }))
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

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const projects = yield* Projects
  const worktrees = yield* Worktrees
  const threads = yield* Threads
  const messages = yield* Messages
  const artifacts = yield* Artifacts
  const settings = yield* Settings
  const runner = yield* AgentRunner
  const events = yield* Events
  const gateExecutor = yield* GateExecutor
  const activeRuns = yield* FiberMap.make<string>()

  const encodePipeline = Schema.encodeEffect(PipelineRow)
  const encodeProof = Schema.encodeSync(Schema.fromJsonString(ProofBundle))
  const encodeStringArray = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)))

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
      ORDER BY started_at DESC, rowid DESC
      LIMIT ${limit}
    `,
  })

  const findRecentRuns = SqlSchema.findAll({
    Request: Schema.Int,
    Result: PipelineRunRow,
    execute: (limit) => sql`
      SELECT * FROM pipeline_run
      ORDER BY updated_at DESC, rowid DESC
      LIMIT ${limit}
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

  const buildRunDetail = (
    row: PipelineRunRow,
    pipeline?: PipelineRow,
  ): Effect.Effect<PipelineRunDetail, PersistenceError> =>
    Effect.gen(function* () {
      const stages = yield* findStageRuns(row.id).pipe(Effect.mapError(persistence("pipelines.stageRuns")))
      const resolvedPipeline =
        pipeline ??
        Option.getOrUndefined(yield* findPipeline(row.pipelineId).pipe(Effect.mapError(persistence("pipelines.get"))))
      return {
        ...toRunSummary(row),
        pipelineName: resolvedPipeline?.name ?? row.pipelineId,
        stageCount: resolvedPipeline?.stages.length ?? 0,
        proof: row.proof,
        stages,
      }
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

  const listRuns = (options?: { readonly pipelineId?: string | undefined; readonly limit?: number | undefined }) =>
    Effect.gen(function* () {
      const limit = options?.limit ?? DEFAULT_RUN_LIMIT
      const rows =
        options?.pipelineId === undefined
          ? yield* findRecentRuns(limit).pipe(Effect.mapError(persistence("pipelines.runs")))
          : yield* findRunsByPipeline({ pipelineId: options.pipelineId, limit }).pipe(
              Effect.mapError(persistence("pipelines.runs")),
            )
      const allPipelines = yield* findPipelines(undefined).pipe(Effect.mapError(persistence("pipelines.runs")))
      const byId = new Map(allPipelines.map((item) => [item.id, item]))
      return yield* Effect.forEach(rows, (row) => buildRunDetail(row, byId.get(row.pipelineId)))
    })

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

  const workspaceChoiceFor = (pipeline: PipelineRow) =>
    Effect.gen(function* () {
      const project = yield* projects.get(pipeline.projectId)
      if (project.kind !== "folder") return undefined
      const ref = yield* worktrees.currentBranch(pipeline.projectId)
      return { mode: pipeline.workspace, target: { _tag: "branch", ref } } satisfies WorkspaceChoice
    })

  const ensureRunThread = (run: PipelineRunRow, pipeline: PipelineRow, stage: AgentStage) =>
    Effect.gen(function* () {
      const provider = stage.provider ?? pipeline.provider
      const rawModel = stage.model ?? pipeline.model
      const model = yield* modelFor(provider, rawModel)
      const effort = stage.effort ?? pipeline.effort
      if (run.threadId !== null) {
        const existing = yield* threads.get(run.threadId)
        if (existing.provider !== provider || existing.model !== model || existing.effort !== effort) {
          const updated = yield* threads.update({ id: existing.id, provider, model, effort })
          yield* events.publish({ type: "thread.updated", thread: updated })
          return updated
        }
        return existing
      }
      const thread = yield* threads.create({
        projectId: pipeline.projectId,
        title: `${pipeline.name} ${run.id.slice(0, 5)}`,
        provider,
        model,
        effort,
        createdBy: pipelineAuthor(pipeline.id),
      })
      yield* events.publish({ type: "thread.updated", thread })
      const now = yield* nowIso
      yield* sql`UPDATE pipeline_run SET thread_id = ${thread.id}, updated_at = ${now} WHERE id = ${run.id}`
      return thread
    })

  const cwdForRun = (run: PipelineRunRow, pipeline: PipelineRow) =>
    Effect.gen(function* () {
      if (run.threadId !== null) {
        const thread = yield* threads
          .get(run.threadId)
          .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))
        if (thread !== null && thread.worktreeId !== null) {
          const worktree = yield* worktrees
            .get(thread.worktreeId)
            .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))
          if (worktree !== null && worktree.status !== "removed") return worktree.path
        }
      }
      const project = yield* projects.get(pipeline.projectId)
      return project.rootPath
    })

  const appendFlags = (run: PipelineRunRow, newFlags: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (newFlags.length === 0) return run
      const merged = [...run.flagReasons, ...newFlags.filter((flag) => !run.flagReasons.includes(flag))]
      const now = yield* nowIso
      yield* sql`
        UPDATE pipeline_run
        SET flagged = 1, flag_reasons = ${encodeStringArray(merged)}, updated_at = ${now}
        WHERE id = ${run.id}
      `
      return { ...run, flagged: true, flagReasons: merged, updatedAt: now }
    })

  const failRun = (runId: string, error: string) =>
    Effect.gen(function* () {
      const now = yield* nowIso
      yield* sql`
        UPDATE pipeline_run
        SET status = 'failed', error = ${error}, updated_at = ${now}, finished_at = ${now}
        WHERE id = ${runId} AND status NOT IN ('completed', 'failed', 'cancelled')
      `
      yield* publishRun(runId)
    })

  const pauseForDecision = (runId: string) =>
    Effect.gen(function* () {
      const now = yield* nowIso
      yield* sql`
        UPDATE pipeline_run
        SET status = 'awaiting_decision', updated_at = ${now}
        WHERE id = ${runId} AND status NOT IN ('completed', 'failed', 'cancelled')
      `
      yield* publishRun(runId)
    })

  const advanceStage = (runId: string, nextIndex: number) =>
    Effect.gen(function* () {
      const now = yield* nowIso
      yield* sql`
        UPDATE pipeline_run
        SET current_stage_index = ${nextIndex}, status = 'running', updated_at = ${now}
        WHERE id = ${runId} AND status NOT IN ('completed', 'failed', 'cancelled')
      `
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
      yield* publishRun(runId)
    })

  const startOrAdoptStageRun = (
    runId: string,
    stage: PipelineStage,
    stageIndex: number,
  ): Effect.Effect<{ readonly row: PipelineStageRun; readonly adopted: boolean }, PersistenceError> =>
    Effect.gen(function* () {
      const existing = yield* findStageRuns(runId).pipe(Effect.mapError(persistence("pipelines.stageRuns")))
      const forIndex = existing.filter((item) => item.stageIndex === stageIndex)
      const running = forIndex.findLast((item) => item.status === "running")
      if (running !== undefined) return { row: running, adopted: true }
      const attempt = (forIndex.at(-1)?.attempt ?? 0) + 1
      const id = randomUUID()
      const now = yield* nowIso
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
      yield* sql`INSERT INTO pipeline_stage_run ${sql.insert(row)}`.pipe(
        Effect.mapError(persistence("pipelines.stageStart")),
      )
      yield* publishRun(runId).pipe(Effect.catchTag("NotFoundError", () => Effect.void))
      return { row, adopted: false }
    })

  const finishStageRun = (
    stageRunId: string,
    patch: {
      readonly status: PipelineStageStatus
      readonly summary?: string | null | undefined
      readonly output?: string | null | undefined
      readonly exitCode?: number | null | undefined
      readonly durationMs?: number | null | undefined
      readonly decisionNote?: string | null | undefined
    },
  ) =>
    Effect.gen(function* () {
      const now = yield* nowIso
      yield* sql`
        UPDATE pipeline_stage_run
        SET status = ${patch.status},
            summary = ${patch.summary ?? null},
            output = ${patch.output ?? null},
            exit_code = ${patch.exitCode ?? null},
            duration_ms = ${patch.durationMs ?? null},
            decision_note = ${patch.decisionNote ?? null},
            finished_at = ${now}
        WHERE id = ${stageRunId}
      `.pipe(Effect.mapError(persistence("pipelines.stageFinish")))
    })

  const revisionContextFor = (runId: string) =>
    Effect.gen(function* () {
      const history = yield* findStageRuns(runId).pipe(Effect.mapError(persistence("pipelines.stageRuns")))
      const lastRevision = history.findLast((item) => item.status === "revision_requested")
      const failedGate = history.findLast(
        (item) => item.stageKind === "gate" && (item.status === "failed" || item.status === "flagged"),
      )
      const failedGateSummary =
        failedGate === undefined
          ? undefined
          : `${failedGate.stageName} (exit ${failedGate.exitCode ?? "unknown"}):\n${failedGate.output ?? failedGate.summary ?? ""}`
      return {
        revisionNote: lastRevision?.decisionNote ?? undefined,
        failedGateSummary,
      }
    })

  const assistantCompletedSince = (threadId: string, sinceIso: string | null) =>
    Effect.gen(function* () {
      const threadMessages = yield* messages.list(threadId)
      return threadMessages.some(
        (message) =>
          message.role === "assistant" &&
          message.completedAt !== null &&
          (sinceIso === null || message.completedAt >= sinceIso),
      )
    })

  const waitForLimitReset = (runId: string, resetsAt: string | null) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const nowStr = new Date(now).toISOString()
      yield* sql`
        UPDATE pipeline_run SET status = 'waiting_limit', updated_at = ${nowStr}
        WHERE id = ${runId} AND status NOT IN ('completed', 'failed', 'cancelled')
      `
      yield* publishRun(runId)
      if (resetsAt === null) return false
      const target = Date.parse(resetsAt)
      if (!Number.isFinite(target)) return false
      const waitMs = Math.min(MAX_LIMIT_SLEEP_MS, Math.max(MIN_LIMIT_SLEEP_MS, target - now))
      yield* Effect.sleep(Duration.millis(waitMs))
      const refreshed = yield* getRunRow(runId)
      if (refreshed.status !== "waiting_limit") return false
      const resumedAt = yield* nowIso
      yield* sql`UPDATE pipeline_run SET status = 'running', updated_at = ${resumedAt} WHERE id = ${runId}`
      yield* publishRun(runId)
      return true
    })

  const executeAgentStage = (run: PipelineRunRow, pipeline: PipelineRow, stage: AgentStage, stageIndex: number) =>
    Effect.gen(function* () {
      const startedMs = yield* Clock.currentTimeMillis
      const { row: stageRun, adopted } = yield* startOrAdoptStageRun(run.id, stage, stageIndex)
      const thread = yield* ensureRunThread(run, pipeline, stage)
      const current = yield* threads.get(thread.id)

      const sendStagePrompt = Effect.gen(function* () {
        const started = yield* threads.started(thread.id)
        const workspace = started ? undefined : yield* workspaceChoiceFor(pipeline)
        const revision = yield* revisionContextFor(run.id)
        const prompt = compileAgentStagePrompt({
          pipelineName: pipeline.name,
          stage,
          stageNumber: stageIndex + 1,
          totalStages: pipeline.stages.length,
          runInput: run.input,
          revisionNote: revision.revisionNote,
          failedGateSummary: revision.failedGateSummary,
        })
        yield* runner.send(thread.id, prompt, [], workspace === undefined ? undefined : { workspace })
      })

      if (adopted) {
        if (current.status === "running" || current.status === "awaiting_approval") {
          yield* runner.turnEnded(thread.id)
        } else if (current.status === "interrupted") {
          yield* runner.continueInterrupted(thread.id)
          yield* runner.turnEnded(thread.id)
        } else if (current.status === "limited") {
          if (run.status === "running") {
            yield* runner.send(thread.id, "Continue from where you hit the usage limit.", [])
            yield* runner.turnEnded(thread.id)
          } else {
            const canContinue = yield* waitForLimitReset(run.id, current.usageLimit?.reset?.at ?? null)
            if (!canContinue) return "pause" as const
            yield* runner.send(thread.id, "Continue from where you hit the usage limit.", [])
            yield* runner.turnEnded(thread.id)
          }
        } else if (!(yield* assistantCompletedSince(thread.id, stageRun.startedAt))) {
          yield* sendStagePrompt
          yield* runner.turnEnded(thread.id)
        }
      } else {
        yield* sendStagePrompt
        yield* runner.turnEnded(thread.id)
      }

      while (true) {
        const latestRun = yield* getRunRow(run.id)
        if (isRunTerminal(latestRun.status)) return "stop" as const
        const after = yield* threads.get(thread.id)
        if (after.status === "running" || after.status === "awaiting_approval") {
          yield* runner.turnEnded(thread.id)
          continue
        }
        if (after.status === "limited") {
          const canContinue = yield* waitForLimitReset(run.id, after.usageLimit?.reset?.at ?? null)
          if (!canContinue) return "pause" as const
          yield* runner.send(thread.id, "Continue from where you hit the usage limit.", [])
          yield* runner.turnEnded(thread.id)
          continue
        }
        const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedMs)
        const stopReason = after.lastStop?.reason ?? null
        if (after.status === "idle" && stopReason !== "failed" && stopReason !== "stopped") {
          yield* finishStageRun(stageRun.id, {
            status: "passed",
            summary: `Completed in thread ${thread.id}`,
            durationMs,
          })
          return "next" as const
        }
        const reason =
          after.status === "interrupted"
            ? "Agent turn was interrupted"
            : stopReason === "stopped"
              ? "Agent turn was stopped"
              : "Agent turn failed"
        yield* finishStageRun(stageRun.id, { status: "failed", summary: reason, durationMs })
        yield* failRun(run.id, reason)
        return "stop" as const
      }
    })

  const executeGateStage = (run: PipelineRunRow, pipeline: PipelineRow, stage: GateStage, stageIndex: number) =>
    Effect.gen(function* () {
      const { row: stageRun } = yield* startOrAdoptStageRun(run.id, stage, stageIndex)
      const cwd = yield* cwdForRun(run, pipeline)
      const result = yield* gateExecutor.run({
        command: stage.command,
        cwd,
        timeoutSeconds: stage.timeoutSeconds,
      })
      const latestRun = yield* getRunRow(run.id)
      if (isRunTerminal(latestRun.status)) return "stop" as const
      if (result.exitCode === 0) {
        yield* finishStageRun(stageRun.id, {
          status: "passed",
          summary: `Passed in ${result.durationMs}ms`,
          output: result.output,
          exitCode: 0,
          durationMs: result.durationMs,
        })
        return "next" as const
      }
      const summary = result.timedOut
        ? `Timed out after ${stage.timeoutSeconds}s`
        : `Exited with code ${result.exitCode}`
      if (stage.onFail === "checkpoint") {
        yield* appendFlags(latestRun, [`Gate "${stage.name}": ${summary}`])
        if (hasDownstreamCheckpoint(pipeline.stages, stageIndex)) {
          yield* finishStageRun(stageRun.id, {
            status: "flagged",
            summary,
            output: result.output,
            exitCode: result.exitCode,
            durationMs: result.durationMs,
          })
          return "next" as const
        }
        yield* finishStageRun(stageRun.id, {
          status: "awaiting_decision",
          summary,
          output: result.output,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
        })
        yield* pauseForDecision(run.id)
        return "pause" as const
      }
      yield* finishStageRun(stageRun.id, {
        status: "failed",
        summary,
        output: result.output,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
      })
      yield* failRun(run.id, `Gate "${stage.name}" failed (${summary})`)
      return "stop" as const
    })

  const collectDiff = (threadId: string | null) =>
    threadId === null
      ? Effect.succeed(summarizeDiff([]))
      : Effect.gen(function* () {
          const worktreeChanges = yield* threads
            .changes(threadId, "worktree")
            .pipe(Effect.catch(() => Effect.succeed(null)))
          if (worktreeChanges !== null) return summarizeDiff(worktreeChanges.files)
          const turnChanges = yield* threads.changes(threadId, "turn").pipe(Effect.catch(() => Effect.succeed(null)))
          return summarizeDiff(turnChanges?.files ?? [])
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

  const executeProofStage = (run: PipelineRunRow, pipeline: PipelineRow, stage: ProofStage, stageIndex: number) =>
    Effect.gen(function* () {
      const startedMs = yield* Clock.currentTimeMillis
      const { row: stageRun } = yield* startOrAdoptStageRun(run.id, stage, stageIndex)
      const refreshed = yield* getRunRow(run.id)
      const diff = yield* collectDiff(refreshed.threadId)
      const foundArtifacts = yield* collectArtifacts(refreshed.threadId)
      const stageHistory = yield* findStageRuns(run.id).pipe(Effect.mapError(persistence("pipelines.stageRuns")))
      const latestByIndex = latestStagePerIndex(stageHistory)
      const gates: Array<ProofGateEntry> = []
      for (const [index, entry] of latestByIndex) {
        if (entry.stageKind !== "gate" || index >= stageIndex) continue
        const definition = pipeline.stages[index]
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

      let captureOutput: string | null = null
      const captureFlags: Array<string> = []
      const captureCommand =
        stage.captureCommand !== null && stage.captureCommand.trim() !== "" ? stage.captureCommand : null
      if (captureCommand !== null) {
        const cwd = yield* cwdForRun(refreshed, pipeline)
        const captured = yield* gateExecutor.run({ command: captureCommand, cwd, timeoutSeconds: 120 })
        captureOutput = captured.output
        if (captured.exitCode !== 0) {
          captureFlags.push(`Proof capture command exited with code ${captured.exitCode}`)
        }
      }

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
      yield* sql`UPDATE pipeline_run SET proof = ${encodeProof(bundle)}, updated_at = ${now} WHERE id = ${run.id}`
      const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedMs)
      const summary = `${diff.fileCount} files changed, ${gates.filter((gate) => gate.passed).length}/${gates.length} gates passed, ${foundArtifacts.length} artifacts`

      if (proofFlags.length === 0) {
        yield* finishStageRun(stageRun.id, {
          status: "passed",
          summary,
          output: captureOutput,
          durationMs,
        })
        return "next" as const
      }
      yield* appendFlags(refreshed, proofFlags)
      if (hasDownstreamCheckpoint(pipeline.stages, stageIndex)) {
        yield* finishStageRun(stageRun.id, {
          status: "flagged",
          summary: proofFlags.join("; "),
          output: captureOutput,
          durationMs,
        })
        return "next" as const
      }
      const message = `Proof requirements not met: ${proofFlags.join("; ")}`
      yield* finishStageRun(stageRun.id, {
        status: "failed",
        summary: message,
        output: captureOutput,
        durationMs,
      })
      yield* failRun(run.id, message)
      return "stop" as const
    })

  const executeCheckpointStage = (run: PipelineRunRow, stage: CheckpointStage, stageIndex: number) =>
    Effect.gen(function* () {
      const { row: stageRun } = yield* startOrAdoptStageRun(run.id, stage, stageIndex)
      const refreshed = yield* getRunRow(run.id)
      if (!shouldPauseAtCheckpoint(stage.policy, refreshed.flagged)) {
        yield* finishStageRun(stageRun.id, {
          status: "auto_approved",
          summary: "All deterministic checks passed; skipped human interruption",
          durationMs: 0,
        })
        return "next" as const
      }
      yield* finishStageRun(stageRun.id, {
        status: "awaiting_decision",
        summary: stage.prompt,
      })
      yield* pauseForDecision(run.id)
      return "pause" as const
    })

  const runLoop = (runId: string) =>
    Effect.gen(function* () {
      while (true) {
        const run = yield* getRunRow(runId)
        if (isRunTerminal(run.status) || run.status === "awaiting_decision") return
        const pipeline = yield* getPipelineRow(run.pipelineId)
        if (run.currentStageIndex >= pipeline.stages.length) {
          yield* completeRun(runId)
          return
        }
        const stage = pipeline.stages[run.currentStageIndex]
        if (stage === undefined) {
          yield* completeRun(runId)
          return
        }
        if (run.status === "queued") {
          const now = yield* nowIso
          yield* sql`UPDATE pipeline_run SET status = 'running', updated_at = ${now} WHERE id = ${runId}`
          yield* publishRun(runId)
        }
        const outcome = yield* (() => {
          switch (stage.kind) {
            case "agent":
              return executeAgentStage(run, pipeline, stage, run.currentStageIndex)
            case "gate":
              return executeGateStage(run, pipeline, stage, run.currentStageIndex)
            case "proof":
              return executeProofStage(run, pipeline, stage, run.currentStageIndex)
            case "checkpoint":
              return executeCheckpointStage(run, stage, run.currentStageIndex)
          }
        })()
        if (outcome === "next") {
          const nextIndex = run.currentStageIndex + 1
          if (nextIndex >= pipeline.stages.length) {
            yield* completeRun(runId)
            return
          }
          yield* advanceStage(runId, nextIndex)
        } else {
          return
        }
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : failRun(runId, describeCause(cause)).pipe(
              Effect.catchCause((inner) =>
                Effect.logError("pipeline run failure could not be persisted", runId, inner),
              ),
            ),
      ),
    )

  const launchRun = (runId: string) =>
    FiberMap.run(activeRuns, runId, runLoop(runId), { onlyIfMissing: true }).pipe(Effect.asVoid)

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

  const remove = (id: string) =>
    Effect.gen(function* () {
      const runs = yield* findRunsByPipeline({ pipelineId: id, limit: 200 }).pipe(
        Effect.mapError(persistence("pipelines.delete")),
      )
      yield* Effect.forEach(runs, (run) => FiberMap.remove(activeRuns, run.id), { discard: true })
      yield* sql`DELETE FROM pipeline WHERE id = ${id}`.pipe(Effect.mapError(persistence("pipelines.delete")))
      yield* events.publish({ type: "pipelines.changed" })
    })

  const startRun = (pipelineId: string, input: string) =>
    Effect.gen(function* () {
      const pipeline = yield* getPipelineRow(pipelineId)
      const now = yield* nowIso
      const runId = randomUUID()
      yield* sql`INSERT INTO pipeline_run ${sql.insert({
        id: runId,
        pipelineId: pipeline.id,
        projectId: pipeline.projectId,
        threadId: null,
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
    })

  const decide = (runId: string, decision: PipelineDecision) =>
    Effect.gen(function* () {
      const run = yield* getRunRow(runId)
      if (run.status !== "awaiting_decision") {
        return yield* new PipelineError({ reason: `Run ${runId} is not awaiting a decision` })
      }
      const pipeline = yield* getPipelineRow(run.pipelineId)
      const stageRuns = yield* findStageRuns(runId).pipe(Effect.mapError(persistence("pipelines.decide")))
      const waitingStage = stageRuns.findLast(
        (item) => item.stageIndex === run.currentStageIndex && item.status === "awaiting_decision",
      )
      const now = yield* nowIso

      switch (decision.action) {
        case "approve": {
          if (waitingStage !== undefined) {
            yield* sql`
              UPDATE pipeline_stage_run
              SET status = 'approved', decision_note = ${decision.note ?? null}, finished_at = ${now}
              WHERE id = ${waitingStage.id}
            `.pipe(Effect.mapError(persistence("pipelines.decide")))
          }
          const nextIndex = run.currentStageIndex + 1
          if (nextIndex >= pipeline.stages.length) {
            yield* sql`
              UPDATE pipeline_run
              SET status = 'completed', current_stage_index = ${nextIndex}, updated_at = ${now}, finished_at = ${now}
              WHERE id = ${runId}
            `.pipe(Effect.mapError(persistence("pipelines.decide")))
            return yield* publishRun(runId)
          }
          yield* sql`
            UPDATE pipeline_run
            SET status = 'running', current_stage_index = ${nextIndex}, updated_at = ${now}
            WHERE id = ${runId}
          `.pipe(Effect.mapError(persistence("pipelines.decide")))
          const detail = yield* publishRun(runId)
          yield* launchRun(runId)
          return detail
        }
        case "revise": {
          if (decision.note.trim() === "") {
            return yield* new PipelineError({ reason: "Revision feedback note is required" })
          }
          if (run.revisionCount >= MAX_PIPELINE_REVISIONS) {
            return yield* new PipelineError({
              reason: `Reached the limit of ${MAX_PIPELINE_REVISIONS} revisions for this run`,
            })
          }
          if (waitingStage !== undefined) {
            yield* sql`
              UPDATE pipeline_stage_run
              SET status = 'revision_requested', decision_note = ${decision.note.trim()}, finished_at = ${now}
              WHERE id = ${waitingStage.id}
            `.pipe(Effect.mapError(persistence("pipelines.decide")))
          }
          const targetIndex = revisionTargetIndex(pipeline.stages, run.currentStageIndex)
          yield* sql`
            UPDATE pipeline_run
            SET status = 'running',
                current_stage_index = ${targetIndex},
                revision_count = ${run.revisionCount + 1},
                flagged = 0,
                flag_reasons = '[]',
                error = NULL,
                updated_at = ${now}
            WHERE id = ${runId}
          `.pipe(Effect.mapError(persistence("pipelines.decide")))
          const detail = yield* publishRun(runId)
          yield* launchRun(runId)
          return detail
        }
        case "abort": {
          if (waitingStage !== undefined) {
            yield* sql`
              UPDATE pipeline_stage_run
              SET status = 'failed', decision_note = ${decision.note ?? null}, finished_at = ${now}
              WHERE id = ${waitingStage.id}
            `.pipe(Effect.mapError(persistence("pipelines.decide")))
          }
          yield* sql`
            UPDATE pipeline_run
            SET status = 'cancelled', error = ${decision.note ?? "Aborted at checkpoint"}, updated_at = ${now}, finished_at = ${now}
            WHERE id = ${runId}
          `.pipe(Effect.mapError(persistence("pipelines.decide")))
          return yield* publishRun(runId)
        }
      }
    })

  const cancelRun = (runId: string) =>
    Effect.gen(function* () {
      const run = yield* getRunRow(runId)
      if (isRunTerminal(run.status)) return yield* buildRunDetail(run)
      const now = yield* nowIso
      yield* sql`
        UPDATE pipeline_run
        SET status = 'cancelled', error = 'Cancelled by user', updated_at = ${now}, finished_at = ${now}
        WHERE id = ${runId}
      `.pipe(Effect.mapError(persistence("pipelines.cancelRun")))
      yield* FiberMap.remove(activeRuns, runId)
      if (run.threadId !== null && (yield* runner.isBusy(run.threadId))) {
        yield* runner.stop(run.threadId)
      }
      return yield* publishRun(runId)
    })

  const resumeRun = (runId: string) =>
    Effect.gen(function* () {
      const run = yield* getRunRow(runId)
      if (isRunTerminal(run.status)) {
        return yield* new PipelineError({ reason: `Cannot resume a ${run.status} pipeline run` })
      }
      if (run.status === "awaiting_decision") {
        return yield* new PipelineError({ reason: "This run is waiting for an explicit checkpoint decision" })
      }
      yield* FiberMap.remove(activeRuns, runId)
      const now = yield* nowIso
      yield* sql`UPDATE pipeline_run SET status = 'running', updated_at = ${now} WHERE id = ${runId}`.pipe(
        Effect.mapError(persistence("pipelines.resumeRun")),
      )
      const detail = yield* publishRun(runId)
      yield* launchRun(runId)
      return detail
    })

  const resumeActiveRuns = Effect.gen(function* () {
    const active = yield* findActiveRunIds(undefined)
    yield* Effect.forEach(active, ({ id }) => launchRun(id), { discard: true })
  })
  yield* resumeActiveRuns.pipe(Effect.catch((error) => Effect.logError("could not resume active pipeline runs", error)))

  return Pipelines.of({
    list,
    get,
    create,
    update,
    remove,
    startRun,
    listRuns,
    getRun,
    decide,
    cancelRun,
    resumeRun,
  })
})

export const layer = Layer.effect(Pipelines, make)

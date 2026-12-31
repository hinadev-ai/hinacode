import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "@effect/vitest"
import { Clock, Deferred, Effect, Exit } from "effect"
import { SqlClient } from "effect/sql"
import type { PushEvent } from "../../../shared/contract.ts"
import { resumeGraceMs } from "../../../shared/limits.ts"
import { MAX_OUTPUT_BYTES, type PipelineRunDetail, type PipelineStage } from "../../../shared/pipeline.ts"
import { AgentRunner } from "../AgentRunner.ts"
import { Artifacts } from "../Artifacts.ts"
import { Projects } from "../Projects.ts"
import { Threads } from "../Threads.ts"
import { Worktrees } from "../Worktrees.ts"
import { Pipelines } from "./Pipelines.ts"
import { makePipelineReplayLayer } from "./replay.ts"

const tempDirs: Array<string> = []
const makeTempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const makeGitRepo = () => {
  const repo = makeTempDir("hinacode-pipeline-repo-")
  execFileSync("git", ["init", "-q", "-b", "main", repo])
  writeFileSync(join(repo, "app.ts"), "export const answer = 41\n")
  execFileSync("git", ["-C", repo, "add", "."])
  execFileSync("git", [
    "-C",
    repo,
    "-c",
    "user.name=tester",
    "-c",
    "user.email=tester@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    "initial",
  ])
  return repo
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

const waitUntilRun = (
  runId: string,
  predicate: (run: PipelineRunDetail) => boolean,
  maxPolls = 120,
): Effect.Effect<PipelineRunDetail, Error, Pipelines> =>
  Effect.gen(function* () {
    const pipelines = yield* Pipelines
    for (let poll = 0; poll < maxPolls; poll += 1) {
      const current = yield* pipelines.getRun(runId)
      if (predicate(current)) return current
      yield* Effect.sleep("25 millis")
    }
    const finalRun = yield* pipelines.getRun(runId)
    return yield* Effect.fail(new Error(`Timed out waiting for pipeline run ${runId} (status: ${finalRun.status})`))
  })

const waitingStageIdOf = (run: PipelineRunDetail) => {
  const stage = run.stages.findLast((item) => item.status === "awaiting_decision")
  if (stage === undefined) throw new Error(`No awaiting_decision stage in run ${run.id}`)
  return stage.id
}

const standardStages: ReadonlyArray<PipelineStage> = [
  {
    id: "implement",
    kind: "agent",
    name: "Implement fix",
    objective: "Update answer to 42",
    doNot: "Do not touch unrelated files",
    verifyHint: "Ensure check passes",
    provider: null,
    model: null,
    effort: null,
  },
  {
    id: "check",
    kind: "gate",
    name: "Static & test gate",
    command: "pnpm test",
    timeoutSeconds: 60,
    onFail: "checkpoint",
  },
  {
    id: "proof",
    kind: "proof",
    name: "Collect proof",
    requirePassingGates: true,
    requireDiff: true,
    requireArtifact: false,
    maxChangedFiles: 5,
    captureCommand: "git diff --stat",
  },
  {
    id: "decision",
    kind: "checkpoint",
    name: "Human sign-off",
    prompt: "Approve this fix?",
    policy: "if_flagged",
  },
]

const waitForDead = (pid: number) =>
  Effect.gen(function* () {
    for (let i = 0; i < 80; i += 1) {
      try {
        process.kill(pid, 0)
      } catch {
        return true
      }
      yield* Effect.sleep("50 millis")
    }
    return false
  })

const currentTurnPrompt = (prompt: string) => {
  const marker = "</conversation_handoff>"
  const end = prompt.lastIndexOf(marker)
  return end === -1 ? prompt : prompt.slice(end + marker.length)
}

describe("Pipelines durable orchestration", () => {
  it.live("completes low-risk verified runs autonomously without interrupting the user", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-auto-")
    const pushes: Array<PushEvent> = []
    const observedPrompts: Array<string> = []

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      turns: [
        (input) =>
          Effect.sync(() => {
            observedPrompts.push(input.prompt)
            writeFileSync(join(input.cwd, "app.ts"), "export const answer = 42\n")
            return [{ type: "text_delta", text: "Updated answer to 42." }, { type: "turn_completed" }]
          }),
      ],
      onGate: (request) =>
        Effect.succeed({
          exitCode: 0,
          output: request.command === "git diff --stat" ? " app.ts | 2 +-\n 1 file changed" : "All checks passed",
          durationMs: 14,
          timedOut: false,
        }),
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const project = yield* projects.create({ name: "demo", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Auto bugfix",
        description: "End-to-end verified fix",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: standardStages,
      })

      const started = yield* pipelines.startRun(pipeline.id, "Fix off-by-one in answer")
      const completed = yield* waitUntilRun(started.id, (run) => run.status === "completed")

      expect(observedPrompts).toHaveLength(1)
      expect(observedPrompts[0]).toContain("Fix off-by-one in answer")
      expect(observedPrompts[0]).toContain("Update answer to 42")
      expect(observedPrompts[0]).toContain("Do not touch unrelated files")
      expect(completed.threadId).not.toBeNull()
      expect(completed.flagged).toBe(false)
      expect(completed.proof).not.toBeNull()
      expect(completed.proof?.diff.fileCount).toBe(1)
      expect(completed.proof?.gates).toHaveLength(1)
      expect(completed.proof?.gates[0]?.passed).toBe(true)
      expect(completed.proof?.captureOutput).toContain("1 file changed")
      expect(completed.stages.map((stage) => stage.status)).toEqual(["passed", "passed", "passed", "auto_approved"])
      for (
        let i = 0;
        i < 40 && !pushes.some((event) => event.type === "pipeline.run" && event.run.status === "completed");
        i += 1
      ) {
        yield* Effect.sleep("10 millis")
      }
      expect(pushes.some((event) => event.type === "pipeline.run" && event.run.status === "completed")).toBe(true)
    }).pipe(Effect.provide(layer))
  })

  it.live("escalates a failing gate to a checkpoint, re-runs on revision request, and passes with proof", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-revise-")
    const pushes: Array<PushEvent> = []
    const observedPrompts: Array<string> = []
    let gateAttempts = 0

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      turns: [
        (input) =>
          Effect.sync(() => {
            observedPrompts.push(input.prompt)
            writeFileSync(join(input.cwd, "app.ts"), "export const answer = 40\n")
            return [{ type: "turn_completed" }]
          }),
        (input) =>
          Effect.sync(() => {
            observedPrompts.push(input.prompt)
            writeFileSync(join(input.cwd, "app.ts"), "export const answer = 42\n")
            return [{ type: "turn_completed" }]
          }),
      ],
      onGate: (request) =>
        Effect.sync(() => {
          if (request.command === "git diff --stat") {
            return { exitCode: 0, output: " app.ts | 2 +-", durationMs: 5, timedOut: false }
          }
          gateAttempts += 1
          return gateAttempts === 1
            ? { exitCode: 1, output: "Expected 42, received 40", durationMs: 22, timedOut: false }
            : { exitCode: 0, output: "Tests green", durationMs: 18, timedOut: false }
        }),
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const project = yield* projects.create({ name: "demo", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Guarded fix",
        description: "",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: standardStages,
      })

      const started = yield* pipelines.startRun(pipeline.id, "Make answer 42")
      const paused = yield* waitUntilRun(started.id, (run) => run.status === "awaiting_decision")

      expect(paused.flagged).toBe(true)
      expect(paused.flagReasons).toContainEqual({ code: "gate_exited", name: "Static & test gate", exitCode: 1 })
      expect(paused.proof?.gates[0]?.passed).toBe(false)
      expect(paused.proof?.gates[0]?.outputTail).toContain("Expected 42, received 40")

      yield* pipelines.decide(paused.id, waitingStageIdOf(paused), {
        action: "revise",
        note: "Set answer to 42 instead of 40",
      })
      const completed = yield* waitUntilRun(paused.id, (run) => run.status === "completed")

      expect(completed.revisionCount).toBe(1)
      expect(observedPrompts).toHaveLength(2)
      expect(observedPrompts[1]).toContain("Expected 42, received 40")
      expect(observedPrompts[1]).toContain("Set answer to 42 instead of 40")
      expect(completed.proof?.gates[0]?.passed).toBe(true)
      expect(completed.stages.some((stage) => stage.status === "revision_requested")).toBe(true)
      expect(completed.stages.at(-1)?.status).toBe("auto_approved")
    }).pipe(Effect.provide(layer))
  })

  it.live("rejects stale checkpoint approval when a run has moved to a later checkpoint", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-stale-")
    const pushes: Array<PushEvent> = []

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const project = yield* projects.create({ name: "stale", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Two checkpoints",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          { id: "cp-1", kind: "checkpoint", name: "First sign-off", prompt: "Approve first?", policy: "always" },
          { id: "cp-2", kind: "checkpoint", name: "Second sign-off", prompt: "Approve second?", policy: "always" },
        ],
      })

      const started = yield* pipelines.startRun(pipeline.id, "")
      const first = yield* waitUntilRun(started.id, (run) => run.status === "awaiting_decision")
      const firstStageRunId = waitingStageIdOf(first)

      yield* pipelines.decide(first.id, firstStageRunId, { action: "approve" })
      const second = yield* waitUntilRun(
        first.id,
        (run) => run.status === "awaiting_decision" && run.currentStageIndex === 1,
      )

      const staleAttempt = yield* Effect.exit(pipelines.decide(second.id, firstStageRunId, { action: "approve" }))
      expect(Exit.isFailure(staleAttempt)).toBe(true)

      const stillWaiting = yield* pipelines.getRun(second.id)
      expect(stillWaiting.status).toBe("awaiting_decision")
      expect(stillWaiting.currentStageIndex).toBe(1)

      const done = yield* pipelines.decide(second.id, waitingStageIdOf(second), { action: "approve" })
      expect(done.status).toBe("completed")
    }).pipe(Effect.provide(layer))
  })

  it.live("snapshots pipeline definition so editing stages mid-run cannot skip checks", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-snapshot-")
    const pushes: Array<PushEvent> = []
    const executedCommands: Array<string> = []

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      onGate: (request) =>
        Effect.sync(() => {
          executedCommands.push(request.command)
          return { exitCode: 0, output: "ok", durationMs: 4, timedOut: false }
        }),
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const project = yield* projects.create({ name: "snap", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Immutable run",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          { id: "cp-1", kind: "checkpoint", name: "Start gate", prompt: "Proceed?", policy: "always" },
          {
            id: "must-run",
            kind: "gate",
            name: "Mandatory gate",
            command: "verify-all",
            timeoutSeconds: 30,
            onFail: "fail",
          },
        ],
      })

      const started = yield* pipelines.startRun(pipeline.id, "")
      const waiting = yield* waitUntilRun(started.id, (run) => run.status === "awaiting_decision")

      yield* pipelines.update({
        id: pipeline.id,
        stages: [
          { id: "cp-only", kind: "checkpoint", name: "Only checkpoint", prompt: "Edited", policy: "if_flagged" },
        ],
      })

      yield* pipelines.decide(waiting.id, waitingStageIdOf(waiting), { action: "approve" })
      const completed = yield* waitUntilRun(waiting.id, (run) => run.status === "completed")
      expect(executedCommands).toEqual(["verify-all"])
      expect(completed.stages.map((stage) => stage.stageId)).toEqual(["cp-1", "must-run"])
    }).pipe(Effect.provide(layer))
  })

  it.live("provisions isolated worktree before a leading gate stage and never falls back to primary checkout", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-worktree-first-")
    const pushes: Array<PushEvent> = []
    const observedCwds: Array<string> = []

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      onGate: (request) =>
        Effect.sync(() => {
          observedCwds.push(request.cwd)
          return { exitCode: 0, output: "ok", durationMs: 3, timedOut: false }
        }),
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const project = yield* projects.create({ name: "isolated", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Gate first",
        description: "",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          { id: "g1", kind: "gate", name: "Pre-check", command: "check-wt", timeoutSeconds: 30, onFail: "fail" },
        ],
      })

      const started = yield* pipelines.startRun(pipeline.id, "")
      const completed = yield* waitUntilRun(started.id, (run) => run.status === "completed")
      expect(completed.threadId).not.toBeNull()
      expect(observedCwds).toHaveLength(1)
      expect(observedCwds[0]).not.toBe(repo)
    }).pipe(Effect.provide(layer))
  })

  it.live("preserves unresolved flags before the revision target and invalidates gates after later agent edits", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-flags-")
    const pushes: Array<PushEvent> = []

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      onTurn: (input) =>
        Effect.sync(() => {
          writeFileSync(join(input.cwd, "app.ts"), "export const answer = 43\n")
          return [{ type: "turn_completed" }]
        }),
      onGate: (request) =>
        Effect.succeed({
          exitCode: request.command === "fail-me" ? 1 : 0,
          output: request.command === "fail-me" ? "still failing" : "ok",
          durationMs: 5,
          timedOut: false,
        }),
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const project = yield* projects.create({ name: "flags", rootPath: repo, setupScript: null })

      const gateBeforeAgent = yield* pipelines.create({
        projectId: project.id,
        name: "Gate before agent",
        description: "",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          { id: "g0", kind: "gate", name: "Early gate", command: "fail-me", timeoutSeconds: 30, onFail: "checkpoint" },
          {
            id: "a1",
            kind: "agent",
            name: "Patch",
            objective: "Patch code",
            doNot: "",
            verifyHint: "",
            provider: null,
            model: null,
            effort: null,
          },
          { id: "c2", kind: "checkpoint", name: "Review", prompt: "Check early gate", policy: "if_flagged" },
        ],
      })

      const run1 = yield* pipelines.startRun(gateBeforeAgent.id, "")
      const paused1 = yield* waitUntilRun(run1.id, (run) => run.status === "awaiting_decision")
      yield* pipelines.decide(paused1.id, waitingStageIdOf(paused1), { action: "revise", note: "Try again" })
      const pausedAfterRevise = yield* waitUntilRun(
        paused1.id,
        (run) => run.status === "awaiting_decision" && run.revisionCount === 1,
      )
      expect(pausedAfterRevise.flagged).toBe(true)

      const staleGateAfterEdit = yield* pipelines.create({
        projectId: project.id,
        name: "Agent after gate",
        description: "",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "a0",
            kind: "agent",
            name: "First edit",
            objective: "Edit",
            doNot: "",
            verifyHint: "",
            provider: null,
            model: null,
            effort: null,
          },
          { id: "g1", kind: "gate", name: "Check", command: "pass-me", timeoutSeconds: 30, onFail: "fail" },
          {
            id: "a2",
            kind: "agent",
            name: "Second edit",
            objective: "Edit again",
            doNot: "",
            verifyHint: "",
            provider: null,
            model: null,
            effort: null,
          },
          {
            id: "p3",
            kind: "proof",
            name: "Proof",
            requirePassingGates: true,
            requireDiff: true,
            requireArtifact: false,
            maxChangedFiles: null,
            captureCommand: null,
          },
          { id: "c4", kind: "checkpoint", name: "Sign off", prompt: "Verify", policy: "if_flagged" },
        ],
      })

      const run2 = yield* pipelines.startRun(staleGateAfterEdit.id, "")
      const paused2 = yield* waitUntilRun(run2.id, (run) => run.status === "awaiting_decision")
      expect(paused2.flagged).toBe(true)
      expect(paused2.proof?.flags).toContainEqual({ code: "no_passing_gate_after_changes" })
    }).pipe(Effect.provide(layer))
  })

  it.live("survives a full process restart and resumes from the persisted SQLite stage", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-restart-")
    const dbPath = join(dataDir, "hinacode.sqlite")
    const pushesFirst: Array<PushEvent> = []
    const pushesSecond: Array<PushEvent> = []
    const executedCommands: Array<string> = []

    const stages: ReadonlyArray<PipelineStage> = [
      { id: "step-1", kind: "gate", name: "First gate", command: "check-one", timeoutSeconds: 30, onFail: "fail" },
      { id: "step-2", kind: "gate", name: "Second gate", command: "check-two", timeoutSeconds: 30, onFail: "fail" },
    ]

    const firstLayer = makePipelineReplayLayer({
      dataDir,
      dbPath,
      pushes: pushesFirst,
      onGate: (request) =>
        Effect.sync(() => {
          executedCommands.push(request.command)
          return { exitCode: 0, output: "ok", durationMs: 4, timedOut: false }
        }),
    })

    const secondLayer = makePipelineReplayLayer({
      dataDir,
      dbPath,
      pushes: pushesSecond,
      onGate: (request) =>
        Effect.sync(() => {
          executedCommands.push(request.command)
          return { exitCode: 0, output: "resumed ok", durationMs: 6, timedOut: false }
        }),
    })

    return Effect.gen(function* () {
      const { runId } = yield* Effect.scoped(
        Effect.gen(function* () {
          const projects = yield* Projects
          const pipelines = yield* Pipelines
          const sql = yield* SqlClient.SqlClient
          const project = yield* projects.create({ name: "durable", rootPath: repo, setupScript: null })
          const pipeline = yield* pipelines.create({
            projectId: project.id,
            name: "Two-step gate",
            description: "",
            workspace: "local",
            provider: "claude",
            model: "claude-sonnet-5-5",
            effort: null,
            stages,
          })
          const now = "2026-12-29T12:00:00.000Z"
          const id = "run-crashed-midway"
          const definition = JSON.stringify({
            name: pipeline.name,
            workspace: pipeline.workspace,
            provider: pipeline.provider,
            model: pipeline.model,
            effort: pipeline.effort,
            stages,
          })
          yield* sql`
            INSERT INTO pipeline_run (id, pipeline_id, project_id, thread_id, definition, status, input, current_stage_index, revision_count, flagged, flag_reasons, proof, error, started_at, updated_at, finished_at)
            VALUES (${id}, ${pipeline.id}, ${project.id}, NULL, ${definition}, 'running', 'recover me', 1, 0, 0, '[]', NULL, NULL, ${now}, ${now}, NULL)
          `
          yield* sql`
            INSERT INTO pipeline_stage_run (id, run_id, stage_id, stage_index, stage_kind, stage_name, attempt, status, summary, output, exit_code, duration_ms, decision_note, started_at, finished_at)
            VALUES ('stage-1-done', ${id}, 'step-1', 0, 'gate', 'First gate', 1, 'passed', '{"code":"gate_passed","durationMs":4}', 'ok', 0, 4, NULL, ${now}, ${now})
          `
          yield* sql`
            INSERT INTO pipeline_stage_run (id, run_id, stage_id, stage_index, stage_kind, stage_name, attempt, status, summary, output, exit_code, duration_ms, decision_note, started_at, finished_at)
            VALUES ('stage-2-interrupted', ${id}, 'step-2', 1, 'gate', 'Second gate', 1, 'running', NULL, NULL, NULL, NULL, NULL, ${now}, NULL)
          `
          return { runId: id }
        }).pipe(Effect.provide(firstLayer)),
      )

      const resumed = yield* Effect.scoped(
        waitUntilRun(runId, (run) => run.status === "completed").pipe(Effect.provide(secondLayer)),
      )

      expect(executedCommands).toEqual(["check-two"])
      expect(resumed.status).toBe("completed")
      expect(resumed.stages.map((stage) => [stage.id, stage.status])).toEqual([
        ["stage-1-done", "passed"],
        ["stage-2-interrupted", "passed"],
      ])
    })
  })

  it.live("enforces required artifact proof and fails when no checkpoint follows", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-proof-")
    const pushes: Array<PushEvent> = []

    const stages: ReadonlyArray<PipelineStage> = [
      {
        id: "agent",
        kind: "agent",
        name: "Make change",
        objective: "Edit file",
        doNot: "",
        verifyHint: "",
        provider: null,
        model: null,
        effort: null,
      },
      {
        id: "proof",
        kind: "proof",
        name: "Require artifact",
        requirePassingGates: false,
        requireDiff: true,
        requireArtifact: true,
        maxChangedFiles: null,
        captureCommand: null,
      },
    ]

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      onTurn: (input) =>
        Effect.sync(() => {
          writeFileSync(join(input.cwd, "app.ts"), "export const answer = 99\n")
          return [{ type: "turn_completed" }]
        }),
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const artifacts = yield* Artifacts
      const project = yield* projects.create({ name: "proof-check", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Strict proof",
        description: "",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages,
      })

      const missingArtifact = yield* pipelines.startRun(pipeline.id, "Run without artifact")
      const failed = yield* waitUntilRun(missingArtifact.id, (run) => run.status === "failed")
      expect(failed.error).toEqual({
        code: "stage_failed",
        summary: { code: "proof_failed", flags: [{ code: "missing_proof_artifact" }] },
      })

      const withCheckpoint = yield* pipelines.create({
        projectId: project.id,
        name: "Artifact with checkpoint",
        description: "",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          ...stages,
          { id: "approve", kind: "checkpoint", name: "Sign off", prompt: "Verify artifact", policy: "always" },
        ],
      })

      const started = yield* pipelines.startRun(withCheckpoint.id, "Publish proof doc")
      const paused = yield* waitUntilRun(started.id, (run) => run.status === "awaiting_decision")
      expect(paused.threadId).not.toBeNull()
      yield* artifacts.createDocument({ threadId: paused.threadId!, title: "Before-after proof" })
      yield* pipelines.decide(paused.id, waitingStageIdOf(paused), {
        action: "revise",
        note: "Re-collect proof with the new document",
      })
      const pausedAgain = yield* waitUntilRun(
        paused.id,
        (run) => run.status === "awaiting_decision" && run.revisionCount === 1,
      )
      expect(pausedAgain.proof?.artifacts.some((artifact) => artifact.title === "Before-after proof")).toBe(true)
      expect(pausedAgain.flagged).toBe(false)

      const approved = yield* pipelines.decide(pausedAgain.id, waitingStageIdOf(pausedAgain), {
        action: "approve",
        note: "Looks verified",
      })
      expect(approved.status).toBe("completed")
    }).pipe(Effect.provide(layer))
  })

  it.live("bounds large shell gate output in live GateExecutor and preserves tail", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-live-gate-")
    const pushes: Array<PushEvent> = []

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const project = yield* projects.create({ name: "live-gate", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Verbose live gate",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "noisy-gate",
            kind: "gate",
            name: "Emit 256KB output",
            command: `node -e 'process.stdout.write("A".repeat(262144) + "TAIL_MARKER")'`,
            timeoutSeconds: 30,
            onFail: "fail",
          },
        ],
      })

      const run = yield* pipelines.startRun(pipeline.id, "")
      const done = yield* waitUntilRun(run.id, (current) => current.status === "completed")
      const output = done.stages[0]?.output ?? ""
      expect(done.stages[0]?.exitCode).toBe(0)
      expect(Buffer.byteLength(output, "utf8")).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
      expect(output.startsWith("... [truncated]\n")).toBe(true)
      expect(output.endsWith("TAIL_MARKER")).toBe(true)

      const multibytePipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Multibyte live gate",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "cjk-gate",
            kind: "gate",
            name: "Emit multibyte UTF-8",
            command: `node -e 'process.stdout.write("漢".repeat(16384) + "END")'`,
            timeoutSeconds: 30,
            onFail: "fail",
          },
        ],
      })
      const cjkRun = yield* pipelines.startRun(multibytePipeline.id, "")
      const cjkDone = yield* waitUntilRun(cjkRun.id, (current) => current.status === "completed")
      const cjkOutput = cjkDone.stages[0]?.output ?? ""
      expect(Buffer.byteLength(cjkOutput, "utf8")).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
      expect(cjkOutput.startsWith("... [truncated]\n")).toBe(true)
      expect(cjkOutput.endsWith("END")).toBe(true)
    }).pipe(Effect.provide(layer))
  })

  it.live("keeps unresolved checkpoints in attentionRuns even after more than 50 newer runs", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-attention-")
    const pushes: Array<PushEvent> = []

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const sql = yield* SqlClient.SqlClient
      const project = yield* projects.create({ name: "attention", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Checkpoint",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [{ id: "cp", kind: "checkpoint", name: "Review", prompt: "Confirm", policy: "always" }],
      })

      const started = yield* pipelines.startRun(pipeline.id, "Old pending checkpoint")
      const awaiting = yield* waitUntilRun(started.id, (run) => run.status === "awaiting_decision")

      const definition = JSON.stringify({
        name: pipeline.name,
        workspace: pipeline.workspace,
        provider: pipeline.provider,
        model: pipeline.model,
        effort: pipeline.effort,
        stages: pipeline.stages,
      })
      yield* sql.withTransaction(
        Effect.gen(function* () {
          for (let i = 0; i < 55; i += 1) {
            const ts = `2027-01-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`
            yield* sql`
              INSERT INTO pipeline_run (id, pipeline_id, project_id, thread_id, definition, status, input, current_stage_index, revision_count, flagged, flag_reasons, proof, error, started_at, updated_at, finished_at)
              VALUES (${`newer-${i}`}, ${pipeline.id}, ${project.id}, NULL, ${definition}, 'completed', 'done', 1, 0, 0, '[]', NULL, NULL, ${ts}, ${ts}, ${ts})
            `
          }
        }),
      )

      const recent = yield* pipelines.listRuns({ limit: 50 })
      expect(recent.some((run) => run.id === awaiting.id)).toBe(false)

      const attention = yield* pipelines.attentionRuns
      expect(attention.map((run) => run.id)).toContain(awaiting.id)
    }).pipe(Effect.provide(layer))
  })

  it.live("stops active agent turns before deleting a pipeline", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-delete-")
    const pushes: Array<PushEvent> = []
    const turnStarted = Deferred.makeUnsafe<void>()

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      turns: [
        () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(turnStarted, undefined)
            yield* Effect.never
            return []
          }),
      ],
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const runner = yield* AgentRunner
      const project = yield* projects.create({ name: "del", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Running agent",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "a1",
            kind: "agent",
            name: "Long work",
            objective: "Work",
            doNot: "",
            verifyHint: "",
            provider: null,
            model: null,
            effort: null,
          },
        ],
      })

      const started = yield* pipelines.startRun(pipeline.id, "Start long work")
      yield* Deferred.await(turnStarted)
      const running = yield* pipelines.getRun(started.id)
      expect(running.threadId).not.toBeNull()
      expect(yield* runner.isBusy(running.threadId!)).toBe(true)

      yield* pipelines.remove(pipeline.id)
      expect(yield* runner.isBusy(running.threadId!)).toBe(false)
    }).pipe(Effect.provide(layer))
  })

  it.live("does not stop a user follow-up turn on a completed run thread when deleting a pipeline", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-delete-followup-")
    const pushes: Array<PushEvent> = []
    const followUpStarted = Deferred.makeUnsafe<void>()

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      turns: [
        () => Effect.succeed([{ type: "turn_completed" }]),
        () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(followUpStarted, undefined)
            yield* Effect.never
            return []
          }),
      ],
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const runner = yield* AgentRunner
      const project = yield* projects.create({ name: "followup", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Completed run",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "a1",
            kind: "agent",
            name: "Quick work",
            objective: "Finish quickly",
            doNot: "",
            verifyHint: "",
            provider: null,
            model: null,
            effort: null,
          },
        ],
      })

      const started = yield* pipelines.startRun(pipeline.id, "")
      const completed = yield* waitUntilRun(started.id, (run) => run.status === "completed")
      expect(completed.threadId).not.toBeNull()

      yield* runner.send(completed.threadId!, "User follow-up question", [])
      yield* Deferred.await(followUpStarted)
      expect(yield* runner.isBusy(completed.threadId!)).toBe(true)

      yield* pipelines.remove(pipeline.id)
      expect(yield* runner.isBusy(completed.threadId!)).toBe(true)
      yield* runner.stop(completed.threadId!)
    }).pipe(Effect.provide(layer))
  })

  it.live("pauses on usage limits without spinning and resumes cleanly after manual resume", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-limit-")
    const pushes: Array<PushEvent> = []

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      turns: [
        () =>
          Effect.succeed([
            {
              type: "turn_limited",
              limit: {
                kind: "usage",
                message: "Rate limit hit",
                reset: { at: "2020-01-01T00:00:00.000Z", autoResume: true },
              },
            },
          ]),
        (input) =>
          Effect.sync(() => {
            writeFileSync(join(input.cwd, "app.ts"), "export const answer = 42\n")
            return [{ type: "turn_completed" }]
          }),
      ],
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const project = yield* projects.create({ name: "limit-check", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Resumable run",
        description: "",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "work",
            kind: "agent",
            name: "Do work",
            objective: "Set answer to 42",
            doNot: "",
            verifyHint: "",
            provider: null,
            model: null,
            effort: null,
          },
          { id: "signoff", kind: "checkpoint", name: "Confirm", prompt: "Confirm abort path", policy: "always" },
        ],
      })

      const started = yield* pipelines.startRun(pipeline.id, "Fix after quota")
      const limited = yield* waitUntilRun(started.id, (run) => run.status === "waiting_limit")
      expect(limited.status).toBe("waiting_limit")

      yield* pipelines.resumeRun(limited.id)
      const awaiting = yield* waitUntilRun(limited.id, (run) => run.status === "awaiting_decision")
      const aborted = yield* pipelines.decide(awaiting.id, waitingStageIdOf(awaiting), {
        action: "abort",
        note: "Superseded",
      })
      expect(aborted.status).toBe("cancelled")
      expect(aborted.error).toEqual({ code: "custom", message: "Superseded" })
    }).pipe(Effect.provide(layer))
  })

  it.live("pauses if_flagged checkpoint when an agent runs after proof or capture modifies files", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-post-proof-")
    const pushes: Array<PushEvent> = []
    let editCounter = 0

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      onTurn: (input) =>
        Effect.sync(() => {
          editCounter += 1
          writeFileSync(join(input.cwd, "app.ts"), `export const answer = ${editCounter}\n`)
          return [{ type: "turn_completed" }]
        }),
      onGate: (request) =>
        Effect.sync(() => {
          if (request.command === "mutate-file") {
            writeFileSync(join(request.cwd, "mutated.txt"), "changed after gate\n")
          } else if (request.command === "mutate-ignored") {
            writeFileSync(join(request.cwd, ".env.local"), "SECRET=mutated\n")
          }
          return { exitCode: 0, output: "ok", durationMs: 4, timedOut: false }
        }),
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const project = yield* projects.create({ name: "post-proof", rootPath: repo, setupScript: null })

      const editAfterProof = yield* pipelines.create({
        projectId: project.id,
        name: "Edit after proof",
        description: "",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "a0",
            kind: "agent",
            name: "First",
            objective: "Edit",
            doNot: "",
            verifyHint: "",
            provider: null,
            model: null,
            effort: null,
          },
          { id: "g1", kind: "gate", name: "Check", command: "ok", timeoutSeconds: 30, onFail: "fail" },
          {
            id: "p2",
            kind: "proof",
            name: "Proof",
            requirePassingGates: true,
            requireDiff: true,
            requireArtifact: false,
            maxChangedFiles: null,
            captureCommand: null,
          },
          {
            id: "a3",
            kind: "agent",
            name: "Late edit",
            objective: "Edit again",
            doNot: "",
            verifyHint: "",
            provider: null,
            model: null,
            effort: null,
          },
          { id: "c4", kind: "checkpoint", name: "Sign off", prompt: "Verify", policy: "if_flagged" },
        ],
      })

      const run1 = yield* pipelines.startRun(editAfterProof.id, "")
      const paused1 = yield* waitUntilRun(run1.id, (run) => run.status === "awaiting_decision")
      expect(paused1.flagged).toBe(true)
      expect(paused1.flagReasons).toContainEqual({ code: "workspace_edited_after_verification" })

      const mutatingCapture = yield* pipelines.create({
        projectId: project.id,
        name: "Mutating capture",
        description: "",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "a0",
            kind: "agent",
            name: "First",
            objective: "Edit",
            doNot: "",
            verifyHint: "",
            provider: null,
            model: null,
            effort: null,
          },
          { id: "g1", kind: "gate", name: "Check", command: "ok", timeoutSeconds: 30, onFail: "fail" },
          {
            id: "p2",
            kind: "proof",
            name: "Proof",
            requirePassingGates: true,
            requireDiff: true,
            requireArtifact: false,
            maxChangedFiles: null,
            captureCommand: "mutate-file",
          },
          { id: "c3", kind: "checkpoint", name: "Sign off", prompt: "Verify", policy: "if_flagged" },
        ],
      })

      const run2 = yield* pipelines.startRun(mutatingCapture.id, "")
      const paused2 = yield* waitUntilRun(run2.id, (run) => run.status === "awaiting_decision")
      expect(paused2.flagged).toBe(true)
      expect(paused2.proof?.flags).toContainEqual({ code: "capture_modified_workspace" })

      const localMutatingCapture = yield* pipelines.create({
        projectId: project.id,
        name: "Local mutating capture",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          { id: "g1", kind: "gate", name: "Check", command: "ok", timeoutSeconds: 30, onFail: "fail" },
          {
            id: "p2",
            kind: "proof",
            name: "Proof",
            requirePassingGates: true,
            requireDiff: false,
            requireArtifact: false,
            maxChangedFiles: null,
            captureCommand: "mutate-file",
          },
          { id: "c3", kind: "checkpoint", name: "Sign off", prompt: "Verify local capture", policy: "if_flagged" },
        ],
      })

      const run3 = yield* pipelines.startRun(localMutatingCapture.id, "")
      const paused3 = yield* waitUntilRun(run3.id, (run) => run.status === "awaiting_decision")
      expect(paused3.flagged).toBe(true)
      expect(paused3.proof?.flags).toContainEqual({ code: "capture_modified_workspace" })

      writeFileSync(join(repo, ".gitignore"), ".env.local\n")
      execFileSync("git", ["-C", repo, "add", ".gitignore"])
      execFileSync("git", [
        "-C",
        repo,
        "-c",
        "user.name=tester",
        "-c",
        "user.email=tester@example.com",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "ignore local env",
      ])

      const ignoredCapture = yield* pipelines.create({
        projectId: project.id,
        name: "Ignored file capture",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          { id: "g1", kind: "gate", name: "Check", command: "ok", timeoutSeconds: 30, onFail: "fail" },
          {
            id: "p2",
            kind: "proof",
            name: "Proof",
            requirePassingGates: true,
            requireDiff: false,
            requireArtifact: false,
            maxChangedFiles: null,
            captureCommand: "mutate-ignored",
          },
          { id: "c3", kind: "checkpoint", name: "Sign off", prompt: "Verify ignored capture", policy: "if_flagged" },
        ],
      })

      const run4 = yield* pipelines.startRun(ignoredCapture.id, "")
      const paused4 = yield* waitUntilRun(run4.id, (run) => run.status === "awaiting_decision")
      expect(paused4.flagged).toBe(true)
      expect(paused4.proof?.flags).toContainEqual({ code: "capture_outside_gates" })
    }).pipe(Effect.provide(layer))
  })

  it.live("waits for worktree setup script before running a leading gate and fails if setup fails", () => {
    const repo = makeGitRepo()
    const badRepo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-setup-")
    const pushes: Array<PushEvent> = []

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines

      const okProject = yield* projects.create({
        name: "with-setup",
        rootPath: repo,
        setupScript: "sleep 0.15 && echo ready > setup-marker.txt",
      })
      const okPipeline = yield* pipelines.create({
        projectId: okProject.id,
        name: "Setup then gate",
        description: "",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "g1",
            kind: "gate",
            name: "Check marker",
            command: "cat setup-marker.txt",
            timeoutSeconds: 30,
            onFail: "fail",
          },
        ],
      })
      const okRun = yield* pipelines.startRun(okPipeline.id, "")
      const okDone = yield* waitUntilRun(okRun.id, (run) => run.status === "completed")
      expect(okDone.stages[0]?.output?.trim()).toBe("ready")

      const threads = yield* Threads
      const worktrees = yield* Worktrees
      const okThread = yield* threads.get(okDone.threadId!)
      const retriedReady = yield* worktrees.retrySetup(okThread.worktreeId!)
      expect(retriedReady.status).toBe("ready")

      const badProject = yield* projects.create({
        name: "bad-setup",
        rootPath: badRepo,
        setupScript: "exit 1",
      })
      const badPipeline = yield* pipelines.create({
        projectId: badProject.id,
        name: "Failing setup",
        description: "",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          { id: "g1", kind: "gate", name: "Should not run", command: "echo nope", timeoutSeconds: 30, onFail: "fail" },
        ],
      })
      const badRun = yield* pipelines.startRun(badPipeline.id, "")
      const badDone = yield* waitUntilRun(badRun.id, (run) => run.status === "failed")
      expect(badDone.error).toEqual({ code: "worktree_setup_failed" })
      expect(badDone.stages).toHaveLength(0)

      rmSync(join(badRepo, ".git"), { recursive: true, force: true })
      const thrownRun = yield* pipelines.startRun(badPipeline.id, "")
      const thrownDone = yield* waitUntilRun(thrownRun.id, (run) => run.status === "failed")
      expect(thrownDone.error).toMatchObject({ code: "tagged_error", tag: "CommandError" })
    }).pipe(Effect.provide(layer))
  })

  it.live("preserves provider override and limited state when resuming a worktree run", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-override-limit-")
    const pushes: Array<PushEvent> = []
    let turnCount = 0

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      turns: [
        () =>
          Effect.sync(() => {
            turnCount += 1
            return [
              { type: "text_delta", text: "Partial work before limit" },
              {
                type: "turn_limited",
                limit: { kind: "usage", message: "Limit hit on codex", reset: null },
              },
            ]
          }),
        (input) =>
          Effect.sync(() => {
            turnCount += 1
            writeFileSync(join(input.cwd, "app.ts"), "export const answer = 42\n")
            return [{ type: "turn_completed" }]
          }),
      ],
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const project = yield* projects.create({ name: "override", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Cross-provider stage",
        description: "",
        workspace: "worktree",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "codex-stage",
            kind: "agent",
            name: "Codex fix",
            objective: "Update answer",
            doNot: "",
            verifyHint: "",
            provider: "codex",
            model: "gpt-6.2-sol",
            effort: null,
          },
        ],
      })

      const started = yield* pipelines.startRun(pipeline.id, "")
      const limited = yield* waitUntilRun(started.id, (run) => run.status === "waiting_limit")
      expect(turnCount).toBe(1)

      yield* pipelines.resumeRun(limited.id)
      const completed = yield* waitUntilRun(limited.id, (run) => run.status === "completed")
      expect(turnCount).toBe(2)
      expect(completed.stages[0]?.status).toBe("passed")
    }).pipe(Effect.provide(layer))
  })

  it.live("rolls back stage completion when the run cursor update fails mid-transaction", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-tx-")
    const pushes: Array<PushEvent> = []

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      onGate: () => Effect.succeed({ exitCode: 0, output: "ok", durationMs: 3, timedOut: false }),
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const sql = yield* SqlClient.SqlClient
      const project = yield* projects.create({ name: "tx", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Atomic stage",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          { id: "cp0", kind: "checkpoint", name: "Start", prompt: "Go", policy: "always" },
          { id: "g1", kind: "gate", name: "Gate", command: "ok", timeoutSeconds: 30, onFail: "fail" },
        ],
      })

      const started = yield* pipelines.startRun(pipeline.id, "")
      const waiting = yield* waitUntilRun(started.id, (run) => run.status === "awaiting_decision")

      yield* sql`
        CREATE TRIGGER fail_stage_advance
        BEFORE UPDATE OF current_stage_index ON pipeline_run
        WHEN NEW.current_stage_index = 2
        BEGIN
          SELECT RAISE(ABORT, 'simulated crash before cursor advance');
        END
      `

      yield* pipelines.decide(waiting.id, waitingStageIdOf(waiting), { action: "approve" })
      const failed = yield* waitUntilRun(waiting.id, (run) => run.status === "failed")
      expect(failed.currentStageIndex).toBe(1)
      expect(failed.stages.find((stage) => stage.stageId === "g1")?.status).toBe("failed")
    }).pipe(Effect.provide(layer))
  })

  it.live(
    "ignores core.fsmonitor hooks, measures gate-generated local diffs, and rejects prototype capture keys",
    () => {
      const repo = makeGitRepo()
      const dataDir = makeTempDir("hinacode-pipeline-proof-hardening-")
      const pushes: Array<PushEvent> = []
      const hookMarker = join(dataDir, "fsmonitor-ran")
      const hookScript = join(dataDir, "fsmonitor-hook.sh")
      writeFileSync(hookScript, `#!/bin/sh\necho triggered >> "${hookMarker}"\nexit 0\n`)
      chmodSync(hookScript, 0o755)
      execFileSync("git", ["-C", repo, "config", "core.fsmonitor", hookScript])

      const layer = makePipelineReplayLayer({
        dataDir,
        pushes,
        turns: [
          (input) =>
            Effect.sync(() => {
              writeFileSync(join(input.cwd, "app.ts"), "export const answer = 44\n")
              return [{ type: "turn_completed" }]
            }),
        ],
        onGate: (request) =>
          Effect.sync(() => {
            if (request.command === "edit-app") {
              writeFileSync(join(request.cwd, "app.ts"), "export const answer = 43\n")
            }
            if (request.command === "generate-extra") {
              for (let i = 0; i < 6; i += 1) {
                writeFileSync(join(request.cwd, `generated-${i}.ts`), `export const g = ${i}\n`)
              }
            }
            return { exitCode: 0, output: `ran ${request.command}`, durationMs: 5, timedOut: false }
          }),
      })

      return Effect.gen(function* () {
        const projects = yield* Projects
        const pipelines = yield* Pipelines
        const project = yield* projects.create({ name: "hardened", rootPath: repo, setupScript: null })

        const fsmonitorPipeline = yield* pipelines.create({
          projectId: project.id,
          name: "Safe git stat capture",
          description: "",
          workspace: "local",
          provider: "claude",
          model: "claude-sonnet-5-5",
          effort: null,
          stages: [
            { id: "g1", kind: "gate", name: "Edit and check", command: "edit-app", timeoutSeconds: 30, onFail: "fail" },
            {
              id: "p1",
              kind: "proof",
              name: "Proof",
              requirePassingGates: true,
              requireDiff: true,
              requireArtifact: false,
              maxChangedFiles: 5,
              captureCommand: "git diff --stat",
            },
            { id: "c1", kind: "checkpoint", name: "Sign off", prompt: "Ok?", policy: "if_flagged" },
          ],
        })

        const run1 = yield* pipelines.startRun(fsmonitorPipeline.id, "update")
        const done1 = yield* waitUntilRun(run1.id, (run) => run.status === "completed")
        expect(done1.proof?.captureOutput).toContain("app.ts")
        expect(existsSync(hookMarker)).toBe(false)

        const generatedDiffPipeline = yield* pipelines.create({
          projectId: project.id,
          name: "Gate generated files",
          description: "",
          workspace: "local",
          provider: "claude",
          model: "claude-sonnet-5-5",
          effort: null,
          stages: [
            {
              id: "a2",
              kind: "agent",
              name: "Edit",
              objective: "Edit app.ts",
              doNot: "",
              verifyHint: "",
              provider: null,
              model: null,
              effort: null,
            },
            { id: "g2", kind: "gate", name: "Generate", command: "generate-extra", timeoutSeconds: 30, onFail: "fail" },
            {
              id: "p2",
              kind: "proof",
              name: "Proof",
              requirePassingGates: true,
              requireDiff: true,
              requireArtifact: false,
              maxChangedFiles: 5,
              captureCommand: null,
            },
            { id: "c2", kind: "checkpoint", name: "Sign off", prompt: "Review diff size", policy: "if_flagged" },
          ],
        })

        const run2 = yield* pipelines.startRun(generatedDiffPipeline.id, "generate")
        const paused2 = yield* waitUntilRun(run2.id, (run) => run.status === "awaiting_decision")
        expect(paused2.proof?.diff.fileCount).toBe(7)
        expect(paused2.proof?.flags).toContainEqual({ code: "too_many_changed_files", count: 7, limit: 5 })

        const protoCapturePipeline = yield* pipelines.create({
          projectId: project.id,
          name: "Prototype key capture",
          description: "",
          workspace: "local",
          provider: "claude",
          model: "claude-sonnet-5-5",
          effort: null,
          stages: [
            { id: "g3", kind: "gate", name: "Check", command: "ok", timeoutSeconds: 30, onFail: "fail" },
            {
              id: "p3",
              kind: "proof",
              name: "Proof",
              requirePassingGates: true,
              requireDiff: false,
              requireArtifact: false,
              maxChangedFiles: null,
              captureCommand: "constructor",
            },
            { id: "c3", kind: "checkpoint", name: "Sign off", prompt: "Verify", policy: "if_flagged" },
          ],
        })

        const run3 = yield* pipelines.startRun(protoCapturePipeline.id, "")
        const paused3 = yield* waitUntilRun(run3.id, (run) => run.status === "awaiting_decision")
        expect(paused3.flagged).toBe(true)
        expect(paused3.proof?.flags).toContainEqual({ code: "capture_outside_gates" })
      }).pipe(Effect.provide(layer))
    },
  )

  it.live(
    "never runs git clean or process filters during proof snapshots and flags unverifiable nested-repo snapshots",
    () => {
      const filterRepo = makeGitRepo()
      const nestedRepo = makeGitRepo()
      const dataDir = makeTempDir("hinacode-pipeline-filters-nested-")
      const pushes: Array<PushEvent> = []
      const filterMarker = join(filterRepo, ".filter-ran")

      writeFileSync(join(filterRepo, ".gitattributes"), "*.ts filter=MyFilter\n")
      execFileSync("git", ["-C", filterRepo, "add", ".gitattributes"])
      execFileSync("git", [
        "-C",
        filterRepo,
        "-c",
        "user.name=tester",
        "-c",
        "user.email=tester@example.com",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "add gitattributes",
      ])
      execFileSync("git", [
        "-C",
        filterRepo,
        "config",
        "filter.MyFilter.clean",
        `sh -c 'echo clean >> "${filterMarker}"; cat'`,
      ])
      execFileSync("git", [
        "-C",
        filterRepo,
        "config",
        "filter.MyFilter.process",
        `sh -c 'echo process >> "${filterMarker}"'`,
      ])
      execFileSync("git", ["-C", filterRepo, "config", "filter.MyFilter.required", "true"])

      const layer = makePipelineReplayLayer({
        dataDir,
        pushes,
        turns: [
          (input) =>
            Effect.sync(() => {
              writeFileSync(join(input.cwd, "app.ts"), "export const answer = 42\n")
              return [{ type: "turn_completed" }]
            }),
        ],
        onGate: (request) =>
          Effect.sync(() => {
            if (request.command === "edit-filtered") {
              writeFileSync(join(request.cwd, "app.ts"), "export const answer = 99\n")
            }
            if (request.command === "create-nested-and-extra") {
              for (let i = 0; i < 6; i += 1) {
                writeFileSync(join(request.cwd, `extra-${i}.ts`), `export const e = ${i}\n`)
              }
              const nestedDir = join(request.cwd, "nested-unborn")
              mkdirSync(nestedDir, { recursive: true })
              execFileSync("git", ["init", "-q", "-b", "main", nestedDir])
            }
            return { exitCode: 0, output: "ok", durationMs: 4, timedOut: false }
          }),
      })

      return Effect.gen(function* () {
        const projects = yield* Projects
        const pipelines = yield* Pipelines

        const filterProject = yield* projects.create({ name: "filtered", rootPath: filterRepo, setupScript: null })
        const filterPipeline = yield* pipelines.create({
          projectId: filterProject.id,
          name: "Filter-free proof",
          description: "",
          workspace: "local",
          provider: "claude",
          model: "claude-sonnet-5-5",
          effort: null,
          stages: [
            { id: "g1", kind: "gate", name: "Edit", command: "edit-filtered", timeoutSeconds: 30, onFail: "fail" },
            {
              id: "p1",
              kind: "proof",
              name: "Proof",
              requirePassingGates: true,
              requireDiff: true,
              requireArtifact: false,
              maxChangedFiles: 5,
              captureCommand: "git diff --stat",
            },
            { id: "c1", kind: "checkpoint", name: "Sign off", prompt: "Ok?", policy: "if_flagged" },
          ],
        })

        const filterRun = yield* pipelines.startRun(filterPipeline.id, "")
        const filterDone = yield* waitUntilRun(filterRun.id, (run) => run.status === "completed")
        expect(filterDone.proof?.diff.fileCount).toBe(1)
        expect(filterDone.proof?.captureOutput).toContain("app.ts")
        expect(existsSync(filterMarker)).toBe(false)

        const nestedProject = yield* projects.create({ name: "nested", rootPath: nestedRepo, setupScript: null })
        const nestedPipeline = yield* pipelines.create({
          projectId: nestedProject.id,
          name: "Nested repo snapshot failure",
          description: "",
          workspace: "local",
          provider: "claude",
          model: "claude-sonnet-5-5",
          effort: null,
          stages: [
            {
              id: "a1",
              kind: "agent",
              name: "Edit one file",
              objective: "Edit app.ts",
              doNot: "",
              verifyHint: "",
              provider: null,
              model: null,
              effort: null,
            },
            {
              id: "g2",
              kind: "gate",
              name: "Create nested repo",
              command: "create-nested-and-extra",
              timeoutSeconds: 30,
              onFail: "fail",
            },
            {
              id: "p2",
              kind: "proof",
              name: "Proof",
              requirePassingGates: true,
              requireDiff: true,
              requireArtifact: false,
              maxChangedFiles: 5,
              captureCommand: "git diff --stat",
            },
            {
              id: "c2",
              kind: "checkpoint",
              name: "Sign off",
              prompt: "Inspect snapshot failure",
              policy: "if_flagged",
            },
          ],
        })

        const nestedRun = yield* pipelines.startRun(nestedPipeline.id, "edit")
        const nestedPaused = yield* waitUntilRun(nestedRun.id, (run) => run.status === "awaiting_decision")
        expect(nestedPaused.flagged).toBe(true)
        expect(nestedPaused.proof?.flags).toContainEqual({ code: "diff_snapshot_failed" })
      }).pipe(Effect.provide(layer))
    },
  )

  it.live("locks failed initial baseline, flags non-UTF-8 paths, and snapshots file-directory transitions", () => {
    const baselineRepo = makeGitRepo()
    const nonUtf8Repo = makeGitRepo()
    const transitionRepo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-edge-snapshots-")
    const pushes: Array<PushEvent> = []

    const initialNested = join(baselineRepo, "preexisting-unborn")
    mkdirSync(initialNested, { recursive: true })
    execFileSync("git", ["init", "-q", "-b", "main", initialNested])

    mkdirSync(join(transitionRepo, "config"), { recursive: true })
    writeFileSync(join(transitionRepo, "config", "old.json"), "{}\n")
    writeFileSync(join(transitionRepo, "item"), "old\n")
    execFileSync("git", ["-C", transitionRepo, "add", "."])
    execFileSync("git", [
      "-C",
      transitionRepo,
      "-c",
      "user.name=tester",
      "-c",
      "user.email=tester@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "add transition fixtures",
    ])

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      onGate: (request) =>
        Effect.sync(() => {
          if (request.command === "remove-nested-and-add-six") {
            rmSync(join(request.cwd, "preexisting-unborn"), { recursive: true, force: true })
            for (let i = 0; i < 6; i += 1) {
              writeFileSync(join(request.cwd, `burst-${i}.ts`), `export const b = ${i}\n`)
            }
          }
          if (request.command === "add-one-more") {
            writeFileSync(join(request.cwd, "after.ts"), "export const after = 1\n")
          }
          if (request.command === "create-non-utf8") {
            writeFileSync(
              Buffer.concat([Buffer.from(`${request.cwd}/bad-`), Buffer.from([0xff]), Buffer.from(".ts")]),
              "x\n",
            )
          }
          if (request.command === "swap-file-dir") {
            rmSync(join(request.cwd, "config"), { recursive: true, force: true })
            writeFileSync(join(request.cwd, "config"), "now-a-file\n")
            rmSync(join(request.cwd, "item"), { force: true })
            mkdirSync(join(request.cwd, "item"), { recursive: true })
            writeFileSync(join(request.cwd, "item", "new.json"), "{}\n")
          }
          return { exitCode: 0, output: "ok", durationMs: 4, timedOut: false }
        }),
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines

      const baselineProject = yield* projects.create({ name: "baseline", rootPath: baselineRepo, setupScript: null })
      const baselinePipeline = yield* pipelines.create({
        projectId: baselineProject.id,
        name: "Locked initial baseline",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "g1",
            kind: "gate",
            name: "Clean and generate",
            command: "remove-nested-and-add-six",
            timeoutSeconds: 30,
            onFail: "fail",
          },
          { id: "g2", kind: "gate", name: "Add one", command: "add-one-more", timeoutSeconds: 30, onFail: "fail" },
          {
            id: "p1",
            kind: "proof",
            name: "Proof",
            requirePassingGates: true,
            requireDiff: true,
            requireArtifact: false,
            maxChangedFiles: 5,
            captureCommand: null,
          },
          { id: "c1", kind: "checkpoint", name: "Sign off", prompt: "Inspect", policy: "if_flagged" },
        ],
      })

      const run1 = yield* pipelines.startRun(baselinePipeline.id, "")
      const paused1 = yield* waitUntilRun(run1.id, (run) => run.status === "awaiting_decision")
      expect(paused1.flagged).toBe(true)
      expect(paused1.proof?.flags).toContainEqual({ code: "diff_snapshot_failed" })

      if (process.platform === "linux") {
        const nonUtf8Project = yield* projects.create({ name: "nonutf8", rootPath: nonUtf8Repo, setupScript: null })
        const nonUtf8Pipeline = yield* pipelines.create({
          projectId: nonUtf8Project.id,
          name: "Non UTF-8 filename",
          description: "",
          workspace: "local",
          provider: "claude",
          model: "claude-sonnet-5-5",
          effort: null,
          stages: [
            {
              id: "g1",
              kind: "gate",
              name: "Write bad path",
              command: "create-non-utf8",
              timeoutSeconds: 30,
              onFail: "fail",
            },
            {
              id: "p1",
              kind: "proof",
              name: "Proof",
              requirePassingGates: true,
              requireDiff: false,
              requireArtifact: false,
              maxChangedFiles: 5,
              captureCommand: null,
            },
            { id: "c1", kind: "checkpoint", name: "Sign off", prompt: "Inspect", policy: "if_flagged" },
          ],
        })

        const run2 = yield* pipelines.startRun(nonUtf8Pipeline.id, "")
        const paused2 = yield* waitUntilRun(run2.id, (run) => run.status === "awaiting_decision")
        expect(paused2.flagged).toBe(true)
        expect(paused2.proof?.flags).toContainEqual({ code: "diff_snapshot_failed" })
      }

      const transitionProject = yield* projects.create({ name: "swap", rootPath: transitionRepo, setupScript: null })
      const transitionPipeline = yield* pipelines.create({
        projectId: transitionProject.id,
        name: "File dir swap",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          { id: "g1", kind: "gate", name: "Swap", command: "swap-file-dir", timeoutSeconds: 30, onFail: "fail" },
          {
            id: "p1",
            kind: "proof",
            name: "Proof",
            requirePassingGates: true,
            requireDiff: true,
            requireArtifact: false,
            maxChangedFiles: 10,
            captureCommand: "git diff --stat",
          },
          { id: "c1", kind: "checkpoint", name: "Sign off", prompt: "Ok?", policy: "if_flagged" },
        ],
      })

      const run3 = yield* pipelines.startRun(transitionPipeline.id, "")
      const done3 = yield* waitUntilRun(run3.id, (run) => run.status === "completed")
      const changedPaths = done3.proof?.diff.files.map((file) => `${file.status}:${file.path}`).toSorted()
      expect(changedPaths).toEqual(["added:config", "added:item/new.json", "deleted:config/old.json", "deleted:item"])
    }).pipe(Effect.provide(layer))
  })

  it.live(
    "preserves first-record BOM and literal replacement-char filenames and submodules with trailing spaces",
    () => {
      const repo = makeGitRepo()
      const bomFirstRepo = makeTempDir("hinacode-pipeline-bom-first-")
      execFileSync("git", ["init", "-q", "-b", "main", bomFirstRepo])
      writeFileSync(join(bomFirstRepo, "\uFEFFonly.ts"), "export const bom = 0\n")
      execFileSync("git", ["-C", bomFirstRepo, "add", "."])
      execFileSync("git", [
        "-C",
        bomFirstRepo,
        "-c",
        "user.name=tester",
        "-c",
        "user.email=tester@example.com",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "bom first record",
      ])
      const subSource = makeGitRepo()
      const dataDir = makeTempDir("hinacode-pipeline-bom-submodule-")
      const pushes: Array<PushEvent> = []

      execFileSync("git", [
        "-C",
        repo,
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        "-q",
        subSource,
        "vendor/component ",
      ])
      execFileSync("git", [
        "-C",
        repo,
        "-c",
        "user.name=tester",
        "-c",
        "user.email=tester@example.com",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "add trailing-space submodule",
      ])

      const layer = makePipelineReplayLayer({
        dataDir,
        pushes,
        onGate: (request) =>
          Effect.sync(() => {
            if (request.command === "edit-bom-first") {
              writeFileSync(join(request.cwd, "\uFEFFonly.ts"), "export const bom = 1\n")
            }
            if (request.command === "add-unicode-files") {
              writeFileSync(join(request.cwd, "\uFEFF00-bom.ts"), "export const bom = 1\n")
              writeFileSync(join(request.cwd, "literal-\uFFFD.ts"), "export const rep = 2\n")
            }
            return { exitCode: 0, output: "ok", durationMs: 4, timedOut: false }
          }),
      })

      return Effect.gen(function* () {
        const projects = yield* Projects
        const pipelines = yield* Pipelines

        const bomProject = yield* projects.create({ name: "bom-first", rootPath: bomFirstRepo, setupScript: null })
        const bomPipeline = yield* pipelines.create({
          projectId: bomProject.id,
          name: "First-record BOM",
          description: "",
          workspace: "local",
          provider: "claude",
          model: "claude-sonnet-5-5",
          effort: null,
          stages: [
            {
              id: "g0",
              kind: "gate",
              name: "Edit BOM file",
              command: "edit-bom-first",
              timeoutSeconds: 30,
              onFail: "fail",
            },
            {
              id: "p0",
              kind: "proof",
              name: "Proof",
              requirePassingGates: true,
              requireDiff: true,
              requireArtifact: false,
              maxChangedFiles: 5,
              captureCommand: "git diff --stat",
            },
            { id: "c0", kind: "checkpoint", name: "Sign off", prompt: "Ok?", policy: "if_flagged" },
          ],
        })
        const bomStarted = yield* pipelines.startRun(bomPipeline.id, "")
        const bomDone = yield* waitUntilRun(bomStarted.id, (run) => run.status === "completed")
        expect(bomDone.proof?.diff.files.map((file) => file.path)).toEqual(["\uFEFFonly.ts"])

        const project = yield* projects.create({ name: "unicode-sub", rootPath: repo, setupScript: null })
        const pipeline = yield* pipelines.create({
          projectId: project.id,
          name: "BOM and submodule",
          description: "",
          workspace: "local",
          provider: "claude",
          model: "claude-sonnet-5-5",
          effort: null,
          stages: [
            {
              id: "g1",
              kind: "gate",
              name: "Create unicode files",
              command: "add-unicode-files",
              timeoutSeconds: 30,
              onFail: "fail",
            },
            {
              id: "p1",
              kind: "proof",
              name: "Proof",
              requirePassingGates: true,
              requireDiff: true,
              requireArtifact: false,
              maxChangedFiles: 5,
              captureCommand: "git diff --stat",
            },
            { id: "c1", kind: "checkpoint", name: "Sign off", prompt: "Ok?", policy: "if_flagged" },
          ],
        })

        const started = yield* pipelines.startRun(pipeline.id, "")
        const done = yield* waitUntilRun(started.id, (run) => run.status === "completed")
        const changed = done.proof?.diff.files.map((file) => file.path).toSorted()
        expect(changed).toEqual(["literal-\uFFFD.ts", "\uFEFF00-bom.ts"])
      }).pipe(Effect.provide(layer))
    },
  )

  it.live(
    "closes open stage rows on cancellation, recovers waiting_limit deadlines via Pipelines, and allows post-run AgentRunner auto-resume",
    () => {
      const repo = makeGitRepo()
      const cancelDir = makeTempDir("hinacode-pipeline-cancel-elapsed-")
      const cancelDb = join(cancelDir, "hinacode.sqlite")
      const futureDir = makeTempDir("hinacode-pipeline-future-limit-")
      const futureDb = join(futureDir, "hinacode.sqlite")

      const gateStarted = Deferred.makeUnsafe<void>()
      const gateRelease = Deferred.makeUnsafe<void>()
      const elapsedPrompts: Array<string> = []
      const futurePrompts: Array<string> = []

      const firstElapsedLayer = makePipelineReplayLayer({
        dataDir: cancelDir,
        dbPath: cancelDb,
        pushes: [],
        turns: [
          () =>
            Effect.succeed([
              {
                type: "turn_limited" as const,
                limit: {
                  kind: "usage" as const,
                  message: "Quota hit with elapsed deadline",
                  reset: { at: "2020-01-01T00:00:00.000Z", autoResume: true },
                },
              },
            ]),
        ],
        onGate: (request) =>
          request.command === "hold-gate"
            ? Effect.gen(function* () {
                yield* Deferred.succeed(gateStarted, undefined)
                yield* Deferred.await(gateRelease)
                return { exitCode: 0, output: "done", durationMs: 10, timedOut: false }
              })
            : Effect.succeed({ exitCode: 0, output: "ok", durationMs: 4, timedOut: false }),
      })

      const secondElapsedLayer = makePipelineReplayLayer({
        dataDir: cancelDir,
        dbPath: cancelDb,
        pushes: [],
        turns: [
          (input) =>
            Effect.sync(() => {
              elapsedPrompts.push(input.prompt)
              writeFileSync(join(input.cwd, "app.ts"), "export const answer = 42\n")
              return [{ type: "turn_completed" }]
            }),
          (input) =>
            Effect.sync(() => {
              elapsedPrompts.push(input.prompt)
              return [
                {
                  type: "turn_limited" as const,
                  limit: {
                    kind: "usage" as const,
                    message: "Follow-up limit",
                    reset: { at: "2020-01-01T00:00:00.000Z", autoResume: true },
                  },
                },
              ]
            }),
          (input) =>
            Effect.sync(() => {
              elapsedPrompts.push(input.prompt)
              return [{ type: "turn_completed" }]
            }),
        ],
        onTurn: (input) =>
          Effect.sync(() => {
            elapsedPrompts.push(input.prompt)
            return [{ type: "turn_completed" }]
          }),
      })

      const firstFutureLayer = makePipelineReplayLayer({
        dataDir: futureDir,
        dbPath: futureDb,
        pushes: [],
        turns: [
          () =>
            Clock.currentTimeMillis.pipe(
              Effect.map((now) => [
                {
                  type: "turn_limited" as const,
                  limit: {
                    kind: "usage" as const,
                    message: "Quota hit with future deadline",
                    reset: { at: new Date(now - resumeGraceMs + 2000).toISOString(), autoResume: true },
                  },
                },
              ]),
            ),
          () =>
            Clock.currentTimeMillis.pipe(
              Effect.map((now) => [
                {
                  type: "turn_limited" as const,
                  limit: {
                    kind: "usage" as const,
                    message: "Quota hit before cancel",
                    reset: { at: new Date(now - resumeGraceMs + 2000).toISOString(), autoResume: true },
                  },
                },
              ]),
            ),
        ],
      })

      const secondFutureLayer = makePipelineReplayLayer({
        dataDir: futureDir,
        dbPath: futureDb,
        pushes: [],
        turns: [
          (input) =>
            Effect.sync(() => {
              futurePrompts.push(input.prompt)
              writeFileSync(join(input.cwd, "app.ts"), "export const answer = 43\n")
              return [{ type: "turn_completed" }]
            }),
        ],
        onTurn: (input) =>
          Effect.sync(() => {
            futurePrompts.push(input.prompt)
            return [{ type: "turn_completed" }]
          }),
      })

      return Effect.gen(function* () {
        const { elapsedRunId } = yield* Effect.scoped(
          Effect.gen(function* () {
            const projects = yield* Projects
            const pipelines = yield* Pipelines
            const threads = yield* Threads
            const project = yield* projects.create({ name: "cancel-limit", rootPath: repo, setupScript: null })

            const cancelPipeline = yield* pipelines.create({
              projectId: project.id,
              name: "Cancel active gate",
              description: "",
              workspace: "local",
              provider: "claude",
              model: "claude-sonnet-5-5",
              effort: null,
              stages: [
                { id: "g1", kind: "gate", name: "Slow gate", command: "hold-gate", timeoutSeconds: 30, onFail: "fail" },
              ],
            })

            const running = yield* pipelines.startRun(cancelPipeline.id, "")
            yield* Deferred.await(gateStarted)
            const cancelled = yield* pipelines.cancelRun(running.id)
            yield* Deferred.succeed(gateRelease, undefined)
            expect(cancelled.status).toBe("cancelled")
            expect(cancelled.stages.some((stage) => stage.status === "running")).toBe(false)
            expect(cancelled.stages[0]?.status).toBe("skipped")

            const limitPipeline = yield* pipelines.create({
              projectId: project.id,
              name: "Elapsed limit recovery",
              description: "",
              workspace: "local",
              provider: "claude",
              model: "claude-sonnet-5-5",
              effort: null,
              stages: [
                {
                  id: "a1",
                  kind: "agent",
                  name: "Edit",
                  objective: "Edit app.ts",
                  doNot: "",
                  verifyHint: "",
                  provider: null,
                  model: null,
                  effort: null,
                },
              ],
            })

            const elapsedStart = yield* pipelines.startRun(limitPipeline.id, "recover elapsed limit")
            const elapsedWaiting = yield* waitUntilRun(elapsedStart.id, (run) => run.status === "waiting_limit")
            const limitedThread = yield* threads.get(elapsedWaiting.threadId!)
            expect(limitedThread.usageLimit?.reset?.autoResume).toBe(false)
            return { elapsedRunId: elapsedWaiting.id }
          }).pipe(Effect.provide(firstElapsedLayer)),
        )

        yield* Effect.scoped(
          Effect.gen(function* () {
            const runner = yield* AgentRunner
            const threads = yield* Threads
            const elapsedDone = yield* waitUntilRun(elapsedRunId, (run) => run.status === "completed", 160)
            expect(elapsedDone.stages[0]?.status).toBe("passed")
            expect(elapsedPrompts).toHaveLength(1)
            expect(elapsedPrompts[0]?.endsWith("Continue from where you hit the usage limit.")).toBe(true)

            yield* runner.send(elapsedDone.threadId!, "Follow up after pipeline", [])
            for (let poll = 0; poll < 160; poll += 1) {
              const current = yield* threads.get(elapsedDone.threadId!)
              if (current.status === "idle" && elapsedPrompts.length >= 3) break
              yield* Effect.sleep("25 millis")
            }
            const afterFollowUp = yield* threads.get(elapsedDone.threadId!)
            expect(afterFollowUp.status).toBe("idle")
            expect(elapsedPrompts).toHaveLength(3)
            expect(elapsedPrompts[1]?.endsWith("Follow up after pipeline")).toBe(true)
            expect(elapsedPrompts[2]?.endsWith("Follow up after pipeline")).toBe(true)
          }).pipe(Effect.provide(secondElapsedLayer)),
        )

        const { futureRunId } = yield* Effect.scoped(
          Effect.gen(function* () {
            const projects = yield* Projects
            const pipelines = yield* Pipelines
            const threads = yield* Threads
            const runner = yield* AgentRunner
            const project = yield* projects.create({ name: "future-limit", rootPath: repo, setupScript: null })
            const limitPipeline = yield* pipelines.create({
              projectId: project.id,
              name: "Future limit recovery",
              description: "",
              workspace: "local",
              provider: "claude",
              model: "claude-sonnet-5-5",
              effort: null,
              stages: [
                {
                  id: "a1",
                  kind: "agent",
                  name: "Edit",
                  objective: "Edit app.ts",
                  doNot: "",
                  verifyHint: "",
                  provider: null,
                  model: null,
                  effort: null,
                },
              ],
            })
            const futureStart = yield* pipelines.startRun(limitPipeline.id, "recover future limit")
            const futureWaiting = yield* waitUntilRun(futureStart.id, (run) => run.status === "waiting_limit")
            const limitedThread = yield* threads.get(futureWaiting.threadId!)
            expect(limitedThread.usageLimit?.reset?.autoResume).toBe(false)
            const activeResumeAttempt = yield* Effect.exit(runner.resumeAtReset(futureWaiting.threadId!, true))
            expect(Exit.isFailure(activeResumeAttempt)).toBe(true)

            const cancelledStart = yield* pipelines.startRun(limitPipeline.id, "cancel while limited")
            const cancelledWaiting = yield* waitUntilRun(cancelledStart.id, (run) => run.status === "waiting_limit")
            yield* pipelines.cancelRun(cancelledWaiting.id)
            const cancelledThread = yield* threads.get(cancelledWaiting.threadId!)
            expect(cancelledThread.usageLimit?.reset).toBeNull()
            const cancelledResumeAttempt = yield* Effect.exit(runner.resumeAtReset(cancelledWaiting.threadId!, true))
            expect(Exit.isFailure(cancelledResumeAttempt)).toBe(true)

            return { futureRunId: futureWaiting.id }
          }).pipe(Effect.provide(firstFutureLayer)),
        )

        const futureDone = yield* Effect.scoped(
          Effect.gen(function* () {
            const pipelines = yield* Pipelines
            const onBoot = yield* pipelines.getRun(futureRunId)
            expect(onBoot.status).toBe("waiting_limit")
            expect(futurePrompts).toHaveLength(0)
            yield* Effect.sleep("150 millis")
            const stillWaiting = yield* pipelines.getRun(futureRunId)
            expect(stillWaiting.status).toBe("waiting_limit")
            expect(futurePrompts).toHaveLength(0)
            return yield* waitUntilRun(futureRunId, (run) => run.status === "completed", 200)
          }).pipe(Effect.provide(secondFutureLayer)),
        )
        expect(futureDone.status).toBe("completed")
        expect(futureDone.stages[0]?.status).toBe("passed")
        expect(futurePrompts).toHaveLength(1)
        expect(futurePrompts[0]?.endsWith("Continue from where you hit the usage limit.")).toBe(true)
      })
    },
  )

  it.live("never auto-approves an if_flagged checkpoint when gate or proof stages were omitted", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-missing-evidence-")
    const pushes: Array<PushEvent> = []
    let version = 1

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes,
      onTurn: (input) =>
        Effect.sync(() => {
          version += 1
          writeFileSync(join(input.cwd, "app.ts"), `export const v = ${version}\n`)
          return [{ type: "text_delta", text: "Updated app.ts." }, { type: "turn_completed" }]
        }),
      onGate: (request) =>
        Effect.sync(() => {
          writeFileSync(join(request.cwd, "generated.ts"), "export const extra = true\n")
          return { exitCode: 0, output: "Generated file", durationMs: 5, timedOut: false }
        }),
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const project = yield* projects.create({ name: "no-gate-proof", rootPath: repo, setupScript: null })

      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Unverified agent edit",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "a1",
            kind: "agent",
            name: "Edit",
            objective: "Edit app.ts",
            doNot: "",
            verifyHint: "",
            provider: null,
            model: null,
            effort: null,
          },
          { id: "c1", kind: "checkpoint", name: "Sign off", prompt: "Verify", policy: "if_flagged" },
        ],
      })

      const started = yield* pipelines.startRun(pipeline.id, "update")
      const paused = yield* waitUntilRun(started.id, (run) => run.status === "awaiting_decision")
      expect(paused.flagged).toBe(true)
      expect(paused.flagReasons).toContainEqual({ code: "no_fresh_passing_gate" })
      expect(paused.flagReasons).toContainEqual({ code: "no_clean_proof_bundle" })

      const gateAfterProof = yield* pipelines.create({
        projectId: project.id,
        name: "Gate after proof",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "a1",
            kind: "agent",
            name: "Edit",
            objective: "Edit app.ts",
            doNot: "",
            verifyHint: "",
            provider: null,
            model: null,
            effort: null,
          },
          {
            id: "p1",
            kind: "proof",
            name: "Early proof",
            requirePassingGates: false,
            requireDiff: true,
            requireArtifact: false,
            maxChangedFiles: 1,
            captureCommand: null,
          },
          { id: "g1", kind: "gate", name: "Post-proof gate", command: "ok", timeoutSeconds: 30, onFail: "fail" },
          { id: "c1", kind: "checkpoint", name: "Sign off", prompt: "Verify", policy: "if_flagged" },
        ],
      })

      const started2 = yield* pipelines.startRun(gateAfterProof.id, "update")
      const paused2 = yield* waitUntilRun(started2.id, (run) => run.status === "awaiting_decision")
      expect(paused2.flagged).toBe(true)
      expect(paused2.flagReasons).toContainEqual({ code: "no_clean_proof_bundle" })
    }).pipe(Effect.provide(layer))
  })

  it.live(
    "fails on late turn failure and recovers cleanly when a newer limit or account clear happens during waiting_limit",
    () => {
      const repo = makeGitRepo()
      const dataDir = makeTempDir("hinacode-pipeline-limit-edge-")
      const pushes: Array<PushEvent> = []
      const observedPrompts: Array<string> = []
      let clearLimitHit = false

      const layer = makePipelineReplayLayer({
        dataDir,
        pushes,
        onTurn: (input) =>
          Effect.gen(function* () {
            observedPrompts.push(input.prompt)
            if (input.prompt.endsWith("Continue from where you hit the usage limit.")) {
              return [{ type: "text_delta", text: "Completed." }, { type: "turn_completed" }]
            }
            if (input.prompt.includes("late-failure-case")) {
              return [
                { type: "text_delta", text: "Almost done" },
                { type: "turn_completed" },
                { type: "turn_failed", message: "Provider crashed right after turn_completed" },
              ]
            }
            if (input.prompt.includes("newer-limit-case")) {
              const now = yield* Clock.currentTimeMillis
              return [
                {
                  type: "turn_limited",
                  limit: {
                    kind: "usage",
                    message: "Initial limit",
                    reset: { at: new Date(now - resumeGraceMs + 800).toISOString(), autoResume: true },
                  },
                },
              ]
            }
            if (input.prompt === "try again now") {
              const now = yield* Clock.currentTimeMillis
              return [
                {
                  type: "turn_limited",
                  limit: {
                    kind: "usage",
                    message: "Newer limit",
                    reset: { at: new Date(now - resumeGraceMs + 1400).toISOString(), autoResume: true },
                  },
                },
              ]
            }
            if (input.prompt.includes("account-clear-case") && !clearLimitHit) {
              clearLimitHit = true
              const now = yield* Clock.currentTimeMillis
              return [
                {
                  type: "turn_limited",
                  limit: {
                    kind: "usage",
                    message: "Limit before account switch",
                    reset: { at: new Date(now - resumeGraceMs + 800).toISOString(), autoResume: true },
                  },
                },
              ]
            }
            return [{ type: "text_delta", text: "Completed." }, { type: "turn_completed" }]
          }),
      })

      return Effect.gen(function* () {
        const projects = yield* Projects
        const pipelines = yield* Pipelines
        const threads = yield* Threads
        const runner = yield* AgentRunner
        const project = yield* projects.create({ name: "limit-edges", rootPath: repo, setupScript: null })
        const pipeline = yield* pipelines.create({
          projectId: project.id,
          name: "Agent only",
          description: "",
          workspace: "local",
          provider: "claude",
          model: "claude-sonnet-5-5",
          effort: null,
          stages: [
            {
              id: "a1",
              kind: "agent",
              name: "Implement",
              objective: "Complete task",
              doNot: "",
              verifyHint: "",
              provider: null,
              model: null,
              effort: null,
            },
          ],
        })

        const lateRun = yield* pipelines.startRun(pipeline.id, "late-failure-case")
        const lateFailed = yield* waitUntilRun(lateRun.id, (run) => run.status === "failed")
        expect(lateFailed.stages[0]?.status).toBe("failed")

        const newerLimitRun = yield* pipelines.startRun(pipeline.id, "newer-limit-case")
        const newerWaiting = yield* waitUntilRun(newerLimitRun.id, (run) => run.status === "waiting_limit")
        yield* Effect.sleep("150 millis")
        yield* runner.send(newerWaiting.threadId!, "try again now", [])
        yield* runner.turnEnded(newerWaiting.threadId!)
        const newerCompleted = yield* waitUntilRun(newerLimitRun.id, (run) => run.status === "completed", 200)
        expect(newerCompleted.stages[0]?.status).toBe("passed")
        expect(observedPrompts.at(-1)?.endsWith("Continue from where you hit the usage limit.")).toBe(true)

        const clearRun = yield* pipelines.startRun(pipeline.id, "account-clear-case")
        const clearWaiting = yield* waitUntilRun(clearRun.id, (run) => run.status === "waiting_limit")
        yield* Effect.sleep("150 millis")
        yield* threads.update({ id: clearWaiting.threadId!, status: "idle" })
        const clearCompleted = yield* waitUntilRun(clearRun.id, (run) => run.status === "completed", 200)
        expect(clearCompleted.stages[0]?.status).toBe("passed")
        expect(observedPrompts.filter((prompt) => prompt.includes("account-clear-case"))).toHaveLength(2)
      }).pipe(Effect.provide(layer))
    },
  )

  it.live(
    "preserves user Stop and failed turns across restart, adopts running untagged turns on Resume, and claims waiting_limit before continuing interrupted turns",
    () => {
      const repo = makeGitRepo()
      const dataDir = makeTempDir("hinacode-pipeline-restart-limit-")
      const dbPath = join(dataDir, "hinacode.sqlite")
      const pushes: Array<PushEvent> = []
      const restartPrompts: Array<string> = []

      return Effect.gen(function* () {
        const stopTurnStarted = Deferred.makeUnsafe<void>()
        const stopTurnGate = Deferred.makeUnsafe<void>()
        const untaggedStarted = Deferred.makeUnsafe<void>()
        const untaggedRelease = Deferred.makeUnsafe<void>()
        const firstSessionPrompts: Array<string> = []

        const phase1Layer = makePipelineReplayLayer({
          dataDir,
          dbPath,
          pushes,
          onTurn: (input) =>
            Effect.gen(function* () {
              firstSessionPrompts.push(input.prompt)
              if (input.prompt.endsWith("user-stop-turn")) {
                yield* Deferred.succeed(stopTurnStarted, undefined)
                yield* Deferred.await(stopTurnGate)
                return [{ type: "text_delta", text: "Should be stopped" }, { type: "turn_completed" }]
              }
              if (input.prompt.endsWith("user-fail-turn")) {
                return [{ type: "turn_failed", message: "User follow-up failed" }]
              }
              if (input.prompt.endsWith("user-untagged-turn")) {
                yield* Deferred.succeed(untaggedStarted, undefined)
                yield* Deferred.await(untaggedRelease)
                return [{ type: "text_delta", text: "Finished untagged turn" }, { type: "turn_completed" }]
              }
              if (input.prompt.includes("stop-before-restart") || input.prompt.includes("fail-before-restart")) {
                const now = yield* Clock.currentTimeMillis
                return [
                  {
                    type: "turn_limited",
                    limit: {
                      kind: "usage",
                      message: "Long limit",
                      reset: { at: new Date(now + 3_600_000).toISOString(), autoResume: true },
                    },
                  },
                ]
              }
              if (input.prompt.includes("resume-during-untagged") || input.prompt.includes("interrupted-on-restart")) {
                return [
                  {
                    type: "turn_limited",
                    limit: { kind: "usage", message: "Manual limit", reset: null },
                  },
                ]
              }
              return [{ type: "text_delta", text: "Done." }, { type: "turn_completed" }]
            }),
        })

        const ids = yield* Effect.gen(function* () {
          const projects = yield* Projects
          const pipelines = yield* Pipelines
          const threads = yield* Threads
          const runner = yield* AgentRunner
          const sql = yield* SqlClient.SqlClient

          const project = yield* projects.create({ name: "restart-edges", rootPath: repo, setupScript: null })
          const pipeline = yield* pipelines.create({
            projectId: project.id,
            name: "Agent only",
            description: "",
            workspace: "local",
            provider: "claude",
            model: "claude-sonnet-5-5",
            effort: null,
            stages: [
              {
                id: "a1",
                kind: "agent",
                name: "Implement",
                objective: "Complete task",
                doNot: "",
                verifyHint: "",
                provider: null,
                model: null,
                effort: null,
              },
            ],
          })

          const stopRun = yield* pipelines.startRun(pipeline.id, "stop-before-restart")
          const stopWaiting = yield* waitUntilRun(stopRun.id, (run) => run.status === "waiting_limit")
          yield* runner.send(stopWaiting.threadId!, "user-stop-turn", [])
          yield* Deferred.await(stopTurnStarted)
          yield* runner.stop(stopWaiting.threadId!)
          yield* runner.turnEnded(stopWaiting.threadId!)
          const stoppedThread = yield* threads.get(stopWaiting.threadId!)
          expect(stoppedThread.status).toBe("idle")
          expect(stoppedThread.lastStop?.reason).toBe("stopped")

          const failRun = yield* pipelines.startRun(pipeline.id, "fail-before-restart")
          const failWaiting = yield* waitUntilRun(failRun.id, (run) => run.status === "waiting_limit")
          yield* runner.send(failWaiting.threadId!, "user-fail-turn", [])
          yield* runner.turnEnded(failWaiting.threadId!)
          const failedThread = yield* threads.get(failWaiting.threadId!)
          expect(failedThread.status).toBe("idle")
          expect(failedThread.lastStop?.reason).toBe("failed")

          const resumeRun = yield* pipelines.startRun(pipeline.id, "resume-during-untagged")
          const resumeWaiting = yield* waitUntilRun(resumeRun.id, (run) => run.status === "waiting_limit")
          yield* threads.update({ id: resumeWaiting.threadId!, status: "idle" })
          yield* runner.send(resumeWaiting.threadId!, "user-untagged-turn", [])
          yield* Deferred.await(untaggedStarted)
          const promptsBeforeResume = firstSessionPrompts.length
          yield* pipelines.resumeRun(resumeRun.id)
          yield* Effect.sleep("50 millis")
          yield* Deferred.succeed(untaggedRelease, undefined)
          const resumeDone = yield* waitUntilRun(resumeRun.id, (run) => run.status === "completed")
          expect(resumeDone.stages[0]?.status).toBe("passed")
          expect(firstSessionPrompts).toHaveLength(promptsBeforeResume)

          const interruptedRun = yield* pipelines.startRun(pipeline.id, "interrupted-on-restart")
          const interruptedWaiting = yield* waitUntilRun(interruptedRun.id, (run) => run.status === "waiting_limit")
          yield* sql`UPDATE thread SET status = 'interrupted' WHERE id = ${interruptedWaiting.threadId!}`

          return {
            stopRunId: stopRun.id,
            failRunId: failRun.id,
            interruptedRunId: interruptedRun.id,
          }
        }).pipe(Effect.provide(phase1Layer))

        const restartPushes: Array<PushEvent> = []
        const phase2Layer = makePipelineReplayLayer({
          dataDir,
          dbPath,
          pushes: restartPushes,
          onTurn: (input) =>
            Effect.sync(() => {
              restartPrompts.push(input.prompt)
              return [{ type: "text_delta", text: "Continued after interrupt." }, { type: "turn_completed" }]
            }),
        })

        yield* Effect.gen(function* () {
          const stopFinal = yield* waitUntilRun(ids.stopRunId, (run) => run.status === "failed")
          expect(stopFinal.error).toEqual({ code: "stage_failed", summary: { code: "agent_stopped" } })
          expect(stopFinal.stages[0]?.status).toBe("failed")

          const failFinal = yield* waitUntilRun(ids.failRunId, (run) => run.status === "failed")
          expect(failFinal.error).toEqual({ code: "stage_failed", summary: { code: "agent_failed" } })
          expect(failFinal.stages[0]?.status).toBe("failed")

          const interruptedFinal = yield* waitUntilRun(ids.interruptedRunId, (run) => run.status === "completed")
          expect(interruptedFinal.stages[0]?.status).toBe("passed")

          for (let i = 0; i < 40; i += 1) {
            if (
              restartPushes.some(
                (event) =>
                  event.type === "pipeline.run" &&
                  event.run.id === ids.interruptedRunId &&
                  event.run.status === "completed",
              )
            ) {
              break
            }
            yield* Effect.sleep("10 millis")
          }
          const interruptedStatuses = restartPushes.flatMap((event) =>
            event.type === "pipeline.run" && event.run.id === ids.interruptedRunId ? [event.run.status] : [],
          )
          expect(interruptedStatuses[0]).toBe("running")
          expect(interruptedStatuses.at(-1)).toBe("completed")
          expect(restartPrompts).toHaveLength(1)
        }).pipe(Effect.provide(phase2Layer))
      })
    },
  )

  it.live(
    "does not re-run a stopped or failed running stage after restart and skips re-prompting on Resume after a completed follow-up",
    () => {
      const repo = makeGitRepo()
      const dataDir = makeTempDir("hinacode-pipeline-running-stop-restart-")
      const dbPath = join(dataDir, "hinacode.sqlite")
      const pushes: Array<PushEvent> = []

      return Effect.gen(function* () {
        const stopStarted = Deferred.makeUnsafe<void>()
        const stopGate = Deferred.makeUnsafe<void>()
        const crashStarted = Deferred.makeUnsafe<void>()
        const crashGate = Deferred.makeUnsafe<void>()
        const phase1Prompts: Array<string> = []

        const phase1Layer = makePipelineReplayLayer({
          dataDir,
          dbPath,
          pushes,
          onTurn: (input) =>
            Effect.gen(function* () {
              phase1Prompts.push(input.prompt)
              if (input.prompt.endsWith("finished-followup")) {
                return [{ type: "text_delta", text: "Follow-up finished." }, { type: "turn_completed" }]
              }
              if (input.prompt.includes("running-stop-quit")) {
                yield* Deferred.succeed(stopStarted, undefined)
                yield* Deferred.await(stopGate)
                return [{ type: "text_delta", text: "Should stop." }, { type: "turn_completed" }]
              }
              if (input.prompt.includes("running-stop-crash")) {
                yield* Deferred.succeed(crashStarted, undefined)
                yield* Deferred.await(crashGate)
                return [{ type: "text_delta", text: "Should crash." }, { type: "turn_completed" }]
              }
              if (input.prompt.includes("running-fail-restart")) {
                return [{ type: "turn_failed", message: "Stage failed" }]
              }
              if (input.prompt.includes("resume-after-finished")) {
                return [{ type: "turn_limited", limit: { kind: "usage", message: "Manual limit", reset: null } }]
              }
              return [{ type: "text_delta", text: "Done." }, { type: "turn_completed" }]
            }),
        })

        const ids = yield* Effect.gen(function* () {
          const projects = yield* Projects
          const pipelines = yield* Pipelines
          const threads = yield* Threads
          const runner = yield* AgentRunner
          const sql = yield* SqlClient.SqlClient

          const project = yield* projects.create({ name: "running-stop-edges", rootPath: repo, setupScript: null })
          const pipeline = yield* pipelines.create({
            projectId: project.id,
            name: "Agent only",
            description: "",
            workspace: "local",
            provider: "claude",
            model: "claude-sonnet-5-5",
            effort: null,
            stages: [
              {
                id: "a1",
                kind: "agent",
                name: "Implement",
                objective: "Complete task",
                doNot: "",
                verifyHint: "",
                provider: null,
                model: null,
                effort: null,
              },
            ],
          })

          const resumeRun = yield* pipelines.startRun(pipeline.id, "resume-after-finished")
          const resumeWaiting = yield* waitUntilRun(resumeRun.id, (run) => run.status === "waiting_limit")
          yield* runner.send(resumeWaiting.threadId!, "finished-followup", [])
          yield* runner.turnEnded(resumeWaiting.threadId!)
          const promptsBeforeResume = phase1Prompts.length
          yield* pipelines.resumeRun(resumeRun.id)
          const resumeDone = yield* waitUntilRun(resumeRun.id, (run) => run.status === "completed")
          expect(resumeDone.stages[0]?.status).toBe("passed")
          expect(phase1Prompts).toHaveLength(promptsBeforeResume)

          const quitRun = yield* pipelines.startRun(pipeline.id, "running-stop-quit")
          yield* Deferred.await(stopStarted)
          const quitLive = yield* pipelines.getRun(quitRun.id)
          yield* runner.stop(quitLive.threadId!)
          const quitFailed = yield* waitUntilRun(quitRun.id, (run) => run.status === "failed")
          expect(quitFailed.error).toEqual({ code: "stage_failed", summary: { code: "agent_stopped" } })
          yield* sql`UPDATE pipeline_run SET status = 'running', error = NULL, finished_at = NULL WHERE id = ${quitRun.id}`
          yield* sql`UPDATE pipeline_stage_run SET status = 'running', finished_at = NULL WHERE run_id = ${quitRun.id}`

          const crashRun = yield* pipelines.startRun(pipeline.id, "running-stop-crash")
          yield* Deferred.await(crashStarted)
          const crashLive = yield* pipelines.getRun(crashRun.id)
          yield* runner.stop(crashLive.threadId!)
          yield* waitUntilRun(crashRun.id, (run) => run.status === "failed")
          yield* sql`UPDATE thread SET status = 'running' WHERE id = ${crashLive.threadId!}`
          yield* sql`UPDATE pipeline_run SET status = 'running', error = NULL, finished_at = NULL WHERE id = ${crashRun.id}`
          yield* sql`UPDATE pipeline_stage_run SET status = 'running', finished_at = NULL WHERE run_id = ${crashRun.id}`

          const failRun = yield* pipelines.startRun(pipeline.id, "running-fail-restart")
          const failDone = yield* waitUntilRun(failRun.id, (run) => run.status === "failed")
          expect((yield* threads.get(failDone.threadId!)).lastStop?.reason).toBe("failed")
          yield* sql`UPDATE pipeline_run SET status = 'running', error = NULL, finished_at = NULL WHERE id = ${failRun.id}`
          yield* sql`UPDATE pipeline_stage_run SET status = 'running', finished_at = NULL WHERE run_id = ${failRun.id}`

          return { quitRunId: quitRun.id, crashRunId: crashRun.id, failRunId: failRun.id }
        }).pipe(Effect.provide(phase1Layer))

        const restartPrompts: Array<string> = []
        const phase2Layer = makePipelineReplayLayer({
          dataDir,
          dbPath,
          pushes: [],
          onTurn: (input) =>
            Effect.sync(() => {
              restartPrompts.push(input.prompt)
              return [{ type: "text_delta", text: "Should never run." }, { type: "turn_completed" }]
            }),
        })

        yield* Effect.gen(function* () {
          const quitFinal = yield* waitUntilRun(ids.quitRunId, (run) => run.status === "failed")
          expect(quitFinal.error).toEqual({ code: "stage_failed", summary: { code: "agent_stopped" } })
          expect(quitFinal.stages[0]?.status).toBe("failed")

          const crashFinal = yield* waitUntilRun(ids.crashRunId, (run) => run.status === "failed")
          expect(crashFinal.error).toEqual({ code: "stage_failed", summary: { code: "agent_stopped" } })
          expect(crashFinal.stages[0]?.status).toBe("failed")

          const failFinal = yield* waitUntilRun(ids.failRunId, (run) => run.status === "failed")
          expect(failFinal.error).toEqual({ code: "stage_failed", summary: { code: "agent_failed" } })
          expect(failFinal.stages[0]?.status).toBe("failed")

          expect(restartPrompts).toHaveLength(0)
        }).pipe(Effect.provide(phase2Layer))
      })
    },
  )

  it.live(
    "handles directory-to-symlink replacement, keeps repo .git/objects clean, flags dirty submodules, and skips post-index-change hooks",
    () => {
      const repo = makeGitRepo()
      const subOrigin = makeGitRepo()
      const dataDir = makeTempDir("hinacode-pipeline-snapshot-hardening-")
      const pushes: Array<PushEvent> = []

      mkdirSync(join(repo, "skills"), { recursive: true })
      writeFileSync(join(repo, "skills", "guide.md"), "guide\n")
      execFileSync("git", ["-C", repo, "add", "skills/guide.md"])
      execFileSync("git", [
        "-C",
        repo,
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        "-q",
        subOrigin,
        "vendor/sub",
      ])
      execFileSync("git", [
        "-C",
        repo,
        "-c",
        "user.name=tester",
        "-c",
        "user.email=tester@example.com",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "add skills and submodule",
      ])

      const hookMarker = join(dataDir, "post-index-change-ran")
      const hookPath = join(repo, ".git", "hooks", "post-index-change")
      writeFileSync(hookPath, `#!/bin/sh\necho ran > "${hookMarker}"\n`)
      chmodSync(hookPath, 0o755)

      const countLooseObjects = () => {
        const objectsDir = join(repo, ".git", "objects")
        let count = 0
        for (const entry of readdirSync(objectsDir)) {
          if (/^[0-9a-f]{2}$/.test(entry)) {
            count += readdirSync(join(objectsDir, entry)).length
          }
        }
        return count
      }
      const objectsBefore = countLooseObjects()

      const layer = makePipelineReplayLayer({
        dataDir,
        pushes,
        onGate: (request) =>
          Effect.sync(() => {
            if (request.command === "symlink-replacement") {
              mkdirSync(join(request.cwd, ".agents", "skills"), { recursive: true })
              writeFileSync(join(request.cwd, ".agents", "skills", "guide.md"), "moved guide\n")
              rmSync(join(request.cwd, "skills"), { recursive: true, force: true })
              symlinkSync(".agents/skills", join(request.cwd, "skills"))
            }
            if (request.command === "dirty-submodule") {
              writeFileSync(join(request.cwd, "app.ts"), "export const answer = 42\n")
              writeFileSync(join(request.cwd, "vendor", "sub", "app.ts"), "export const answer = 99\n")
            }
            return { exitCode: 0, output: "ok", durationMs: 5, timedOut: false }
          }),
      })

      return Effect.gen(function* () {
        const projects = yield* Projects
        const pipelines = yield* Pipelines
        const project = yield* projects.create({ name: "hardening", rootPath: repo, setupScript: null })

        const symlinkPipeline = yield* pipelines.create({
          projectId: project.id,
          name: "Snapshot symlink hardening",
          description: "",
          workspace: "local",
          provider: "claude",
          model: "claude-sonnet-5-5",
          effort: null,
          stages: [
            {
              id: "g1",
              kind: "gate",
              name: "Swap",
              command: "symlink-replacement",
              timeoutSeconds: 30,
              onFail: "fail",
            },
            {
              id: "p1",
              kind: "proof",
              name: "Proof",
              requirePassingGates: true,
              requireDiff: true,
              requireArtifact: false,
              maxChangedFiles: 10,
              captureCommand: "git diff --stat",
            },
            { id: "c1", kind: "checkpoint", name: "Sign off", prompt: "Verify", policy: "if_flagged" },
          ],
        })

        const symlinkRun = yield* pipelines.startRun(symlinkPipeline.id, "")
        const symlinkDone = yield* waitUntilRun(symlinkRun.id, (run) => run.status === "completed")
        expect(symlinkDone.flagged).toBe(false)
        expect(symlinkDone.proof?.diff.files.map((file) => file.path)).toContain("skills")
        expect(existsSync(hookMarker)).toBe(false)
        expect(countLooseObjects()).toBe(objectsBefore)
        const objectDir = join(dataDir, "pipeline-objects", symlinkRun.id)
        for (let i = 0; i < 100 && existsSync(objectDir); i += 1) {
          yield* Effect.sleep("10 millis")
        }
        expect(existsSync(objectDir)).toBe(false)

        const subPipeline = yield* pipelines.create({
          projectId: project.id,
          name: "Snapshot submodule hardening",
          description: "",
          workspace: "local",
          provider: "claude",
          model: "claude-sonnet-5-5",
          effort: null,
          stages: [
            { id: "g2", kind: "gate", name: "Edit", command: "dirty-submodule", timeoutSeconds: 30, onFail: "fail" },
            {
              id: "p2",
              kind: "proof",
              name: "Proof",
              requirePassingGates: true,
              requireDiff: true,
              requireArtifact: false,
              maxChangedFiles: 10,
              captureCommand: "git diff --stat",
            },
            { id: "c2", kind: "checkpoint", name: "Sign off", prompt: "Verify", policy: "if_flagged" },
          ],
        })

        const subRun = yield* pipelines.startRun(subPipeline.id, "")
        const subPaused = yield* waitUntilRun(subRun.id, (run) => run.status === "awaiting_decision")
        expect(subPaused.flagged).toBe(true)
        expect(subPaused.proof?.flags).toContainEqual({ code: "dirty_submodule", path: "vendor/sub" })
        expect(existsSync(hookMarker)).toBe(false)
        expect(countLooseObjects()).toBe(objectsBefore)
      }).pipe(Effect.provide(layer))
    },
  )

  it.live("terminates live GateExecutor grandchild processes on cancel (even ignoring SIGTERM) and on timeout", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-live-cancel-")
    const cancelPidFile = join(dataDir, "grandchild-cancel.pid")
    const timeoutPidFile = join(dataDir, "grandchild-timeout.pid")
    const pushes: Array<PushEvent> = []
    const layer = makePipelineReplayLayer({ dataDir, pushes })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const project = yield* projects.create({ name: "live-cancel", rootPath: repo, setupScript: null })

      const cancelPipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Live cancel SIGTERM-ignoring grandchild",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "g-cancel",
            kind: "gate",
            name: "Stubborn grandchild",
            command: `(trap '' TERM; sh -c 'echo $$ > "${cancelPidFile}.tmp" && mv "${cancelPidFile}.tmp" "${cancelPidFile}"; exec sleep 30' >/dev/null 2>&1) & wait`,
            timeoutSeconds: 60,
            onFail: "fail",
          },
        ],
      })

      const started = yield* pipelines.startRun(cancelPipeline.id, "")
      for (let i = 0; i < 100 && !existsSync(cancelPidFile); i += 1) {
        yield* Effect.sleep("25 millis")
      }
      expect(existsSync(cancelPidFile)).toBe(true)
      const cancelGrandchildPid = Number(execFileSync("cat", [cancelPidFile], { encoding: "utf8" }).trim())
      expect(Number.isInteger(cancelGrandchildPid) && cancelGrandchildPid > 0).toBe(true)

      const cancelStart = yield* Clock.currentTimeMillis
      const cancelled = yield* pipelines.cancelRun(started.id)
      const cancelMs = (yield* Clock.currentTimeMillis) - cancelStart
      expect(cancelled.status).toBe("cancelled")
      expect(cancelMs).toBeLessThan(3000)
      expect(yield* waitForDead(cancelGrandchildPid)).toBe(true)

      const timeoutPipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Live timeout background child",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "g-timeout",
            kind: "gate",
            name: "Background sleeper",
            command: `sh -c 'echo $$ > "${timeoutPidFile}.tmp" && mv "${timeoutPidFile}.tmp" "${timeoutPidFile}"; exec sleep 30' & echo ok`,
            timeoutSeconds: 1,
            onFail: "fail",
          },
        ],
      })

      const timedOutRun = yield* pipelines.startRun(timeoutPipeline.id, "")
      for (let i = 0; i < 100 && !existsSync(timeoutPidFile); i += 1) {
        yield* Effect.sleep("25 millis")
      }
      expect(existsSync(timeoutPidFile)).toBe(true)
      const timeoutGrandchildPid = Number(execFileSync("cat", [timeoutPidFile], { encoding: "utf8" }).trim())
      expect(Number.isInteger(timeoutGrandchildPid) && timeoutGrandchildPid > 0).toBe(true)

      const failed = yield* waitUntilRun(timedOutRun.id, (run) => run.status === "failed", 200)
      expect(failed.stages[0]?.exitCode).toBe(124)
      expect(yield* waitForDead(timeoutGrandchildPid)).toBe(true)
    }).pipe(Effect.provide(layer))
  })

  it.live("scopes revision notes and gate failures to the revised checkpoint and target agent", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-two-cp-")
    const prompts: Array<string> = []
    let gate1Runs = 0
    let gate3Runs = 0

    const layer = makePipelineReplayLayer({
      dataDir,
      pushes: [],
      turns: [
        (input) =>
          Effect.sync(() => {
            prompts.push(input.prompt)
            return [{ type: "text_delta", text: "Attempt 1" }, { type: "turn_completed" }]
          }),
        (input) =>
          Effect.sync(() => {
            prompts.push(input.prompt)
            return [{ type: "text_delta", text: "Attempt 2" }, { type: "turn_completed" }]
          }),
        (input) =>
          Effect.sync(() => {
            prompts.push(input.prompt)
            return [{ type: "text_delta", text: "Attempt 3" }, { type: "turn_completed" }]
          }),
        (input) =>
          Effect.sync(() => {
            prompts.push(input.prompt)
            return [{ type: "text_delta", text: "Final agent" }, { type: "turn_completed" }]
          }),
      ],
      onGate: (request) => {
        if (request.command === "gate-one") {
          gate1Runs += 1
          return gate1Runs === 2
            ? Effect.succeed({ exitCode: 1, output: "GATE_ONE_ATTEMPT_2_FAIL", durationMs: 5, timedOut: false })
            : Effect.succeed({ exitCode: 0, output: "gate-one ok", durationMs: 5, timedOut: false })
        }
        gate3Runs += 1
        return gate3Runs === 1
          ? Effect.succeed({ exitCode: 1, output: "GATE_THREE_ATTEMPT_1_FAIL", durationMs: 5, timedOut: false })
          : Effect.succeed({ exitCode: 0, output: "gate-three ok", durationMs: 5, timedOut: false })
      },
    })

    return Effect.gen(function* () {
      const projects = yield* Projects
      const pipelines = yield* Pipelines
      const project = yield* projects.create({ name: "two-cp", rootPath: repo, setupScript: null })
      const pipeline = yield* pipelines.create({
        projectId: project.id,
        name: "Two checkpoint revision scope",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "a0",
            kind: "agent",
            name: "First agent",
            objective: "Do initial work",
            doNot: "",
            verifyHint: "",
            provider: null,
            model: null,
            effort: null,
          },
          { id: "g1", kind: "gate", name: "Gate one", command: "gate-one", timeoutSeconds: 30, onFail: "checkpoint" },
          { id: "cp2", kind: "checkpoint", name: "First checkpoint", prompt: "Check 1", policy: "always" },
          {
            id: "g3",
            kind: "gate",
            name: "Gate three",
            command: "gate-three",
            timeoutSeconds: 30,
            onFail: "checkpoint",
          },
          { id: "cp4", kind: "checkpoint", name: "Second checkpoint", prompt: "Check 2", policy: "always" },
          {
            id: "a5",
            kind: "agent",
            name: "Later agent",
            objective: "Finish up",
            doNot: "",
            verifyHint: "",
            provider: null,
            model: null,
            effort: null,
          },
        ],
      })

      const started = yield* pipelines.startRun(pipeline.id, "Two-checkpoint task")
      const atCp2First = yield* waitUntilRun(
        started.id,
        (run) => run.status === "awaiting_decision" && run.currentStageIndex === 2,
      )
      const cp2Stage1 = atCp2First.stages.findLast((stage) => stage.status === "awaiting_decision")!
      yield* pipelines.decide(started.id, cp2Stage1.id, { action: "approve" })

      const atCp4 = yield* waitUntilRun(
        started.id,
        (run) => run.status === "awaiting_decision" && run.currentStageIndex === 4,
      )
      const cp4Stage = atCp4.stages.findLast((stage) => stage.status === "awaiting_decision")!
      yield* pipelines.decide(started.id, cp4Stage.id, { action: "revise", note: "Fix gate three" })

      const atCp2Second = yield* waitUntilRun(
        started.id,
        (run) => run.status === "awaiting_decision" && run.currentStageIndex === 2 && run.revisionCount === 1,
      )
      const cp2Stage2 = atCp2Second.stages.findLast((stage) => stage.status === "awaiting_decision")!
      yield* pipelines.decide(started.id, cp2Stage2.id, { action: "revise", note: "Fix gate one" })

      const atCp2Third = yield* waitUntilRun(
        started.id,
        (run) => run.status === "awaiting_decision" && run.currentStageIndex === 2 && run.revisionCount === 2,
      )
      expect(currentTurnPrompt(prompts[1] ?? "")).toContain("Fix gate three")
      expect(currentTurnPrompt(prompts[1] ?? "")).toContain("GATE_THREE_ATTEMPT_1_FAIL")
      expect(currentTurnPrompt(prompts[2] ?? "")).toContain("Fix gate one")
      expect(currentTurnPrompt(prompts[2] ?? "")).toContain("GATE_ONE_ATTEMPT_2_FAIL")
      expect(currentTurnPrompt(prompts[2] ?? "")).not.toContain("GATE_THREE_ATTEMPT_1_FAIL")

      const cp2Stage3 = atCp2Third.stages.findLast((stage) => stage.status === "awaiting_decision")!
      yield* pipelines.decide(started.id, cp2Stage3.id, { action: "approve" })
      const atCp4Second = yield* waitUntilRun(
        started.id,
        (run) => run.status === "awaiting_decision" && run.currentStageIndex === 4 && run.revisionCount === 2,
      )
      const cp4Stage2 = atCp4Second.stages.findLast((stage) => stage.status === "awaiting_decision")!
      yield* pipelines.decide(started.id, cp4Stage2.id, { action: "approve" })

      const completed = yield* waitUntilRun(started.id, (run) => run.status === "completed")
      expect(completed.status).toBe("completed")
      expect(prompts).toHaveLength(4)
      expect(currentTurnPrompt(prompts[3] ?? "")).not.toContain("Fix gate one")
      expect(currentTurnPrompt(prompts[3] ?? "")).not.toContain("GATE_ONE_ATTEMPT_2_FAIL")
    }).pipe(Effect.provide(layer))
  })
})

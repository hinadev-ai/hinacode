import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import type { PushEvent } from "../../../shared/contract.ts"
import type { PipelineRunDetail, PipelineStage } from "../../../shared/pipeline.ts"
import { Artifacts } from "../Artifacts.ts"
import { Projects } from "../Projects.ts"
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
      expect(paused.flagReasons.some((reason) => reason.includes("Exited with code 1"))).toBe(true)
      expect(paused.proof?.gates[0]?.passed).toBe(false)
      expect(paused.proof?.gates[0]?.outputTail).toContain("Expected 42, received 40")

      yield* pipelines.decide(paused.id, { action: "revise", note: "Set answer to 42 instead of 40" })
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

  it.live("survives a full process restart and resumes from the persisted SQLite stage", () => {
    const repo = makeGitRepo()
    const dataDir = makeTempDir("hinacode-pipeline-restart-")
    const dbPath = join(dataDir, "hinacode.sqlite")
    const pushesFirst: Array<PushEvent> = []
    const pushesSecond: Array<PushEvent> = []
    const executedCommands: Array<string> = []

    const stages: ReadonlyArray<PipelineStage> = [
      {
        id: "step-1",
        kind: "gate",
        name: "First gate",
        command: "check-one",
        timeoutSeconds: 30,
        onFail: "fail",
      },
      {
        id: "step-2",
        kind: "gate",
        name: "Second gate",
        command: "check-two",
        timeoutSeconds: 30,
        onFail: "fail",
      },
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
          yield* sql`
            INSERT INTO pipeline_run (id, pipeline_id, project_id, thread_id, status, input, current_stage_index, revision_count, flagged, flag_reasons, proof, error, started_at, updated_at, finished_at)
            VALUES (${id}, ${pipeline.id}, ${project.id}, NULL, 'running', 'recover me', 1, 0, 0, '[]', NULL, NULL, ${now}, ${now}, NULL)
          `
          yield* sql`
            INSERT INTO pipeline_stage_run (id, run_id, stage_id, stage_index, stage_kind, stage_name, attempt, status, summary, output, exit_code, duration_ms, decision_note, started_at, finished_at)
            VALUES ('stage-1-done', ${id}, 'step-1', 0, 'gate', 'First gate', 1, 'passed', 'Passed in 4ms', 'ok', 0, 4, NULL, ${now}, ${now})
          `
          return { runId: id }
        }).pipe(Effect.provide(firstLayer)),
      )

      const resumed = yield* Effect.scoped(
        waitUntilRun(runId, (run) => run.status === "completed").pipe(Effect.provide(secondLayer)),
      )

      expect(executedCommands).toEqual(["check-two"])
      expect(resumed.status).toBe("completed")
      expect(resumed.stages.map((stage) => [stage.stageId, stage.status])).toEqual([
        ["step-1", "passed"],
        ["step-2", "passed"],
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
      expect(failed.error).toContain("Required proof artifact was not published")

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
          {
            id: "approve",
            kind: "checkpoint",
            name: "Sign off",
            prompt: "Verify artifact",
            policy: "always",
          },
        ],
      })

      const started = yield* pipelines.startRun(withCheckpoint.id, "Publish proof doc")
      const paused = yield* waitUntilRun(started.id, (run) => run.status === "awaiting_decision")
      expect(paused.threadId).not.toBeNull()
      yield* artifacts.createDocument({ threadId: paused.threadId!, title: "Before-after proof" })
      yield* pipelines.decide(paused.id, { action: "revise", note: "Re-collect proof with the new document" })
      const pausedAgain = yield* waitUntilRun(
        paused.id,
        (run) => run.status === "awaiting_decision" && run.revisionCount === 1,
      )
      expect(pausedAgain.proof?.artifacts.some((artifact) => artifact.title === "Before-after proof")).toBe(true)
      expect(pausedAgain.flagged).toBe(false)

      const approved = yield* pipelines.decide(pausedAgain.id, { action: "approve", note: "Looks verified" })
      expect(approved.status).toBe("completed")
    }).pipe(Effect.provide(layer))
  })

  it.live("runs real shell gate commands through live GateExecutor without mocks", () => {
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
        name: "Real shell gate",
        description: "",
        workspace: "local",
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: null,
        stages: [
          {
            id: "echo-gate",
            kind: "gate",
            name: "Verify git status",
            command: "git rev-parse --is-inside-work-tree",
            timeoutSeconds: 30,
            onFail: "fail",
          },
        ],
      })

      const run = yield* pipelines.startRun(pipeline.id, "")
      const done = yield* waitUntilRun(run.id, (current) => current.status === "completed")
      expect(done.stages[0]?.exitCode).toBe(0)
      expect(done.stages[0]?.output?.trim()).toBe("true")
    }).pipe(Effect.provide(layer))
  })

  it.live("pauses on usage limits and resumes cleanly after manual resume or reset", () => {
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
                reset: null,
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
          {
            id: "signoff",
            kind: "checkpoint",
            name: "Confirm",
            prompt: "Confirm abort path",
            policy: "always",
          },
        ],
      })

      const started = yield* pipelines.startRun(pipeline.id, "Fix after quota")
      const limited = yield* waitUntilRun(started.id, (run) => run.status === "waiting_limit")
      expect(limited.status).toBe("waiting_limit")

      yield* pipelines.resumeRun(limited.id)
      const awaiting = yield* waitUntilRun(limited.id, (run) => run.status === "awaiting_decision")
      const aborted = yield* pipelines.decide(awaiting.id, { action: "abort", note: "Superseded" })
      expect(aborted.status).toBe("cancelled")
      expect(aborted.error).toBe("Superseded")
    }).pipe(Effect.provide(layer))
  })
})

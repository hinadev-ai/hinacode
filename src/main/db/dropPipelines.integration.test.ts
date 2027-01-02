import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import * as Db from "./client.ts"
import pipelines from "./migrations/0087_pipelines.ts"
import dropPipelines from "./migrations/0088_drop_pipelines.ts"
import { seedThread } from "./testing.ts"

const at = "2026-12-31T00:00:00.000Z"

const pipelineObjects = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return yield* sql`SELECT name FROM sqlite_master WHERE name LIKE 'pipeline%' OR tbl_name LIKE 'pipeline%'`
})

const keptRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    threads: yield* sql`SELECT * FROM thread ORDER BY id`,
    worktrees: yield* sql`SELECT * FROM worktree ORDER BY id`,
    messages: yield* sql`SELECT * FROM message ORDER BY id`,
  }
})

describe("dropping Pipelines", () => {
  it.effect("deletes pipelines, runs and snapshots, and keeps every thread a run made as the user's own", () => {
    const dir = mkdtempSync(join(tmpdir(), "hinacode-drop-pipelines-"))
    const snapshots = join(dir, "pipeline-objects")
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql.withTransaction(pipelines)
      const { projectId, threadId: routineThread } = yield* seedThread({ rootPath: "/repo" })
      yield* sql`UPDATE thread SET created_by = 'routine:nightly' WHERE id = ${routineThread}`
      yield* sql`INSERT INTO pipeline ${sql.insert({
        id: "pipe",
        projectId,
        name: "Verify",
        workspace: "worktree",
        provider: "claude",
        model: "m",
        stages: "[]",
        createdAt: at,
        updatedAt: at,
      })}`
      const statuses = ["completed", "running", "awaiting_decision", "waiting_limit"]
      const runThreads = yield* Effect.forEach(statuses, (status) =>
        Effect.gen(function* () {
          const { threadId } = yield* seedThread({
            rootPath: "/repo",
            projectId,
            worktree: { path: `/repo/.worktrees/${status}`, baseRef: "main", status: "ready" },
          })
          yield* sql`UPDATE thread SET created_by = 'pipeline:pipe' WHERE id = ${threadId}`
          yield* sql`INSERT INTO message ${sql.insert({
            id: `pipeline-stage:${status}:1`,
            threadId,
            role: "user",
            parts: "[]",
            createdAt: at,
            completedAt: at,
          })}`
          yield* sql`INSERT INTO pipeline_run ${sql.insert({
            id: status,
            pipelineId: "pipe",
            projectId,
            threadId,
            definition: "{}",
            status,
            startedAt: at,
            updatedAt: at,
          })}`
          yield* sql`INSERT INTO pipeline_stage_run ${sql.insert({
            id: `stage-${status}`,
            runId: status,
            stageId: "s",
            stageIndex: 0,
            stageKind: "agent",
            stageName: "Fix",
            status: "running",
          })}`
          return threadId
        }),
      )
      yield* sql`UPDATE thread SET status = 'running' WHERE id = ${runThreads[1]!}`
      yield* sql`INSERT INTO pipeline_run ${sql.insert({
        id: "queued",
        pipelineId: "pipe",
        projectId,
        definition: "{}",
        status: "queued",
        startedAt: at,
        updatedAt: at,
      })}`
      mkdirSync(join(snapshots, "running"), { recursive: true })
      writeFileSync(join(snapshots, "running", "object"), "blob")
      const before = yield* keptRows

      yield* sql.withTransaction(dropPipelines)

      expect(yield* pipelineObjects).toStrictEqual([])
      expect(existsSync(snapshots)).toBe(false)
      expect(yield* keptRows).toStrictEqual({
        ...before,
        threads: before.threads.map((thread) =>
          runThreads.some((id) => id === thread["id"]) ? { ...thread, createdBy: "user" } : thread,
        ),
      })
      expect(yield* sql`PRAGMA foreign_key_check`).toStrictEqual([])
    }).pipe(Effect.provide(Db.layer(join(dir, "hinacode.sqlite"))))
  })

  it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "still drops the tables when the snapshots cannot be deleted",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "hinacode-drop-pipelines-"))
      const locked = join(dir, "pipeline-objects", "run")
      return Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql.withTransaction(pipelines)
        mkdirSync(locked, { recursive: true })
        writeFileSync(join(locked, "object"), "blob")
        chmodSync(locked, 0o500)

        yield* sql.withTransaction(dropPipelines)

        expect(existsSync(join(locked, "object"))).toBe(true)
        expect(yield* pipelineObjects).toStrictEqual([])
      }).pipe(
        Effect.ensuring(Effect.sync(() => chmodSync(locked, 0o700))),
        Effect.provide(Db.layer(join(dir, "hinacode.sqlite"))),
      )
    },
  )
})

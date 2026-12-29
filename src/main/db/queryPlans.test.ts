import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { layer } from "./client.ts"

const withTempDb = <A, E>(run: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const dir = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "hinacode-query-plans-"))),
        (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
      )
      return yield* run.pipe(Effect.provide(layer(join(dir, "hinacode.sqlite"))))
    }),
  )

const planDetails = (rows: ReadonlyArray<{ readonly detail: string }>) => rows.map((row) => row.detail).join(" | ")

const assertNoTableScan = (plan: string, table: string) => {
  const fullTableScan = new RegExp(`\\bSCAN\\s+${table}\\b(?!\\s+USING\\s+(?:COVERING\\s+)?INDEX)`)
  expect(plan).not.toMatch(fullTableScan)
}

describe("SQLite PRAGMAs and hot query plans", () => {
  it.effect("enforces required SQLite pragmas on a file-backed database", () =>
    withTempDb(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const [foreignKeys] = yield* sql<{ readonly foreignKeys: number }>`PRAGMA foreign_keys`
        const [synchronous] = yield* sql<{ readonly synchronous: number }>`PRAGMA synchronous`
        const [cacheSize] = yield* sql<{ readonly cacheSize: number }>`PRAGMA cache_size`
        const [tempStore] = yield* sql<{ readonly tempStore: number }>`PRAGMA temp_store`
        const [busyTimeout] = yield* sql<{ readonly timeout: number }>`PRAGMA busy_timeout`
        const [journalMode] = yield* sql<{ readonly journalMode: string }>`PRAGMA journal_mode`
        const [journalLimit] = yield* sql<{ readonly journalSizeLimit: number }>`PRAGMA journal_size_limit`
        const [walCheckpoint] = yield* sql<{ readonly walAutocheckpoint: number }>`PRAGMA wal_autocheckpoint`

        expect(foreignKeys?.foreignKeys).toBe(1)
        expect(synchronous?.synchronous).toBe(1)
        expect(cacheSize?.cacheSize).toBe(-65536)
        expect(tempStore?.tempStore).toBe(2)
        expect(busyTimeout?.timeout).toBeGreaterThanOrEqual(1000)
        expect(journalMode?.journalMode.toLowerCase()).toBe("wal")
        expect(journalLimit?.journalSizeLimit).toBe(67108864)
        expect(walCheckpoint?.walAutocheckpoint).toBe(16384)
      }),
    ),
  )

  it.effect("uses indexes on hot queries without accidental full-table scans", () =>
    withTempDb(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const now = "2026-12-29T00:00:00.000Z"

        yield* sql.withTransaction(
          Effect.gen(function* () {
            for (let p = 0; p < 5; p++) {
              yield* sql`INSERT INTO project (id, name, root_path, created_at, updated_at) VALUES (${`p-${p}`}, ${`proj-${p}`}, ${`/repo/${p}`}, ${now}, ${now})`
            }
            for (let i = 0; i < 30; i++) {
              const projectId = `p-${i % 5}`
              const threadId = `t-${i}`
              const worktreeId = `wt-${i}`
              const createdAt = `2026-12-29T00:${String(i).padStart(2, "0")}:00.000Z`
              yield* sql`INSERT INTO worktree (id, project_id, branch, path, status, base_ref, setup_log, created_at) VALUES (${worktreeId}, ${projectId}, ${`feat-${i}`}, ${`/wt/${i}`}, 'ready', 'main', '', ${createdAt})`
              yield* sql`INSERT INTO thread (id, project_id, worktree_id, title, provider, model, status, sort_index, created_at, updated_at) VALUES (${threadId}, ${projectId}, ${worktreeId}, ${`thread ${i}`}, 'claude', 'claude-sonnet-5-5', 'idle', ${i}, ${createdAt}, ${createdAt})`
              yield* sql`INSERT INTO pull_request_link (id, thread_id, url, created_at) VALUES (${`pr-${i}`}, ${threadId}, ${`https://github.com/org/repo/pull/${i + 1}`}, ${createdAt})`
              for (let m = 0; m < 4; m++) {
                const msgId = `m-${i}-${m}`
                yield* sql`INSERT INTO message (id, thread_id, role, parts, created_at, completed_at) VALUES (${msgId}, ${threadId}, ${m % 2 === 0 ? "user" : "assistant"}, '[]', ${createdAt}, ${createdAt})`
                yield* sql`INSERT INTO message_part (message_id, idx, part) VALUES (${msgId}, 0, '{"type":"text","text":"hi"}')`
              }
            }
          }),
        )
        yield* sql`ANALYZE`

        const messageByThread = planDetails(
          yield* sql<{ readonly detail: string }>`
            EXPLAIN QUERY PLAN SELECT id, parts FROM message WHERE thread_id = 't-1' ORDER BY created_at, rowid
          `,
        )
        assertNoTableScan(messageByThread, "message")
        expect(messageByThread).toContain("message_thread_created")

        const todosRoles = planDetails(
          yield* sql<{ readonly detail: string }>`
            EXPLAIN QUERY PLAN SELECT id, role FROM message WHERE thread_id = 't-1' ORDER BY created_at DESC, rowid DESC
          `,
        )
        assertNoTableScan(todosRoles, "message")
        expect(todosRoles).toContain("message_thread_created")

        const todosParts = planDetails(
          yield* sql<{ readonly detail: string }>`
            EXPLAIN QUERY PLAN SELECT message_id, idx, part FROM message_part WHERE message_id IN ('m-1-0', 'm-1-1')
          `,
        )
        assertNoTableScan(todosParts, "message_part")

        const worktreesOrdered = planDetails(
          yield* sql<{ readonly detail: string }>`
            EXPLAIN QUERY PLAN SELECT id, created_at FROM worktree ORDER BY created_at
          `,
        )
        assertNoTableScan(worktreesOrdered, "worktree")
        expect(worktreesOrdered).toContain("idx_worktree_created_at")
        expect(worktreesOrdered).not.toContain("TEMP B-TREE")

        const pullRequestsByThread = planDetails(
          yield* sql<{ readonly detail: string }>`
            EXPLAIN QUERY PLAN SELECT * FROM pull_request_link WHERE thread_id = 't-1' ORDER BY created_at
          `,
        )
        assertNoTableScan(pullRequestsByThread, "pull_request_link")

        const threadsByProject = planDetails(
          yield* sql<{ readonly detail: string }>`
            EXPLAIN QUERY PLAN SELECT * FROM thread WHERE project_id = 'p-1' ORDER BY sort_index
          `,
        )
        assertNoTableScan(threadsByProject, "thread")
        expect(threadsByProject).toContain("thread_project_sort")

        yield* sql`
          INSERT INTO pipeline (id, project_id, name, description, workspace, provider, model, effort, stages, created_at, updated_at)
          VALUES ('pipe-1', 'p-1', 'Verify', '', 'worktree', 'claude', 'claude-sonnet-5-5', NULL, '[]', ${now}, ${now})
        `
        yield* sql`
          INSERT INTO pipeline_run (id, pipeline_id, project_id, thread_id, definition, status, input, current_stage_index, revision_count, flagged, flag_reasons, proof, error, started_at, updated_at, finished_at)
          VALUES ('prun-1', 'pipe-1', 'p-1', 't-1', '{"name":"Verify","workspace":"worktree","provider":"claude","model":"claude-sonnet-5-5","effort":null,"stages":[]}', 'awaiting_decision', 'Fix', 1, 0, 1, '[]', NULL, NULL, ${now}, ${now}, NULL)
        `
        yield* sql`
          INSERT INTO pipeline_stage_run (id, run_id, stage_id, stage_index, stage_kind, stage_name, attempt, status, summary, output, exit_code, duration_ms, decision_note, started_at, finished_at)
          VALUES ('pstage-1', 'prun-1', 's-1', 0, 'gate', 'Lint', 1, 'passed', 'ok', '', 0, 12, NULL, ${now}, ${now})
        `
        yield* sql`ANALYZE`

        const awaitingRuns = planDetails(
          yield* sql<{ readonly detail: string }>`
            EXPLAIN QUERY PLAN SELECT * FROM pipeline_run WHERE status = 'awaiting_decision' ORDER BY updated_at DESC
          `,
        )
        assertNoTableScan(awaitingRuns, "pipeline_run")
        expect(awaitingRuns).toContain("pipeline_run_status_updated")
        expect(awaitingRuns).not.toContain("TEMP B-TREE")

        const recentRuns = planDetails(
          yield* sql<{ readonly detail: string }>`
            EXPLAIN QUERY PLAN SELECT * FROM pipeline_run ORDER BY updated_at DESC LIMIT 50
          `,
        )
        assertNoTableScan(recentRuns, "pipeline_run")
        expect(recentRuns).toContain("pipeline_run_updated")
        expect(recentRuns).not.toContain("TEMP B-TREE")

        const runsByPipeline = planDetails(
          yield* sql<{ readonly detail: string }>`
            EXPLAIN QUERY PLAN SELECT * FROM pipeline_run WHERE pipeline_id = 'pipe-1' ORDER BY started_at DESC
          `,
        )
        assertNoTableScan(runsByPipeline, "pipeline_run")
        expect(runsByPipeline).toContain("pipeline_run_pipeline_started")
        expect(runsByPipeline).not.toContain("TEMP B-TREE")

        const stageRuns = planDetails(
          yield* sql<{ readonly detail: string }>`
            EXPLAIN QUERY PLAN SELECT * FROM pipeline_stage_run WHERE run_id = 'prun-1' ORDER BY stage_index, attempt
          `,
        )
        assertNoTableScan(stageRuns, "pipeline_stage_run")
        expect(stageRuns).toContain("pipeline_stage_run_run_order")
      }),
    ),
  )
})

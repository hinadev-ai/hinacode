import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, String } from "effect"
import { Migrator, SqlClient } from "effect/sql"
import { layer } from "./client.ts"
import sandboxMachine from "./migrations/0064_sandbox_machine.ts"
import botConnector from "./migrations/0066_bot_connector.ts"
import botItemRemoteTarget from "./migrations/0068_bot_item_remote_target.ts"
import init from "./migrations/0001_init.ts"
import automations from "./migrations/0002_automations.ts"
import { runMigrations } from "./migrator.ts"
import { restoreAutomationTables, seedThread } from "./testing.ts"

const databasePath = () => join(mkdtempSync(join(tmpdir(), "hinacode-migrator-")), "hinacode.sqlite")

const freshDatabase = () => layer(databasePath())

const rawDatabase = (filename: string) =>
  SqliteClient.layer({
    filename,
    transformQueryNames: String.camelToSnake,
    transformResultNames: String.snakeToCamel,
  })

const columnsOf = (table: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const columns = yield* sql<{ readonly name: string }>`SELECT name FROM pragma_table_info(${table})`
    return columns.map(({ name }) => name)
  })

const recordedIds = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ readonly migrationId: number }>`SELECT migration_id FROM effect_sql_migrations ORDER BY 1`
  return rows.map(({ migrationId }) => migrationId)
})

const threadRow = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{ readonly title: string; readonly provider: string }>`
      SELECT title, provider FROM thread WHERE id = ${id}
    `
    return row
  })

const startOn = <A, E>(filename: string, effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  effect.pipe(Effect.provide(layer(filename)))

const removedProjectTrust = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE project ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0 CHECK (trusted IN (0, 1))`
})

describe("runMigrations", () => {
  it.effect("upgrades a database that already ran the shipped migration 40", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`ALTER TABLE thread ADD COLUMN user_skills INTEGER NOT NULL DEFAULT 1 CHECK (user_skills IN (0, 1))`
      yield* sql`ALTER TABLE thread DROP COLUMN turn_end_tree`
      yield* sql`ALTER TABLE thread DROP COLUMN turn_ended_at`
      yield* sql`DROP TABLE app_connection`
      yield* sql`DROP TABLE remote_device`
      yield* sql`ALTER TABLE project DROP COLUMN default_account`
      yield* sql`DROP TABLE remote_service`
      yield* sql`DROP TABLE delivered_message`
      yield* sql`DROP TABLE project_folder`
      yield* sql`ALTER TABLE project DROP COLUMN paused`
      yield* sql`ALTER TABLE project DROP COLUMN placement`
      yield* sql`ALTER TABLE project DROP COLUMN thread_model`
      yield* sql`ALTER TABLE project DROP COLUMN archived_at`
      yield* sql`ALTER TABLE project DROP COLUMN icon`
      yield* sql`ALTER TABLE project DROP COLUMN peer_messages`
      yield* sql`DROP TABLE project_peer_count`
      yield* sql`ALTER TABLE thread DROP COLUMN owner_project_id`
      yield* sql`ALTER TABLE thread DROP COLUMN project_brief`
      yield* sql`ALTER TABLE thread DROP COLUMN last_stop`
      yield* sql`DROP TABLE worker_report`
      yield* sql`ALTER TABLE routine DROP COLUMN owner_project_id`
      yield* sql`ALTER TABLE routine DROP COLUMN webhook_filter`
      yield* sql`DROP TABLE routine_delivery`
      yield* sql`DROP TABLE IF EXISTS bot_event`
      yield* sql`DROP TABLE IF EXISTS bot_request`
      yield* sql`DROP TABLE IF EXISTS bot_conversation`
      yield* sql`DROP TABLE IF EXISTS bot_connector`
      yield* sql`DROP TABLE bot_item`
      yield* sql`DROP TABLE sandbox_machine`
      yield* sql`DROP TABLE environment_answer`
      yield* sql`ALTER TABLE environment DROP COLUMN asleep`
      yield* sql`DROP TABLE turn_checkpoint`
      yield* sql`DROP INDEX IF EXISTS thread_race_idx`
      yield* sql`ALTER TABLE thread DROP COLUMN race_id`
      yield* sql`ALTER TABLE environment DROP COLUMN host_key`
      yield* sql`ALTER TABLE environment DROP COLUMN verified`
      yield* sql`ALTER TABLE worktree DROP COLUMN archived_head`
      yield* sql`ALTER TABLE worktree DROP COLUMN external`
      for (const column of ["client_id", "client_name", "claimed_at", "thread_title"])
        yield* sql.unsafe(`ALTER TABLE thread_device DROP COLUMN ${column}`)
      yield* restoreAutomationTables
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 43`

      const ran = yield* runMigrations

      expect(ran).toStrictEqual([
        [43, "pull_request_observed_status"],
        [44, "drop_thread_user_skills"],
        [45, "magpie_provider"],
        [46, "app_connection"],
        [47, "routines"],
        [48, "drop_pull_request_observed_status"],
        [49, "thread_device_guest"],
        [50, "thread_device_client"],
        [51, "turn_end_tree"],
        [52, "pi_provider"],
        [53, "thread_interrupted"],
        [54, "remote_device"],
        [55, "environment_host_key"],
        [56, "remote_device_source"],
        [57, "antigravity_provider"],
        [58, "bot_project_kind"],
        [59, "bot_item"],
        [60, "worktree_archived_head"],
        [61, "sakana_provider"],
        [62, "turn_checkpoints"],
        [63, "thread_race"],
        [64, "sandbox_machine"],
        [65, "thread_turn_ended_at"],
        [66, "bot_connector"],
        [67, "bot_item_conductor"],
        [68, "bot_item_remote_target"],
        [69, "sandbox_phase"],
        [70, "grok_provider"],
        [71, "project_folder"],
        [72, "project_coordination"],
        [73, "worktree_external"],
        [74, "project_icon"],
        [75, "thread_last_stop"],
        [77, "project_peer_messages"],
        [78, "delivered_message"],
        [79, "worker_report"],
        [80, "sandbox_github_login"],
        [81, "project_unpause"],
        [82, "remote_service"],
        [83, "remote_service_account"],
        [84, "perf_indexes"],
        [85, "drop_bot_connectors"],
        [86, "project_default_account"],
        [87, "pipelines"],
        [88, "drop_pipelines"],
        [89, "routine_webhook_filter"],
        [90, "routine_delivery"],
      ])
      expect(yield* columnsOf("routine")).toContain("webhook_filter")
      expect(
        yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master
          WHERE type = 'table' AND name IN ('bot_event', 'bot_request', 'bot_conversation', 'bot_connector')
        `,
      ).toStrictEqual([])
      expect(yield* columnsOf("bot_item")).toContain("target_thread_id")
      expect(yield* columnsOf("bot_item")).toContain("steps")
      expect(yield* columnsOf("pull_request_link")).not.toContain("observed_status")
      expect(yield* sql`SELECT name FROM effect_sql_migrations WHERE migration_id = 40`).toStrictEqual([
        { name: "remote_private_networks" },
      ])
    }).pipe(Effect.provide(freshDatabase())),
  )

  it.effect("upgrades a database that recorded the removed migration 3, and keeps its rows", () =>
    Effect.gen(function* () {
      const filename = databasePath()
      const { threadId } = yield* Effect.gen(function* () {
        yield* Migrator.make({})({
          loader: Migrator.fromRecord({
            "1_init": init,
            "2_automations": automations,
            "3_project_trust": removedProjectTrust,
          }),
        })
        return yield* seedThread({ rootPath: "/repo" })
      }).pipe(Effect.provide(rawDatabase(filename)))

      const upgraded = yield* startOn(
        filename,
        Effect.all({ thread: threadRow(threadId), ids: recordedIds, projectColumns: columnsOf("project") }),
      )

      expect(upgraded.thread).toStrictEqual({ title: "t", provider: "claude" })
      expect(upgraded.ids.slice(0, 4)).toStrictEqual([1, 2, 3, 4])
      expect(upgraded.ids.at(-1)).toBe(90)
      expect(upgraded.projectColumns).toContain("trusted")
    }),
  )

  it.effect("migration 68 keeps the thread each bot item targets", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const { threadId, projectId } = yield* seedThread({ rootPath: "/repo" })
      yield* sql`ALTER TABLE bot_item DROP COLUMN target_thread_id`
      yield* sql`ALTER TABLE bot_item ADD COLUMN target_thread_id TEXT REFERENCES thread(id) ON DELETE SET NULL`
      yield* sql`INSERT INTO bot_item ${sql.insert({
        id: "item",
        projectId,
        number: 1,
        title: "Work",
        status: "in_progress",
        targetThreadId: threadId,
        createdAt: "2026-12-22T00:00:00.000Z",
        updatedAt: "2026-12-22T00:00:00.000Z",
      })}`
      yield* botItemRemoteTarget
      expect(yield* sql`SELECT target_thread_id FROM bot_item`).toStrictEqual([{ targetThreadId: threadId }])
      yield* sql`UPDATE bot_item SET target_thread_id = ${"elsewhere"}`
    }).pipe(Effect.provide(freshDatabase())),
  )

  it.effect("migration 69 keeps each sandbox with its machine, as one that is ready", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`ALTER TABLE project DROP COLUMN default_account`
      yield* sql`DROP TABLE remote_service`
      yield* sql`DROP TABLE delivered_message`
      yield* sql`DROP TABLE project_folder`
      yield* sql`ALTER TABLE project DROP COLUMN paused`
      yield* sql`ALTER TABLE project DROP COLUMN placement`
      yield* sql`ALTER TABLE project DROP COLUMN thread_model`
      yield* sql`ALTER TABLE project DROP COLUMN archived_at`
      yield* sql`ALTER TABLE project DROP COLUMN icon`
      yield* sql`ALTER TABLE project DROP COLUMN peer_messages`
      yield* sql`DROP TABLE project_peer_count`
      yield* sql`ALTER TABLE thread DROP COLUMN owner_project_id`
      yield* sql`ALTER TABLE thread DROP COLUMN project_brief`
      yield* sql`ALTER TABLE thread DROP COLUMN last_stop`
      yield* sql`DROP TABLE worker_report`
      yield* sql`ALTER TABLE routine DROP COLUMN owner_project_id`
      yield* sql`ALTER TABLE routine DROP COLUMN webhook_filter`
      yield* sql`DROP TABLE routine_delivery`
      yield* sql`DROP TABLE sandbox_machine`
      yield* sql`DROP TABLE environment_answer`
      yield* sql`ALTER TABLE environment DROP COLUMN asleep`
      yield* sandboxMachine
      for (const [id, use] of [
        ["env-1", "thread"],
        ["env-2", "machine"],
      ] as const) {
        yield* sql`INSERT INTO environment ${sql.insert({ id, name: id, host: "h", port: 443, createdAt: "2026-12-01T00:00:00.000Z" })}`
        yield* sql`INSERT INTO sandbox_machine ${sql.insert({ environmentId: id, provider: "boat", sandboxId: `sb-${id}`, use })}`
      }
      yield* sql`ALTER TABLE worktree DROP COLUMN external`
      yield* botConnector
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 69`

      yield* runMigrations

      expect(
        yield* sql`SELECT id, sandbox_id, environment_id, use, phase, kept FROM sandbox_machine ORDER BY id`,
      ).toStrictEqual([
        { id: "env-1", sandboxId: "sb-env-1", environmentId: "env-1", use: "thread", phase: "ready", kept: null },
        { id: "env-2", sandboxId: "sb-env-2", environmentId: "env-2", use: "machine", phase: "ready", kept: null },
      ])
      expect(yield* sql`SELECT asleep FROM environment`).toStrictEqual([{ asleep: 0 }, { asleep: 0 }])
    }).pipe(Effect.provide(freshDatabase())),
  )

  it.effect("migration 83 drops tool lists that may hold a token, and trusts no list after them", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`ALTER TABLE remote_service DROP COLUMN account`
      yield* botConnector
      yield* sql`ALTER TABLE project DROP COLUMN default_account`
      yield* sql`ALTER TABLE routine DROP COLUMN webhook_filter`
      yield* sql`DROP TABLE routine_delivery`
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 83`
      yield* sql`INSERT INTO remote_service ${sql.insert({
        id: "s",
        name: "studio",
        url: "https://studio.example/mcp",
        auth: "oauth",
        tools: '[{"name":"export","description":"access-1","inputSchema":{}}]',
        allowed: '{"export":"digest"}',
        asks: "[]",
        createdAt: "2026-12-28T00:00:00.000Z",
      })}`

      yield* runMigrations

      expect(yield* sql`SELECT tools, allowed, asks, account FROM remote_service`).toStrictEqual([
        { tools: "[]", allowed: "{}", asks: '[""]', account: null },
      ])
    }).pipe(Effect.provide(freshDatabase())),
  )

  it.effect(
    "migration 85 drops populated bot connector tables and secrets, keeping projects, threads and other secrets",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const { projectId, threadId } = yield* seedThread({ rootPath: "/repo" })
        const at = "2026-12-28T00:00:00.000Z"
        yield* botConnector
        yield* sql`INSERT INTO bot_connector ${sql.insert({
          id: "conn-1",
          projectId,
          kind: "slack",
          config: JSON.stringify({ kind: "slack", team: "Acme" }),
          createdAt: at,
          updatedAt: at,
        })}`
        yield* sql`INSERT INTO bot_conversation ${sql.insert({
          connectorId: "conn-1",
          key: "C1:1",
          threadId,
        })}`
        yield* sql`INSERT INTO bot_request ${sql.insert({
          messageId: "m-1",
          connectorId: "conn-1",
          threadId,
          replyTo: "{}",
          createdAt: at,
        })}`
        yield* sql`INSERT INTO bot_event ${sql.insert({
          connectorId: "conn-1",
          eventId: "ev-1",
          seenAt: at,
        })}`
        yield* sql`INSERT INTO setting ${sql.insert({ key: "secret.bot.conn-1.token", value: "xoxb-secret" })}`
        yield* sql`INSERT INTO setting ${sql.insert({ key: "secret.bot.conn-1.appToken", value: "xapp-secret" })}`
        yield* sql`INSERT INTO setting ${sql.insert({ key: "secret.linear.apiKey", value: "lin-keep" })}`
        yield* sql`ALTER TABLE project DROP COLUMN default_account`
        yield* sql`ALTER TABLE routine DROP COLUMN webhook_filter`
        yield* sql`DROP TABLE routine_delivery`
        yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 85`

        const ran = yield* runMigrations

        expect(ran).toStrictEqual([
          [85, "drop_bot_connectors"],
          [86, "project_default_account"],
          [87, "pipelines"],
          [88, "drop_pipelines"],
          [89, "routine_webhook_filter"],
          [90, "routine_delivery"],
        ])
        expect(
          yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master
          WHERE type = 'table' AND name IN ('bot_event', 'bot_request', 'bot_conversation', 'bot_connector')
        `,
        ).toStrictEqual([])
        expect(
          yield* sql<{ readonly key: string }>`SELECT key FROM setting WHERE key LIKE 'secret.%' ORDER BY key`,
        ).toStrictEqual([{ key: "secret.linear.apiKey" }])
        expect(yield* sql<{ readonly id: string }>`SELECT id FROM project WHERE id = ${projectId}`).toStrictEqual([
          { id: projectId },
        ])
        expect(yield* threadRow(threadId)).toStrictEqual({ title: "t", provider: "claude" })
      }).pipe(Effect.provide(freshDatabase())),
  )

  it.effect("rolls back a migration that fails halfway, names it, and keeps the data", () =>
    Effect.gen(function* () {
      const filename = databasePath()
      const { threadId } = yield* startOn(
        filename,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const seeded = yield* seedThread({ rootPath: "/repo" })
          yield* sql`UPDATE thread SET provider = 'codex' WHERE id = ${seeded.threadId}`
          yield* restoreAutomationTables
          yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 45`
          yield* sql`ALTER TABLE automation ADD COLUMN next_provider TEXT`
          return seeded
        }),
      )

      const exit = yield* Effect.exit(startOn(filename, Effect.void))

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit))
        expect(Cause.squash(exit.cause)).toMatchObject({ message: 'Migration "45_magpie_provider" failed' })
      const after = yield* Effect.all({
        thread: threadRow(threadId),
        threadColumns: columnsOf("thread"),
        ids: recordedIds,
      }).pipe(Effect.provide(rawDatabase(filename)))
      expect(after.thread).toStrictEqual({ title: "t", provider: "codex" })
      expect(after.threadColumns).not.toContain("next_provider")
      expect(after.ids.at(-1)).toBe(44)
    }),
  )

  it.effect("starts on a database a newer HinaCode migrated, without touching its schema or rows", () =>
    Effect.gen(function* () {
      const filename = databasePath()
      const { threadId } = yield* startOn(
        filename,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const seeded = yield* seedThread({ rootPath: "/repo" })
          yield* sql`ALTER TABLE thread ADD COLUMN from_the_future TEXT NOT NULL DEFAULT 'kept'`
          yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (91, 'from_the_future')`
          return seeded
        }),
      )

      const reopened = yield* startOn(
        filename,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const [future] = yield* sql<{ readonly fromTheFuture: string }>`
            SELECT from_the_future FROM thread WHERE id = ${threadId}
          `
          return { ran: yield* runMigrations, thread: yield* threadRow(threadId), future, ids: yield* recordedIds }
        }),
      )

      expect(reopened).toStrictEqual({
        ran: [],
        thread: { title: "t", provider: "claude" },
        future: { fromTheFuture: "kept" },
        ids: expect.arrayContaining([90, 91]),
      })
    }),
  )

  it.effect("configures SQLite cache/WAL pragmas and creates worktree index", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const [cacheSize] = yield* sql<{ readonly cacheSize: number }>`PRAGMA cache_size`
      const [tempStore] = yield* sql<{ readonly tempStore: number }>`PRAGMA temp_store`
      const [journalLimit] = yield* sql<{ readonly journalSizeLimit: number }>`PRAGMA journal_size_limit`
      const [walCheckpoint] = yield* sql<{ readonly walAutocheckpoint: number }>`PRAGMA wal_autocheckpoint`

      expect(cacheSize?.cacheSize).toBe(-65536)
      expect(tempStore?.tempStore).toBe(2)
      expect(journalLimit?.journalSizeLimit).toBe(67108864)
      expect(walCheckpoint?.walAutocheckpoint).toBe(16384)

      const worktreePlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN SELECT id, created_at FROM worktree ORDER BY created_at
      `
      expect(worktreePlan.map((row) => row.detail).join(" ")).toContain("idx_worktree_created_at")
      expect(worktreePlan.map((row) => row.detail).join(" ")).not.toContain("TEMP B-TREE")
    }).pipe(Effect.provide(freshDatabase())),
  )
})

import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`
    CREATE TABLE IF NOT EXISTS pipeline (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      workspace TEXT NOT NULL CHECK (workspace IN ('local', 'worktree')),
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      effort TEXT,
      stages TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `
  yield* sql`CREATE INDEX IF NOT EXISTS pipeline_project_created ON pipeline(project_id, created_at)`

  yield* sql`
    CREATE TABLE IF NOT EXISTS pipeline_run (
      id TEXT PRIMARY KEY,
      pipeline_id TEXT NOT NULL REFERENCES pipeline(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      thread_id TEXT REFERENCES thread(id) ON DELETE SET NULL,
      base_tree TEXT,
      definition TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'awaiting_decision', 'waiting_limit', 'completed', 'failed', 'cancelled')),
      input TEXT NOT NULL DEFAULT '',
      current_stage_index INTEGER NOT NULL DEFAULT 0,
      revision_count INTEGER NOT NULL DEFAULT 0,
      flagged INTEGER NOT NULL DEFAULT 0 CHECK (flagged IN (0, 1)),
      flag_reasons TEXT NOT NULL DEFAULT '[]',
      proof TEXT,
      error TEXT,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT
    )
  `
  yield* sql`CREATE INDEX IF NOT EXISTS pipeline_run_pipeline_started ON pipeline_run(pipeline_id, started_at DESC)`
  yield* sql`CREATE INDEX IF NOT EXISTS pipeline_run_status_updated ON pipeline_run(status, updated_at DESC)`
  yield* sql`CREATE INDEX IF NOT EXISTS pipeline_run_updated ON pipeline_run(updated_at DESC)`
  yield* sql`CREATE INDEX IF NOT EXISTS pipeline_run_thread ON pipeline_run(thread_id)`

  yield* sql`
    CREATE TABLE IF NOT EXISTS pipeline_stage_run (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES pipeline_run(id) ON DELETE CASCADE,
      stage_id TEXT NOT NULL,
      stage_index INTEGER NOT NULL,
      stage_kind TEXT NOT NULL CHECK (stage_kind IN ('agent', 'gate', 'proof', 'checkpoint')),
      stage_name TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'passed', 'flagged', 'auto_approved', 'awaiting_decision', 'approved', 'revision_requested', 'failed', 'skipped')),
      summary TEXT,
      output TEXT,
      exit_code INTEGER,
      duration_ms INTEGER,
      decision_note TEXT,
      started_at TEXT,
      finished_at TEXT
    )
  `
  yield* sql`CREATE INDEX IF NOT EXISTS pipeline_stage_run_run_order ON pipeline_stage_run(run_id, stage_index, attempt)`
})

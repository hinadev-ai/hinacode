import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE worker_report (
    thread_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL,
    environment_id TEXT,
    stop_seq INTEGER NOT NULL,
    line TEXT NOT NULL,
    message_id TEXT NOT NULL,
    sent_at TEXT
  )`
  yield* sql`CREATE INDEX worker_report_unsent ON worker_report (project_id) WHERE sent_at IS NULL`
})

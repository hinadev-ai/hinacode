import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`
    CREATE TABLE sandbox_machine_next (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      sandbox_id TEXT,
      environment_id TEXT UNIQUE REFERENCES environment(id) ON DELETE SET NULL,
      use TEXT NOT NULL,
      project_id TEXT REFERENCES project(id) ON DELETE SET NULL,
      phase TEXT NOT NULL CHECK (phase IN ('starting', 'ready', 'deleting')),
      baseline TEXT,
      kept TEXT,
      created_at TEXT NOT NULL
    )
  `
  yield* sql`
    INSERT INTO sandbox_machine_next (id, provider, sandbox_id, environment_id, use, phase, created_at)
    SELECT environment_id, provider, sandbox_id, environment_id, use, 'ready', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM sandbox_machine
  `
  yield* sql`DROP TABLE sandbox_machine`
  yield* sql`ALTER TABLE sandbox_machine_next RENAME TO sandbox_machine`

  yield* sql`ALTER TABLE environment ADD COLUMN asleep INTEGER NOT NULL DEFAULT 0`
  yield* sql`
    CREATE TABLE environment_answer (
      environment_id TEXT NOT NULL REFERENCES environment(id) ON DELETE CASCADE,
      method TEXT NOT NULL,
      payload TEXT NOT NULL,
      result TEXT NOT NULL,
      PRIMARY KEY (environment_id, method, payload)
    )
  `
})

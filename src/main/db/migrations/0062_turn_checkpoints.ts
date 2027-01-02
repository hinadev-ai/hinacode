import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`
    CREATE TABLE turn_checkpoint (
      message_id TEXT PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
      base_tree TEXT NOT NULL,
      end_tree TEXT,
      created_at TEXT NOT NULL
    )
  `
  yield* sql`CREATE INDEX turn_checkpoint_thread_idx ON turn_checkpoint (thread_id)`
})

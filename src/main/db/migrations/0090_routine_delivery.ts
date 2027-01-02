import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`
    CREATE TABLE routine_delivery (
      routine_id TEXT NOT NULL REFERENCES routine(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      event TEXT NOT NULL,
      run_id TEXT,
      PRIMARY KEY (routine_id, key)
    ) WITHOUT ROWID
  `
  yield* sql`DELETE FROM setting WHERE key = 'secret.routines.webhookSecret'`
})

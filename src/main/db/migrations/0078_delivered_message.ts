import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE delivered_message (id TEXT PRIMARY KEY, delivered_at TEXT NOT NULL) WITHOUT ROWID`
})

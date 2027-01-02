import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE bot_item ADD COLUMN target_thread_id TEXT REFERENCES thread(id) ON DELETE SET NULL`
  yield* sql`ALTER TABLE bot_item ADD COLUMN steps TEXT NOT NULL DEFAULT '[]'`
})

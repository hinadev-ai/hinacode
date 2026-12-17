import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE bot_item_worker (
    item_id TEXT NOT NULL REFERENCES bot_item(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (item_id, thread_id)
  )`
})

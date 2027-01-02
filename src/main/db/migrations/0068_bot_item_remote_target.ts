import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE bot_item ADD COLUMN target TEXT`
  yield* sql`UPDATE bot_item SET target = target_thread_id`
  yield* sql`ALTER TABLE bot_item DROP COLUMN target_thread_id`
  yield* sql`ALTER TABLE bot_item RENAME COLUMN target TO target_thread_id`
})

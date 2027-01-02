import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE thread ADD COLUMN turn_ended_at TEXT`
  yield* sql`
    UPDATE thread SET turn_ended_at = (
      SELECT MAX(completed_at) FROM message WHERE message.thread_id = thread.id AND message.role = 'assistant'
    )
  `
})

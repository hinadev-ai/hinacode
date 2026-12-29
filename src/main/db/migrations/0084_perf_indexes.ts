import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE INDEX IF NOT EXISTS idx_worktree_created_at ON worktree(created_at)`
  yield* sql`CREATE INDEX IF NOT EXISTS idx_bot_request_thread_id ON bot_request(thread_id)`
})

import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`
    CREATE TABLE sandbox_machine (
      environment_id TEXT PRIMARY KEY REFERENCES environment(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      sandbox_id TEXT NOT NULL,
      use TEXT NOT NULL
    )
  `
})

import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE thread ADD COLUMN race_id TEXT`
  yield* sql`CREATE INDEX thread_race_idx ON thread (race_id) WHERE race_id IS NOT NULL`
})

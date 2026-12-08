import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE project ADD COLUMN repository_folders TEXT NOT NULL DEFAULT '[]'`
  yield* sql`ALTER TABLE project ADD COLUMN ignored_repositories TEXT NOT NULL DEFAULT '[]'`
})

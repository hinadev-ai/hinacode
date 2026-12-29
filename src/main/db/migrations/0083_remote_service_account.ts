import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE remote_service ADD COLUMN account TEXT`
  yield* sql`PRAGMA secure_delete = ON`
  yield* sql`
    UPDATE remote_service
    SET asks = CASE WHEN tools = '[]' THEN asks ELSE json_insert(asks, '$[#]', '') END, tools = '[]', allowed = '{}'
  `
  yield* sql`PRAGMA secure_delete = OFF`
})

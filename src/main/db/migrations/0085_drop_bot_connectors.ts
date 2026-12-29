import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`DROP TABLE IF EXISTS bot_event`
  yield* sql`DROP TABLE IF EXISTS bot_request`
  yield* sql`DROP TABLE IF EXISTS bot_conversation`
  yield* sql`DROP TABLE IF EXISTS bot_connector`
  yield* sql`DELETE FROM setting WHERE key LIKE 'secret.bot.%'`
})

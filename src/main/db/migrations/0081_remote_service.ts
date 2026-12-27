import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE remote_service (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    url TEXT NOT NULL,
    auth TEXT NOT NULL CHECK (auth IN ('oauth', 'none')),
    tools TEXT NOT NULL DEFAULT '[]',
    allowed TEXT NOT NULL DEFAULT '{}',
    asks TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  )`
})

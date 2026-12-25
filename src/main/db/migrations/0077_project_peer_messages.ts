import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE project ADD COLUMN peer_messages INTEGER NOT NULL DEFAULT 0`
  yield* sql`CREATE TABLE project_peer_count (
    first_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    second_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    count INTEGER NOT NULL,
    PRIMARY KEY (first_id, second_id)
  )`
})

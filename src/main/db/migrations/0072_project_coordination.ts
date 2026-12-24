import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE project ADD COLUMN paused INTEGER NOT NULL DEFAULT 0`
  yield* sql`ALTER TABLE project ADD COLUMN placement TEXT`
  yield* sql`ALTER TABLE project ADD COLUMN thread_model TEXT`
  yield* sql`ALTER TABLE project ADD COLUMN archived_at TEXT`
  yield* sql`ALTER TABLE thread ADD COLUMN owner_project_id TEXT`
  yield* sql`ALTER TABLE thread ADD COLUMN project_brief TEXT`
  yield* sql`ALTER TABLE routine ADD COLUMN owner_project_id TEXT`
  yield* sql`UPDATE thread
    SET owner_project_id = (
      SELECT creator.project_id
      FROM thread creator
      JOIN project owner ON owner.id = creator.project_id
      WHERE creator.id = substr(thread.created_by, 8)
        AND owner.kind = 'bot'
        AND creator.project_id != thread.project_id
    )
    WHERE thread.created_by LIKE 'thread:%'`
})

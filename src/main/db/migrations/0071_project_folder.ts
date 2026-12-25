import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE project_folder (
    project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    folder_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    PRIMARY KEY (project_id, folder_id)
  )`
  yield* sql`INSERT INTO project_folder (project_id, folder_id)
    SELECT bot.id, folder.id FROM project bot JOIN project folder ON folder.kind = 'folder'
    WHERE bot.kind = 'bot'`
})

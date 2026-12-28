import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const paused = sql`(SELECT id FROM project WHERE paused = 1)`
  yield* sql`
    UPDATE thread
    SET last_stop = json_set(coalesce(last_stop, '{"seq":0,"reason":null,"askedBy":null}'),
      '$.askedBy', 'user', '$.askedAt', unixepoch() * 1000)
    WHERE project_id IN ${paused} AND status = 'idle' AND json_extract(last_stop, '$.askedBy') IS NULL
  `
  yield* sql`UPDATE routine SET next_run_at = NULL WHERE project_id IN ${paused} OR owner_project_id IN ${paused}`
  yield* sql`UPDATE project SET paused = 0 WHERE paused = 1`
})

import { rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`DROP TABLE IF EXISTS pipeline_stage_run`
  yield* sql`DROP TABLE IF EXISTS pipeline_run`
  yield* sql`DROP TABLE IF EXISTS pipeline`
  yield* sql`UPDATE thread SET created_by = 'user' WHERE created_by LIKE 'pipeline:%'`

  const [main] = yield* sql<{ readonly file: string }>`SELECT file FROM pragma_database_list WHERE name = 'main'`
  if (!main?.file) return
  const snapshots = join(dirname(main.file), "pipeline-objects")
  yield* Effect.tryPromise(() => rm(snapshots, { recursive: true, force: true })).pipe(
    Effect.catch((error) => Effect.logWarning("could not delete the Pipelines snapshots", snapshots, error)),
  )
})

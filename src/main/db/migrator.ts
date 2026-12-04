/// <reference types="vite/client" />
import { Effect } from "effect"
import { Migrator, type SqlClient } from "effect/sql"

const modules = import.meta.glob<Effect.Effect<void, unknown, SqlClient.SqlClient>>("./migrations/[0-9]*.ts", {
  eager: true,
  import: "default",
})

const migrationKey = (path: string) => path.replace(/^.*\/0*(\d+_[^/.]+)\.ts$/, "$1")

const run = Migrator.make({})

export const runMigrations = run({
  loader: Migrator.fromRecord(
    Object.fromEntries(Object.entries(modules).map(([path, migration]) => [migrationKey(path), migration])),
  ),
}).pipe(
  Effect.tap((ran) =>
    ran.length === 0 ? Effect.void : Effect.logInfo(`migrations ran up to ${ran.at(-1)?.join("_")}`),
  ),
)

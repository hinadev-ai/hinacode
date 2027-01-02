import { randomUUID } from "node:crypto"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import { SandboxKept, SandboxProvider, SandboxUse } from "../../../shared/domain.ts"
import { nowIso } from "../clock.ts"
import { type PersistenceError, persistence } from "../errors.ts"

export const SandboxRecord = Schema.Struct({
  id: Schema.String,
  provider: SandboxProvider,
  sandboxId: Schema.NullOr(Schema.String),
  environmentId: Schema.NullOr(Schema.String),
  use: SandboxUse,
  projectId: Schema.NullOr(Schema.String),
  phase: Schema.Literals(["starting", "ready", "deleting"]),
  baseline: Schema.NullOr(Schema.fromJsonString(Schema.Array(Schema.String))),
  kept: Schema.NullOr(Schema.fromJsonString(SandboxKept)),
  githubLoginSent: Schema.BooleanFromBit,
  createdAt: Schema.String,
})
export type SandboxRecord = typeof SandboxRecord.Type

type Fresh = Pick<SandboxRecord, "provider" | "use" | "projectId">
type Patch = Partial<
  Pick<SandboxRecord, "sandboxId" | "environmentId" | "phase" | "baseline" | "kept" | "githubLoginSent">
>

export class SandboxRecords extends Context.Service<
  SandboxRecords,
  {
    readonly all: Effect.Effect<ReadonlyArray<SandboxRecord>, PersistenceError>
    readonly ofEnvironment: (environmentId: string) => Effect.Effect<SandboxRecord | undefined, PersistenceError>
    readonly add: (
      record: Fresh & Pick<SandboxRecord, "phase" | "sandboxId" | "environmentId">,
    ) => Effect.Effect<SandboxRecord, PersistenceError>
    readonly patch: (id: string, patch: Patch) => Effect.Effect<void, PersistenceError>
    readonly drop: (id: string) => Effect.Effect<void, PersistenceError>
    readonly inHand: Set<string>
  }
>()("hinacode/SandboxRecords") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const failed = persistence("sandboxes.records")
  const encode = Schema.encodeEffect(SandboxRecord)
  const encodeBaseline = Schema.encodeEffect(SandboxRecord.fields.baseline)
  const encodeKept = Schema.encodeEffect(SandboxRecord.fields.kept)

  const inHand = new Set<string>()

  const findAll = SqlSchema.findAll({
    Request: Schema.Void,
    Result: SandboxRecord,
    execute: () => sql`SELECT * FROM sandbox_machine ORDER BY created_at, rowid`,
  })
  const findByEnvironment = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: SandboxRecord,
    execute: (environmentId) => sql`SELECT * FROM sandbox_machine WHERE environment_id = ${environmentId}`,
  })

  return SandboxRecords.of({
    all: findAll(undefined).pipe(Effect.mapError(failed)),
    ofEnvironment: (environmentId) =>
      findByEnvironment(environmentId).pipe(Effect.map(Option.getOrUndefined), Effect.mapError(failed)),
    add: (fresh) =>
      Effect.gen(function* () {
        const record: SandboxRecord = {
          id: randomUUID(),
          ...fresh,
          baseline: null,
          kept: null,
          githubLoginSent: false,
          createdAt: yield* nowIso,
        }
        if (record.phase === "starting") inHand.add(record.id)
        yield* sql`
          DELETE FROM sandbox_machine
          WHERE environment_id = ${record.environmentId}
            OR (provider = ${record.provider} AND sandbox_id = ${record.sandboxId})
        `
        yield* sql`INSERT INTO sandbox_machine ${sql.insert(yield* encode(record))}`
        return record
      }).pipe(sql.withTransaction, Effect.mapError(failed)),
    patch: (id, { baseline, kept, githubLoginSent, ...plain }) =>
      Effect.gen(function* () {
        const row = {
          ...plain,
          ...(baseline !== undefined && { baseline: yield* encodeBaseline(baseline) }),
          ...(kept !== undefined && { kept: yield* encodeKept(kept) }),
          ...(githubLoginSent !== undefined && { githubLoginSent: Number(githubLoginSent) }),
        }
        yield* sql`UPDATE sandbox_machine SET ${sql.update(row)} WHERE id = ${id}`
      }).pipe(Effect.mapError(failed)),
    drop: (id) => sql`DELETE FROM sandbox_machine WHERE id = ${id}`.pipe(Effect.asVoid, Effect.mapError(failed)),
    inHand,
  })
})

export const layer = Layer.effect(SandboxRecords, make)

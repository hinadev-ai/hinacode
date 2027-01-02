import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { Effect, Exit, Predicate, PubSub, Schema, type Scope, Semaphore, Stream } from "effect"
import { applySettingsPatch, type SettingsPatch } from "../../shared/domain.ts"
import { type PersistenceError, persistence } from "./errors.ts"

export interface SettingStore<A> {
  readonly get: Effect.Effect<A, PersistenceError>
  readonly set: (patch: SettingsPatch<A>) => Effect.Effect<A, PersistenceError>
  readonly changes: Effect.Effect<Stream.Stream<A>, never, Scope.Scope>
}

interface SettingFiles<A> {
  readonly path: string
  readonly own?: { readonly [K in keyof A]?: string }
}

const fileStamp = (path: string): string => {
  // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- stat-validated cache key avoids re-reading unchanged settings files
  const stats = statSync(path, { bigint: true, throwIfNoEntry: false })
  if (stats === undefined) return "missing"
  return `${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`
}

const readJson = (path: string) =>
  Effect.try({
    try: () => {
      // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- settings cache only reads on cache miss
      if (!existsSync(path)) return undefined
      // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- settings cache only reads on cache miss
      return JSON.parse(readFileSync(path, "utf8")) as unknown
    },
    catch: persistence(`read ${path}`),
  })

const writeJson = (path: string, value: unknown) =>
  Effect.try({
    try: () => {
      // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- serialized atomic settings write behind semaphore
      mkdirSync(dirname(path), { recursive: true })
      const temp = `${path}.${randomUUID()}.tmp`
      // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- serialized atomic settings write behind semaphore
      writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`)
      // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- serialized atomic settings write behind semaphore
      renameSync(temp, path)
    },
    catch: persistence(`write ${path}`),
  })

const readObject = (path: string) =>
  Effect.flatMap(readJson(path), (value) =>
    value === undefined || Predicate.isObject(value)
      ? Effect.succeed((value ?? {}) as Record<string, unknown>)
      : Effect.fail(persistence(`read ${path}`)(new Error("Expected a JSON object"))),
  )

const broken = (error: PersistenceError) => Effect.logWarning(`${error.message}, using defaults`, error.cause)

export const makeSettingStore = <A extends Record<string, unknown>>(
  schema: Schema.Codec<A, unknown> & { readonly fields: { readonly [key: string]: Schema.Codec<unknown, unknown> } },
  defaults: A,
  { path, own = {} }: SettingFiles<A>,
) =>
  Effect.gen(function* () {
    const written = yield* PubSub.unbounded<A>()
    const writes = yield* Semaphore.make(1)
    const ownFiles = Object.entries(own).filter((entry): entry is [string, string] => entry[1] !== undefined)
    const ownKeys = new Set(ownFiles.map(([key]) => key))
    const watchedPaths = [path, ...ownFiles.map(([, file]) => file)]
    const files = watchedPaths.join(" and ")
    const decode = Schema.decodeUnknownEffect(schema)
    const fieldDecoders = new Map(
      Object.keys(defaults).map((key) => [key, Schema.decodeUnknownEffect(schema.fields[key]!)] as const),
    )

    let cached: { readonly stamp: string; readonly value: A } | undefined

    const currentStamp = () =>
      Effect.sync(() => {
        try {
          return watchedPaths.map(fileStamp).join("|")
        } catch {
          return undefined
        }
      })

    const decodes = (key: string, value: unknown) =>
      Effect.map(Effect.exit(fieldDecoders.get(key)!(value)), Exit.isSuccess)

    const get = Effect.gen(function* () {
      const stamp = yield* currentStamp()
      if (stamp !== undefined && cached !== undefined && cached.stamp === stamp) return cached.value

      const stored = yield* readObject(path).pipe(
        Effect.catch((error) => Effect.as(broken(error), {} as Record<string, unknown>)),
      )
      for (const [key, file] of ownFiles) {
        const value = yield* readJson(file).pipe(Effect.catch((error) => Effect.as(broken(error), undefined)))
        if (value !== undefined) stored[key] = value
      }
      const merged = yield* Effect.forEach(Object.entries(defaults), ([key, fallback]) =>
        Effect.gen(function* () {
          const value = stored[key]
          if (value === undefined) return [key, fallback] as const
          const laid = Predicate.isObject(fallback) && Predicate.isObject(value) ? { ...fallback, ...value } : value
          if (yield* decodes(key, laid)) return [key, laid] as const
          yield* Effect.logWarning(`${files}: ${key} is not a valid value, using its default`)
          return [key, fallback] as const
        }),
      ).pipe(Effect.map(Object.fromEntries))
      const decoded = yield* decode(merged).pipe(Effect.mapError(persistence(`decode ${files}`)))
      if (stamp !== undefined) cached = { stamp, value: decoded }
      return decoded
    })

    const set = (patch: SettingsPatch<A>) =>
      Effect.gen(function* () {
        const entries = Object.entries(patch).filter(([, value]) => value !== undefined)
        const shared = entries.filter(([key]) => !ownKeys.has(key))
        if (shared.length > 0) {
          const stored = yield* readObject(path)
          const next: Record<string, unknown> = applySettingsPatch(
            yield* get,
            Object.fromEntries(shared) as SettingsPatch<A>,
          )
          yield* writeJson(path, { ...stored, ...Object.fromEntries(shared.map(([key]) => [key, next[key]])) })
        }
        for (const [key, file] of ownFiles) {
          if (patch[key] === undefined) continue
          yield* readJson(file)
          yield* writeJson(file, patch[key])
        }
        cached = undefined
        const next = yield* get
        yield* PubSub.publish(written, next)
        return next
      }).pipe(writes.withPermit)

    const store: SettingStore<A> = { get, set, changes: Effect.map(PubSub.subscribe(written), Stream.fromSubscription) }
    return store
  })

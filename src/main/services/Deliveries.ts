import { Context, Deferred, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { nowIso } from "./clock.ts"
import { type PersistenceError, persistence } from "./errors.ts"
import { Messages } from "./Messages.ts"
import { Threads } from "./Threads.ts"

export class Deliveries extends Context.Service<
  Deliveries,
  {
    readonly once: <E, R>(
      message: { readonly id: string; readonly threadId: string },
      accept: Effect.Effect<void, E, R>,
    ) => Effect.Effect<void, E | PersistenceError, R>
  }
>()("hinacode/Deliveries") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const messages = yield* Messages
  const threads = yield* Threads
  const accepting = new Map<string, unknown>()

  const hasReceipt = (id: string) =>
    sql`SELECT 1 FROM delivered_message WHERE id = ${id}`.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError(persistence("deliveries.has")),
    )

  const isQueued = (threadId: string, id: string) =>
    threads.get(threadId).pipe(
      Effect.map(({ queue }) => queue.some((queued) => queued.id === id)),
      Effect.catchTag("NotFoundError", () => Effect.succeed(false)),
    )

  const wasAccepted = ({ id, threadId }: { readonly id: string; readonly threadId: string }) =>
    Effect.gen(function* () {
      return (yield* hasReceipt(id)) || (yield* messages.has(id)) || (yield* isQueued(threadId, id))
    })

  const record = (id: string) =>
    Effect.gen(function* () {
      yield* sql`INSERT OR IGNORE INTO delivered_message ${sql.insert({ id, deliveredAt: yield* nowIso })}`
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("could not record a delivered message", cause)))

  const once: typeof Deliveries.Service.once = <E, R>(
    message: { readonly id: string; readonly threadId: string },
    accept: Effect.Effect<void, E, R>,
  ) =>
    Effect.suspend((): Effect.Effect<void, E | PersistenceError, R> => {
      const running = accepting.get(message.id) as Deferred.Deferred<void, E | PersistenceError> | undefined
      if (running !== undefined) return Deferred.await(running)
      const settled = Deferred.makeUnsafe<void, E | PersistenceError>()
      accepting.set(message.id, settled)
      return wasAccepted(message).pipe(
        Effect.flatMap((accepted) => (accepted ? Effect.void : accept)),
        Effect.tap(() => record(message.id)),
        Effect.onExit((exit) =>
          Effect.sync(() => {
            accepting.delete(message.id)
            Deferred.doneUnsafe(settled, exit)
          }),
        ),
      )
    })

  return Deliveries.of({ once })
})

export const layer = Layer.effect(Deliveries, make)

import { Effect, Layer, Schedule } from "effect"
import { SqlClient } from "effect/sql"
import { putAwayThreadId } from "../../../shared/contract.ts"
import { RemoteAccess } from "../../remote/access.ts"
import type { Environments } from "../Environments.ts"
import { PushBroadcast } from "../Events.ts"
import { Settings } from "../Settings.ts"
import { callHub } from "./hub.ts"

const CLAIM_EVERY = "5 seconds"
const CLAIM_TIMEOUT = "10 seconds"

export const hubClaimsLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const settings = yield* Settings
    const broadcast = yield* PushBroadcast
    const { identity } = yield* RemoteAccess
    const runFork = Effect.runForkWith(yield* Effect.context<RemoteAccess | Environments>())
    const client = { id: identity.id, name: identity.name }
    const left = new Set<string>()
    let current: string | undefined
    let running = false
    let again = false

    const claim = (hub: string, threads: ReadonlyArray<{ id: string; title: string | null }>) =>
      callHub(hub, "devices.claim", { client, threads }).pipe(Effect.timeout(CLAIM_TIMEOUT))

    const tick = Effect.gen(function* () {
      const { experimental } = yield* settings.get
      if (!experimental.devices) return
      const hub = experimental.devicesOn ?? undefined
      if (current !== undefined && current !== hub) left.add(current)
      current = hub
      if (hub !== undefined) left.delete(hub)
      for (const leftHub of left) {
        yield* claim(leftHub, []).pipe(Effect.andThen(Effect.sync(() => left.delete(leftHub))), Effect.ignore)
      }
      if (hub === undefined) return
      const threads = yield* sql<{ id: string; title: string | null }>`
        SELECT id, title FROM thread WHERE status != 'archived' AND settled_at IS NULL
      `
      yield* claim(hub, threads).pipe(Effect.ignore)
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("device hub claim failed", cause)))

    const runTick = Effect.suspend(() => {
      if (running) {
        again = true
        return Effect.void
      }
      running = true
      again = true
      return Effect.whileLoop({
        while: () => again,
        body: () =>
          Effect.sync(() => {
            again = false
          }).pipe(Effect.andThen(tick)),
        step: () => undefined,
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            running = false
          }),
        ),
      )
    })

    yield* broadcast.subscribe((event) => {
      if (putAwayThreadId(event) !== undefined) runFork(runTick)
    })

    yield* runTick.pipe(Effect.schedule(Schedule.spaced(CLAIM_EVERY)), Effect.forkScoped)
  }),
)

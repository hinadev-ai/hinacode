import { createHmac } from "node:crypto"
import { type ClientRequest, request as httpRequest } from "node:http"
import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { BODY_TIMEOUT, MAX_BODIES_AT_ONCE, webhookServer } from "./webhook.ts"
import { newWebhookSecret } from "./webhookAuth.ts"

const BODY = "a body sent in two parts"
const sign = (secret: string) => `sha256=${createHmac("sha256", secret).update(BODY).digest("hex")}`

const serve = Effect.gen(function* () {
  const listening = yield* Deferred.make<number>()
  const state = { secret: newWebhookSecret(), secretReads: 0, delivered: 0 }
  yield* Layer.launch(
    webhookServer(
      { host: "127.0.0.1", port: 0 },
      {
        secret: () =>
          Effect.sync(() => {
            state.secretReads += 1
            return state.secret
          }),
        lookup: () => Effect.succeed({ enabled: true, webhookFilter: null }),
        firstEvent: (_id, _key, event) => Effect.succeed(event),
        deliver: () =>
          Effect.sync(() => {
            state.delivered += 1
            return { kind: "duplicate", runId: "run" } as const
          }),
        onListening: (port) => {
          if (port !== null) Effect.runSync(Deferred.succeed(listening, port))
        },
      },
    ),
  ).pipe(Effect.forkScoped)
  return { port: yield* Deferred.await(listening), state }
})

const open = (port: number, signature: string) => {
  const request: ClientRequest = httpRequest({
    host: "127.0.0.1",
    port,
    path: "/hooks/routines/a",
    method: "POST",
    agent: false,
    headers: { "x-hub-signature-256": signature, "content-length": BODY.length },
  })
  const status = new Promise<number | "closed">((resolve) => {
    request.on("response", (response) => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    request.on("error", () => resolve("closed"))
  })
  request.write(BODY.slice(0, 5))
  return {
    status: Effect.promise(() => status),
    finish: () => request.end(BODY.slice(5)),
    leave: () => request.destroy(),
  }
}

const until = (done: () => boolean) => Effect.sync(done).pipe(Effect.repeat({ until: (reached) => reached }))

describe("webhook requests that are still sending their body", () => {
  it.effect("fail when the secret is rotated before the body ends", () =>
    Effect.gen(function* () {
      const { port, state } = yield* serve
      const held = open(port, sign(state.secret))
      yield* until(() => state.secretReads > 0)
      state.secret = newWebhookSecret()
      held.finish()
      expect(yield* held.status).toBe(401)
      expect(state.delivered).toBe(0)
    }),
  )

  it.effect("are limited in number and in time, and then make room again", () =>
    Effect.gen(function* () {
      const { port, state } = yield* serve
      const signature = sign(state.secret)
      const held = Array.from({ length: MAX_BODIES_AT_ONCE }, () => open(port, signature))
      yield* until(() => state.secretReads === MAX_BODIES_AT_ONCE)
      expect(yield* open(port, signature).status).toBe(503)

      yield* TestClock.adjust(BODY_TIMEOUT)
      expect(new Set(yield* Effect.all(held.map(({ status }) => status)))).toEqual(new Set(["closed"]))

      const gone = Array.from({ length: MAX_BODIES_AT_ONCE }, () => open(port, signature))
      yield* until(() => state.secretReads === 2 * MAX_BODIES_AT_ONCE + 1)
      for (const { leave } of gone) leave()
      yield* Effect.all(gone.map(({ status }) => status))

      const late = Array.from({ length: MAX_BODIES_AT_ONCE }, () => open(port, signature))
      yield* until(() => state.secretReads === 3 * MAX_BODIES_AT_ONCE + 1)
      for (const { finish } of late) finish()
      expect(new Set(yield* Effect.all(late.map(({ status }) => status)))).toEqual(new Set([200]))
      expect(state.delivered).toBe(MAX_BODIES_AT_ONCE)
    }),
  )

  it.effect("are refused before the body when a GitHub signature is malformed", () =>
    Effect.gen(function* () {
      const { port, state } = yield* serve
      expect(yield* open(port, "sha256=nope").status).toBe(401)
      expect(state.secretReads).toBe(0)
    }),
  )
})

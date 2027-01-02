import { createHmac } from "node:crypto"
import { type ClientRequest, request as httpRequest } from "node:http"
import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Layer } from "effect"
import { webhookServer } from "./webhook.ts"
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
  const status = new Promise<number>((resolve, reject) => {
    request.on("response", (response) => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    request.on("error", reject)
  })
  request.write(BODY.slice(0, 5))
  return { status: Effect.promise(() => status), finish: () => request.end(BODY.slice(5)) }
}

const until = (done: () => boolean) =>
  Effect.promise(() => new Promise((resolve) => setImmediate(resolve))).pipe(Effect.repeat({ until: done }))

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
})

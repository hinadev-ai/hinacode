import { createServer } from "node:http"
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import { ByteSize, Clock, Effect, Layer } from "effect"
import { HttpIncomingMessage, HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import type { RoutineRun, RoutineWebhookFilter } from "../../../shared/domain.ts"
import { readCredential, verify } from "./webhookAuth.ts"
import { evaluateWebhook, githubEvent, isGitHubPing } from "./webhookFilter.ts"

export const HOOK_PATH_PREFIX = "/hooks/routines/"
export const hookPath = (routineId: string) => `${HOOK_PATH_PREFIX}${routineId}`

export const isRoutineHookPath = (url: string | undefined) => {
  if (url === undefined) return false
  const path = url.split("?", 1)[0]!
  return (
    path.startsWith(HOOK_PATH_PREFIX) &&
    path.length > HOOK_PATH_PREFIX.length &&
    !path.slice(HOOK_PATH_PREFIX.length).includes("/")
  )
}

export interface WebhookRoutineInfo {
  readonly enabled: boolean
  readonly webhookFilter: RoutineWebhookFilter | null
}

export type WebhookOutcome =
  | { readonly kind: "run"; readonly run: RoutineRun }
  | { readonly kind: "duplicate"; readonly runId: string }
  | { readonly kind: "rate_limited" }

export interface WebhookHandlers {
  readonly secret: (routineId: string) => Effect.Effect<string | undefined>
  readonly lookup: (routineId: string) => Effect.Effect<WebhookRoutineInfo | undefined>
  readonly firstEvent: (routineId: string, deliveryKey: string, event: string) => Effect.Effect<string>
  readonly deliver: (
    routineId: string,
    body: string | null,
    deliveryKey: string | null,
  ) => Effect.Effect<WebhookOutcome>
  readonly onListening: (port: number | null) => void
}

const MAX_BODY_BYTES = 1024 * 1024

const json = (body: unknown, status: number) => HttpServerResponse.jsonUnsafe(body, { status })

const unauthorized = () => json({ error: "unauthorized" }, 401)

const handleHook = (handlers: WebhookHandlers) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const { id } = yield* HttpRouter.params
    const credential = readCredential(request.headers)
    const secret = id === undefined || credential === null ? undefined : yield* handlers.secret(id)
    if (id === undefined || credential === null || secret === undefined) return unauthorized()
    if (Number(request.headers["content-length"]) > MAX_BODY_BYTES) return json({ error: "body_too_large" }, 413)
    const raw = new Uint8Array(yield* request.arrayBuffer)
    const verified = verify(secret, credential, raw, yield* Clock.currentTimeMillis)
    if (verified === null) return unauthorized()

    const routine = yield* handlers.lookup(id)
    if (routine === undefined) return json({ error: "unknown_routine" }, 404)
    const { deliveryKey } = verified
    const event = githubEvent(request.headers) ?? ""
    if (deliveryKey !== null && (yield* handlers.firstEvent(id, deliveryKey, event)) !== event) {
      return json({ error: "event_changed" }, 409)
    }
    if (isGitHubPing(request.headers)) {
      return json({ ok: true, ignored: true, reason: "github_ping", pong: true }, 200)
    }
    if (!routine.enabled) return json({ error: "routine_disabled" }, 409)

    const body = new TextDecoder().decode(raw)
    const evaluated = evaluateWebhook(routine.webhookFilter, request.headers, body)
    if (evaluated.kind === "invalid") return json({ error: evaluated.error }, 400)
    if (evaluated.kind === "ignore") {
      return json(
        {
          ok: true,
          ignored: true,
          reason: evaluated.reason,
          ...(evaluated.pong ? { pong: true } : {}),
        },
        200,
      )
    }

    const outcome = yield* handlers.deliver(id, evaluated.payload, deliveryKey)
    if (outcome.kind === "duplicate") {
      return json({ runId: outcome.runId, threadId: null, skipped: true, reason: "already_delivered" }, 200)
    }
    if (outcome.kind === "rate_limited") return json({ error: "too_many_runs" }, 429)
    const { run } = outcome
    switch (run.status) {
      case "started":
        return json({ runId: run.id, threadId: run.threadId }, 202)
      case "skipped":
        return json({ runId: run.id, threadId: null, skipped: true, reason: run.error }, 200)
      case "failed":
        return json({ runId: run.id, error: run.error }, 500)
    }
  }).pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_BODY_BYTES)),
    Effect.catchTag("HttpServerError", () => Effect.succeed(json({ error: "unreadable_body" }, 400))),
  )

const reportListening = (onListening: (port: number | null) => void) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const { address } = yield* HttpServer.HttpServer
      if (address._tag === "UnixPathAddress") return yield* Effect.die("webhook server must listen on TCP")
      yield* Effect.acquireRelease(
        Effect.sync(() => onListening(address.port)),
        () => Effect.sync(() => onListening(null)),
      )
    }),
  )

export const webhookServer = (address: { readonly host: string; readonly port: number }, handlers: WebhookHandlers) => {
  const http = HttpRouter.serve(HttpRouter.add("POST", "/hooks/routines/:id", handleHook(handlers)), {
    disableListenLog: true,
    disableLogger: true,
  }).pipe(Layer.provideMerge(NodeHttpServer.layer(createServer, address)))
  return reportListening(handlers.onListening).pipe(Layer.provide(http))
}

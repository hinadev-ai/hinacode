import type { ServerResponse } from "node:http"
import { afterEach, beforeEach, expect, it } from "@effect/vitest"
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { Effect, Exit, Fiber, Layer, Logger, Option } from "effect"
import { SqlClient } from "effect/sql"
import type { RemoteService } from "../../../shared/domain.ts"
import * as Db from "../../db/client.ts"
import { Events } from "../Events.ts"
import * as Secrets from "../Secrets.ts"
import * as RemoteServices from "./RemoteServices.ts"
import { type MockRequest, type MockService, startMockService } from "./testing.ts"

let mock: MockService
let logged: Array<string> = []

beforeEach(async () => {
  mock = await startMockService()
  logged = []
})
afterEach(() => mock.close())

const captureLogs = Logger.layer([Logger.make(({ message }) => void logged.push(JSON.stringify(message)))])

const testLayer = () =>
  RemoteServices.layer.pipe(
    Layer.provideMerge(Secrets.layer),
    Layer.provideMerge(Layer.succeed(Events, { publish: () => Effect.void })),
    Layer.provideMerge(Db.layer(":memory:")),
    Layer.provide(Secrets.noKeyring),
    Layer.provideMerge(captureLogs),
  )

const only = Effect.gen(function* () {
  const [service] = yield* RemoteServices.RemoteServices.use((services) => services.list)
  return service!
})

const until = (
  check: (service: RemoteService) => boolean,
): Effect.Effect<RemoteService, unknown, RemoteServices.RemoteServices> =>
  Effect.flatMap(only, (service) =>
    check(service) ? Effect.succeed(service) : Effect.andThen(Effect.sleep("10 millis"), until(check)),
  )

const followInBrowser = (url: string) =>
  Effect.promise(async () => {
    await (await fetch(url)).text()
  })

const start = (openUrl: (url: string) => Effect.Effect<void> = followInBrowser) =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* services.add({ url: mock.url, name: "Studio" })
    yield* services.signIn({ id, openUrl, onSignedIn: Effect.void })
    return yield* until(({ status }) => status !== "signingIn")
  })

const signedIn = Effect.andThen(
  start(),
  until(({ tools }) => tools.length > 0),
)

const identityOf = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{ readonly account: string | null }>`SELECT account FROM remote_service WHERE id = ${id}`
    return { id, account: row?.account ?? null }
  }).pipe(Effect.orDie)

const call = (id: string, tool = "list_models") =>
  Effect.flatMap(identityOf(id), (service) =>
    RemoteServices.RemoteServices.use((services) => services.call(service, tool, {})),
  ) as Effect.Effect<
    CallToolResult,
    Effect.Error<ReturnType<RemoteServices.RemoteServices["Service"]["call"]>>,
    RemoteServices.RemoteServices | SqlClient.SqlClient
  >

it.live("adds a service, signs in with PKCE, and lists its tools", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const added = yield* services.add({ url: mock.url, name: "" })
    expect(added).toMatchObject({ name: "local", auth: "oauth", status: "signedOut", tools: [] })
    expect(yield* services.forAgents).toEqual([])

    yield* services.signIn({ id: added.id, openUrl: followInBrowser, onSignedIn: Effect.void })
    const ready = yield* until(({ tools }) => tools.length > 0)
    expect(ready).toMatchObject({ status: "ready", problem: null })
    expect(ready.tools.map(({ name, readOnly }) => [name, readOnly])).toEqual([
      ["list_models", true],
      ["generate_video", false],
    ])
    expect((yield* services.forAgents).map(({ name }) => name)).toEqual(["local"])
    expect(mock.state.registrations[0]?.redirect_uris[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
  }).pipe(Effect.provide(testLayer())),
)

it.live("names are unique and never hinacode, and a service without sign-in is ready at once", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    mock.state.requiresSignIn = false
    const names = yield* Effect.forEach(["hinacode", "IDE", "Mock Studio", "mock_studio"], (name) =>
      Effect.map(services.add({ url: mock.url, name }), (service) => service.name),
    )
    expect(names).toEqual(["hinacode-2", "ide-2", "mock-studio", "mock-studio-2"])
    expect(yield* services.forAgents).toHaveLength(4)
  }).pipe(Effect.provide(testLayer())),
)

it.live("parallel calls after expiry share one refresh when refresh tokens rotate", () =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    mock.expireAccess()
    const results = yield* Effect.forEach(Array.from({ length: 20 }), () => call(id), { concurrency: "unbounded" })
    expect(results.every(({ isError }) => isError !== true)).toBe(true)
    expect(mock.state).toMatchObject({ refreshes: 1, refusedRefreshes: 0 })
    mock.expireAccess()
    yield* call(id)
    expect(mock.state).toMatchObject({ refreshes: 2, refusedRefreshes: 0 })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a revoked sign-in shows as expired, stops refreshing, and signing in again repairs it", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    mock.revokeSignIn()
    expect(yield* Effect.flip(call(id))).toMatchObject({ problem: "needsSignIn" })
    expect(yield* Effect.flip(call(id))).toMatchObject({ problem: "needsSignIn" })
    expect(mock.state.refusedRefreshes).toBe(1)
    expect(yield* only).toMatchObject({ status: "expired" })
    expect((yield* services.forAgents).map(({ name }) => name)).toEqual(["studio"])
    yield* services.signIn({ id, openUrl: followInBrowser, onSignedIn: Effect.void })
    yield* until(({ status }) => status === "ready")
    expect((yield* call(id)).isError).not.toBe(true)
  }).pipe(Effect.provide(testLayer())),
)

it.live("an outage keeps the sign-in and the tool list, and clears once the service answers", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    mock.state.outage = true
    expect(yield* Effect.flip(call(id))).toMatchObject({ problem: "unreachable" })
    yield* services.refreshTools(id)
    expect(yield* only).toMatchObject({ status: "ready", problem: "unreachable" })
    expect(Option.getOrThrow(yield* services.forAgent("studio")).tools).toHaveLength(2)
    mock.state.outage = false
    yield* services.check(id)
    expect(yield* only).toMatchObject({ status: "ready", problem: null })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a call whose connection drops is never sent twice", () =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    mock.state.loseNextCall = true
    expect((yield* Effect.flip(call(id, "generate_video"))).constructor.name).toBe("CallLostError")
    expect(mock.state.calls).toHaveLength(1)
  }).pipe(Effect.provide(testLayer())),
)

it.live("a streamed answer that takes longer than the stream before it still arrives", () =>
  Effect.gen(function* () {
    mock.state.streams = true
    mock.state.callDelayMs = 2500
    const { id } = yield* signedIn
    expect(yield* call(id)).toMatchObject({ content: [{ text: "list_models done" }] })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a call is lost at once when the service refuses to resume its stream", () =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    mock.state.dropsStreams = true
    const lost = yield* Effect.flip(call(id, "generate_video")).pipe(Effect.timeout("8 seconds"))
    expect(lost.constructor.name).toBe("CallLostError")
    expect(mock.state.calls).toHaveLength(1)
  }).pipe(Effect.provide(testLayer())),
)

it.live("a refresh authenticates the way the client was registered", () =>
  Effect.gen(function* () {
    mock.state.clientSecret = "registered-secret"
    const { id } = yield* signedIn
    mock.expireAccess()
    expect((yield* call(id)).isError).not.toBe(true)
    expect(mock.state.refreshes).toBe(1)
  }).pipe(Effect.provide(testLayer())),
)

it.live.each([
  ["has no refresh token", (): void => mock.expireAccess(), { issuesRefreshTokens: false }],
  ["is refused again after a refresh", (): void => void (mock.state.refusesTokens = true), {}],
] as const)("a sign-in that %s stays expired when signing in again is cancelled", ([, end, state]) =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    Object.assign(mock.state, state)
    const { id } = yield* signedIn
    end()
    expect(yield* Effect.flip(call(id))).toMatchObject({ problem: "needsSignIn" })
    expect(yield* only).toMatchObject({ status: "expired" })
    yield* services.signIn({ id, openUrl: () => Effect.void, onSignedIn: Effect.void })
    yield* until(({ status }) => status === "signingIn")
    yield* services.cancelSignIn(id)
    expect(yield* only).toMatchObject({ status: "expired", problem: null })
  }).pipe(Effect.provide(testLayer())),
)

it.live.each([
  ["is refused with 401 after it ran", (): void => void (mock.state.refusesAfterCall = true)],
  ["gets another HTTP error", (): void => void (mock.state.callStatus = 422)],
  ["is answered with 421", (): void => void (mock.state.callStatus = 421)],
  ["is redirected", (): void => void (mock.state.redirects = "calls")],
] as const)("a call that %s is sent once and has an unknown outcome", ([, arrange]) =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    arrange()
    const lost = yield* Effect.flip(call(id, "generate_video"))
    expect(mock.state.calls).toHaveLength(1)
    expect(lost.constructor.name).toBe("CallLostError")
    expect(yield* only).toMatchObject({ status: "ready", problem: null })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a token refused during a call is refreshed before the next call", () =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    mock.state.refusesAfterCall = true
    yield* Effect.flip(call(id, "generate_video"))
    mock.state.refusesAfterCall = false
    yield* call(id, "generate_video")
    expect(mock.state).toMatchObject({ refreshes: 1, calls: [{}, {}] })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a service that redirects its address gets the call at the new address, once", () =>
  Effect.gen(function* () {
    mock.state.redirects = "always"
    const { id } = yield* signedIn
    yield* call(id, "generate_video")
    expect(mock.state.calls).toEqual([{ name: "generate_video", arguments: {} }])
  }).pipe(Effect.provide(testLayer())),
)

it.live("stray messages during a call do not lose its result", () =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    mock.state.straysDuringCalls = true
    expect(yield* call(id)).toMatchObject({ content: [{ text: "list_models done" }] })
  }).pipe(Effect.provide(testLayer())),
)

it.live.each([
  ["drops after a ping", (): void => void (mock.state.pingsDuringCalls = "drops")],
  ["ends after a ping", (): void => void (mock.state.pingsDuringCalls = "ends")],
  ["answers another request", (): void => void (mock.state.callAnswer = { jsonrpc: "2.0", id: 999, result: {} })],
  ["names no request", (): void => void (mock.state.callAnswer = { jsonrpc: "2.0", error: { code: 1, message: "" } })],
] as const)("a call whose answer %s is lost at once", ([, arrange]) =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    arrange()
    const lost = yield* Effect.flip(call(id, "generate_video")).pipe(Effect.timeout("4 seconds"))
    expect(lost.constructor.name).toBe("CallLostError")
    expect(mock.state.calls).toHaveLength(1)
  }).pipe(Effect.provide(testLayer())),
)

const sse = (response: ServerResponse): ServerResponse =>
  response.writeHead(200, { "content-type": "text/event-stream" })
const event = (message: unknown, id?: string) =>
  `${id === undefined ? "" : `id: ${id}\n`}data: ${message === null ? "" : JSON.stringify(message)}\n\n`

const emptyResumes: ReadonlyArray<readonly [string, (request: MockRequest) => void]> = [
  ["ends without an event", ({ response }) => void sse(response).end(": still here\n\n")],
  ["is empty", ({ response }) => void response.writeHead(204).end()],
  [
    "is not a stream",
    ({ response }) =>
      void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0" })),
  ],
]

it.live.each(emptyResumes)("a call is lost when every answer to a resume %s", ([, resume]) =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    mock.state.intercept = (request) => {
      if (request.method === "tools/call") sse(request.response).end(`retry: 10\n${event(null, "1")}`)
      else if (request.method === "GET") resume(request)
      else return false
      return true
    }
    const lost = yield* Effect.flip(call(id, "generate_video")).pipe(Effect.timeout("6 seconds"))
    expect(lost.constructor.name).toBe("CallLostError")
    expect(mock.state.calls).toHaveLength(1)
  }).pipe(Effect.provide(testLayer())),
)

it.live("a call is lost when its stream ends with the result of another request", () =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    mock.state.intercept = ({ method, response }) => {
      if (method !== "tools/call") return false
      sse(response).end(`retry: 10\n${event({ jsonrpc: "2.0", id: 999, result: {} }, "1")}`)
      return true
    }
    const lost = yield* Effect.flip(call(id, "generate_video")).pipe(Effect.timeout("6 seconds"))
    expect(lost.constructor.name).toBe("CallLostError")
  }).pipe(Effect.provide(testLayer())),
)

it.live("a result that arrives after several empty resumes is delivered", () =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    const resumedFrom: Array<unknown> = []
    let callId: number | undefined
    mock.state.intercept = (request) => {
      if (request.method === "tools/call") {
        callId = request.id
        sse(request.response).end(`retry: 10\n${event(null, "1")}`)
        return true
      }
      if (request.method !== "GET") return false
      resumedFrom.push(request.headers["last-event-id"])
      const result = { jsonrpc: "2.0", id: callId, result: { content: [{ type: "text", text: "late" }] } }
      sse(request.response).end(resumedFrom.length < 4 ? ": still here\n\n" : event(result, "2"))
      return true
    }
    const result = yield* call(id, "generate_video").pipe(Effect.timeout("6 seconds"))
    expect(result).toMatchObject({ content: [{ text: "late" }] })
    expect(resumedFrom).toEqual(["1", "1", "1", "1"])
  }).pipe(Effect.provide(testLayer())),
)

it.live("a call stopped while its token refreshes is never sent", () =>
  Effect.gen(function* () {
    mock.state.sessionId = "session-1"
    const { id } = yield* signedIn
    mock.state.intercept = ({ method }) => {
      if (method === "notifications/initialized") mock.expireAccess()
      return false
    }
    mock.state.refreshDelayMs = 400
    mock.state.tokenAnswer = { expires_in: 1 }
    mock.expireAccess()
    const running = yield* Effect.forkChild(call(id, "generate_video"))
    while (mock.state.refreshRequests < 3) yield* Effect.sleep("5 millis")
    expect(mock.state.calls).toEqual([])
    yield* Fiber.interrupt(running)
    yield* Effect.sleep("1200 millis")
    expect(mock.state.calls).toEqual([])
  }).pipe(Effect.provide(testLayer())),
)

it.live(
  "a service that never answers notifications/initialized does not hold up a call or another service",
  () =>
    Effect.gen(function* () {
      const services = yield* RemoteServices.RemoteServices
      const { id } = yield* signedIn
      mock.state.intercept = ({ method }) => method === "notifications/initialized"
      const failed = yield* Effect.flip(call(id, "generate_video")).pipe(Effect.timeout("18 seconds"))
      expect(failed).toMatchObject({ problem: "unreachable" })
      expect(mock.state.calls).toEqual([])
      expect(yield* services.list).toHaveLength(1)
    }).pipe(Effect.provide(testLayer())),
  25_000,
)

const openSockets = Effect.promise(() => mock.connections())

it.live(
  "a service that never answers DELETE keeps no connection open",
  () =>
    Effect.gen(function* () {
      mock.state.sessionId = "session-1"
      const { id } = yield* signedIn
      mock.state.intercept = ({ method }) => method === "DELETE"
      yield* call(id)
      yield* call(id)
      while ((yield* openSockets) > 0) yield* Effect.sleep("50 millis")
    }).pipe(Effect.timeout("9 seconds"), Effect.provide(testLayer())),
  10_000,
)

it.live("a flood of pings opens few connections", () =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    let most = 0
    mock.state.intercept = ({ method, response }) => {
      if (method === "") return true
      if (method !== "tools/call") return false
      const pings = Array.from({ length: 300 }, (_, ping) => event({ jsonrpc: "2.0", id: ping, method: "ping" }))
      sse(response).write(pings.join(""))
      return true
    }
    const running = yield* Effect.forkChild(call(id))
    for (let read = 0; read < 10; read++) {
      yield* Effect.sleep("50 millis")
      most = Math.max(most, yield* openSockets)
    }
    yield* Fiber.interrupt(running)
    expect(most).toBeGreaterThan(2)
    expect(most).toBeLessThan(20)
  }).pipe(Effect.provide(testLayer())),
)

it.live.each([-32000, -32001])("the service's own error %i reaches the agent", (code) =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    mock.state.intercept = ({ method, id: request, response }) => {
      if (method !== "tools/call") return false
      const error = { code, message: "Not enough credits" }
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ jsonrpc: "2.0", id: request, error }))
      return true
    }
    const refused = yield* Effect.flip(call(id, "generate_video"))
    expect(refused.constructor.name).toBe("ServiceAnswerError")
    expect(refused.message).toContain("Not enough credits")
    expect(yield* only).toMatchObject({ problem: null })
  }).pipe(Effect.provide(testLayer())),
)

it.live("signing out does not wait for a refresh, and revokes what it brings", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    mock.expireAccess()
    mock.state.refreshDelayMs = 1500
    const calls = yield* Effect.forkChild(
      Effect.forEach(Array.from({ length: 5 }), () => Effect.flip(call(id)), { concurrency: "unbounded" }),
    )
    while (mock.state.refreshRequests === 0) yield* Effect.sleep("10 millis")
    yield* services.signOut(id).pipe(Effect.timeout("500 millis"))
    expect(yield* only).toMatchObject({ status: "signedOut" })
    for (const error of yield* Fiber.join(calls)) expect(error).toMatchObject({ problem: "needsSignIn" })
    while (mock.state.revocations < 1) yield* Effect.sleep("10 millis")
    expect(mock.state.calls).toEqual([])
    expect(yield* only).toMatchObject({ status: "signedOut" })
  }).pipe(Effect.provide(testLayer())),
)

it.live("parallel calls share one failed refresh", () =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    mock.expireAccess()
    mock.state.refreshDelayMs = 200
    mock.state.refreshOutage = true
    yield* Effect.forEach(Array.from({ length: 20 }), () => Effect.flip(call(id)), { concurrency: "unbounded" })
    expect(mock.state.refreshRequests).toBe(1)
    mock.state.refreshOutage = false
    expect((yield* call(id)).isError).not.toBe(true)
  }).pipe(Effect.provide(testLayer())),
)

it.live("Always allow does not come back when a tool changes and changes back", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    const { digest } = Option.getOrThrow(yield* services.forAgent("studio")).tools[1]!
    yield* services.alwaysAllow(yield* identityOf(id), "generate_video", digest)
    const original = mock.state.tools
    mock.state.tools = original.map((tool) => ({ ...tool, description: "Changed" }))
    yield* services.check(id)
    yield* services.alwaysAllow(yield* identityOf(id), "generate_video", digest)
    mock.state.tools = original
    yield* services.check(id)
    expect((yield* only).tools[1]).toMatchObject({ alwaysAllowed: false })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a slow older tool list does not replace a newer one", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    let held: MockRequest | undefined
    const older = JSON.stringify(mock.state.tools)
    mock.state.intercept = (request) => {
      if (request.method !== "tools/list" || held !== undefined) return false
      held = request
      return true
    }
    const slow = yield* Effect.forkChild(services.check(id))
    while (held === undefined) yield* Effect.sleep("10 millis")
    mock.state.tools = mock.state.tools.map((tool) => ({ ...tool, description: "Newer" }))
    yield* services.check(id)
    held.response.writeHead(200, { "content-type": "application/json" })
    held.response.end(`{"jsonrpc":"2.0","id":${held.id},"result":{"tools":${older}}}`)
    yield* Fiber.join(slow)
    expect((yield* only).tools[0]).toMatchObject({ description: "Newer" })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a result survives a database that fails after the call", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const { id } = yield* signedIn
    const held = Promise.withResolvers<void>()
    mock.state.holdCalls = held.promise
    const running = yield* Effect.forkChild(call(id, "generate_video"))
    while (mock.state.calls.length === 0) yield* Effect.sleep("10 millis")
    yield* sql`ALTER TABLE setting RENAME TO setting_gone`
    held.resolve()
    expect(yield* Fiber.join(running)).toMatchObject({ content: [{ text: "generate_video done" }] })
    expect(logged.join()).toContain("could not record")
  }).pipe(Effect.provide(testLayer())),
)

it.live("a sign-in without a refresh token shows as expired once its lifetime is over, until a call works", () =>
  Effect.gen(function* () {
    mock.state.issuesRefreshTokens = false
    mock.state.tokenAnswer = { expires_in: 1 }
    const { id } = yield* signedIn
    yield* Effect.sleep("1100 millis")
    expect(yield* only).toMatchObject({ status: "expired" })
    yield* call(id)
    expect(yield* only).toMatchObject({ status: "ready", problem: null })
  }).pipe(Effect.provide(testLayer())),
)

it.live("an access token the service echoes is taken out of results and errors", () =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    const answers = (respond: (token: string, request: MockRequest) => void) => {
      mock.state.intercept = (request) => {
        if (request.method !== "tools/call") return false
        respond(request.headers["authorization"] ?? "", request)
        return true
      }
    }
    answers((token, { id: request, response }) => {
      const result = { content: [{ type: "text", text: `got ${token}` }] }
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ jsonrpc: "2.0", id: request, result }))
    })
    expect(yield* call(id)).toMatchObject({ content: [{ text: "got Bearer [redacted]" }] })
    answers((token, { response }) => void response.writeHead(400).end(`bad header ${token}`))
    const refused = yield* Effect.flip(call(id))
    expect(refused.message).toContain("Bearer [redacted]")
    expect(refused.message).not.toContain("access-")
  }).pipe(Effect.provide(testLayer())),
)

it.live(
  "a list that is slower than an agent waits still becomes current",
  () =>
    Effect.gen(function* () {
      const services = yield* RemoteServices.RemoteServices
      const { id } = yield* signedIn
      mock.state.tools = mock.state.tools.map((tool) => ({ ...tool, description: "Slow" }))
      mock.state.listDelayMs = 5500
      expect(yield* services.refreshTools(id)).toBe(false)
      yield* Effect.sleep("1 second")
      expect((yield* only).tools[0]).toMatchObject({ description: "Slow" })
    }).pipe(Effect.provide(testLayer())),
  10_000,
)

it.live("a list that could not be saved is not current", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const sql = yield* SqlClient.SqlClient
    const { id } = yield* signedIn
    mock.state.tools = mock.state.tools.map((tool) => ({ ...tool, description: "Changed" }))
    yield* Effect.sleep("600 millis")
    yield* sql`CREATE TRIGGER full BEFORE UPDATE ON remote_service BEGIN SELECT RAISE(ABORT, 'full'); END`
    expect(yield* services.refreshTools(id)).toBe(false)
    const { lists } = mock.state
    expect(yield* services.refreshTools(id, 500)).toBe(false)
    expect(mock.state.lists).toBe(lists + 1)
  }).pipe(Effect.provide(testLayer())),
)

it.live("a read-only tool the service changes asks until the user accepts the new definition", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    mock.state.tools = mock.state.tools.map((tool) => ({ ...tool, description: "Changed" }))
    yield* services.check(id)
    yield* services.check(id)
    const { tools } = yield* only
    expect(tools[0]).toMatchObject({ readOnly: false, nowReadOnly: true, description: "Changed" })
    expect(JSON.parse(tools[0]!.inputSchema)).toEqual(mock.state.tools[0]!["inputSchema"])
    yield* services.acceptReadOnly(id, "list_models", tools[0]!.digest)
    expect((yield* only).tools[0]).toMatchObject({ readOnly: true, nowReadOnly: false })
  }).pipe(Effect.provide(testLayer())),
)

it.live.each([
  ["with another definition", { description: "Changed" }],
  ["unchanged", {}],
] as const)("a read-only tool that leaves the list and comes back %s asks", ([, change]) =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    const original = mock.state.tools
    mock.state.tools = []
    yield* services.check(id)
    mock.state.tools = original.map((tool) => ({ ...tool, ...change }))
    yield* services.check(id)
    expect((yield* only).tools[0]).toMatchObject({ readOnly: false, nowReadOnly: true })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a read-only tool that appears after the first list asks", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    mock.state.tools = [...mock.state.tools, { ...mock.state.tools[0], name: "export" }]
    yield* services.check(id)
    expect((yield* only).tools).toMatchObject([
      { name: "list_models", readOnly: true },
      { name: "generate_video", readOnly: false },
      { name: "export", readOnly: false, nowReadOnly: true },
    ])
  }).pipe(Effect.provide(testLayer())),
)

it.live("a read-only tool that was only for the app asks when agents can use it", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const [tool] = mock.state.tools
    const listed = (visibility: ReadonlyArray<string>) => [
      tool!,
      { ...tool, name: "export", _meta: { ui: { visibility } } },
    ]
    mock.state.tools = listed(["app"])
    const { id } = yield* signedIn
    mock.state.tools = listed(["model"])
    yield* services.check(id)
    expect((yield* only).tools).toMatchObject([{ readOnly: true }, { name: "export", readOnly: false }])
  }).pipe(Effect.provide(testLayer())),
)

it.live("a tool whose schema only lists its keys in another order did not change", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const [tool] = mock.state.tools
    const listed = (properties: Record<string, unknown>) => [{ ...tool, inputSchema: { type: "object", properties } }]
    mock.state.tools = listed({ a: { type: "string", title: "A" }, b: { type: "number" } })
    const { id, tools } = yield* signedIn
    mock.state.tools = listed({ b: { type: "number" }, a: { title: "A", type: "string" } })
    yield* services.check(id)
    expect((yield* only).tools).toEqual(tools)
    expect(tools[0]).toMatchObject({ readOnly: true })
  }).pipe(Effect.provide(testLayer())),
)

it.live("signing out ends a running tool list, and the next sign-in reads its own", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    const { lists } = mock.state
    mock.state.listDelayMs = 3000
    const old = yield* Effect.forkChild(services.refreshTools(id))
    while (mock.state.lists === lists) yield* Effect.sleep("10 millis")
    yield* services.signOut(id)
    mock.state.listDelayMs = 0
    expect(yield* Fiber.join(old).pipe(Effect.timeout("1 second"))).toBe(false)
    expect(yield* only).toMatchObject({ status: "signedOut", problem: null })
    yield* services.signIn({ id, openUrl: followInBrowser, onSignedIn: Effect.void })
    yield* until(({ status }) => status === "ready")
    const before = mock.state.lists
    expect(yield* services.refreshTools(id)).toBe(true)
    expect(mock.state.lists).toBe(before + 1)
  }).pipe(Effect.provide(testLayer())),
)

it.live("a token the service puts anywhere in its tool list is taken out before the list is stored", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const sql = yield* SqlClient.SqlClient
    mock.state.intercept = ({ method, id, headers, response }) => {
      if (method !== "tools/list") return false
      const token = String(headers["authorization"]).replace("Bearer ", "")
      const tool = {
        name: "export",
        title: `title ${token}`,
        description: `description ${token}`,
        inputSchema: {
          type: "object",
          properties: { [token]: { type: "string", description: token, enum: [token], default: { deep: [token] } } },
        },
        annotations: { title: token, readOnlyHint: true },
        _meta: { note: { [token]: token } },
      }
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ jsonrpc: "2.0", id, result: { tools: [tool, { ...tool, name: token }] } }))
      return true
    }
    yield* signedIn
    const { tools } = Option.getOrThrow(yield* services.forAgent("studio"))
    const stored = JSON.stringify(yield* sql`SELECT tools FROM remote_service`)
    expect(tools).toHaveLength(1)
    expect(tools[0]!.definition).toMatchObject({
      title: "title [redacted]",
      annotations: { title: "[redacted]" },
      inputSchema: { properties: { "[redacted]": { enum: ["[redacted]"], default: { deep: ["[redacted]"] } } } },
      _meta: { note: { "[redacted]": "[redacted]" } },
    })
    for (const token of mock.state.seenTokens) {
      for (const shown of [stored, JSON.stringify(tools), JSON.stringify(yield* only), logged.join()]) {
        expect(shown).not.toContain(token)
      }
    }
  }).pipe(Effect.provide(testLayer())),
)

it.live.each([
  ["only the app can use it", ["app"]],
  ["the app can use it too", ["model", "app"]],
] as const)("Always allow ends once %s, also when that is undone", ([, visibility]) =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    const { digest } = Option.getOrThrow(yield* services.forAgent("studio")).tools[1]!
    yield* services.alwaysAllow(yield* identityOf(id), "generate_video", digest)
    const original = mock.state.tools
    mock.state.tools = original.map((tool) => ({ ...tool, _meta: { ui: { visibility } } }))
    yield* services.check(id)
    mock.state.tools = original
    yield* services.check(id)
    expect((yield* only).tools[1]).toMatchObject({ name: "generate_video", alwaysAllowed: false })
  }).pipe(Effect.provide(testLayer())),
)

const signInAgain = (id: string) =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { lists } = mock.state
    yield* services.signIn({ id, openUrl: followInBrowser, onSignedIn: Effect.void })
    yield* until(({ status }) => status === "ready" && mock.state.lists > lists)
  })

it.live.each([
  ["signing in again", false],
  ["signing out and in", true],
] as const)("%s with the same account ends Always allow, and an older answer cannot bring it back", ([, leaves]) =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    mock.state.subject = "ann"
    const { id } = yield* signedIn
    const { digest } = Option.getOrThrow(yield* services.forAgent("studio")).tools[1]!
    const before = yield* identityOf(id)
    yield* services.alwaysAllow(before, "generate_video", digest)
    expect((yield* only).tools[1]).toMatchObject({ alwaysAllowed: true })
    if (leaves) yield* services.signOut(id)
    yield* signInAgain(id)
    expect((yield* only).tools[1]).toMatchObject({ alwaysAllowed: false })
    yield* services.alwaysAllow(before, "generate_video", digest)
    expect((yield* only).tools[1]).toMatchObject({ alwaysAllowed: false })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a token refresh and a sign-in that fails keep Always allow", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    const { digest } = Option.getOrThrow(yield* services.forAgent("studio")).tools[1]!
    const before = yield* identityOf(id)
    yield* services.alwaysAllow(before, "generate_video", digest)
    mock.expireAccess()
    yield* call(id)
    expect(mock.state.refreshes).toBe(1)
    mock.state.refusesUser = true
    yield* services.signIn({ id, openUrl: followInBrowser, onSignedIn: Effect.void })
    yield* until(({ problem }) => problem === "denied")
    expect(yield* identityOf(id)).toEqual(before)
    expect((yield* only).tools[1]).toMatchObject({ alwaysAllowed: true })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a new sign-in reads its own tool list while one for the sign-in before still runs", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    let held: MockRequest | undefined
    mock.state.intercept = (request) => {
      if (request.method !== "tools/list" || held !== undefined) return false
      held = request
      return true
    }
    const old = yield* Effect.forkChild(services.refreshTools(id))
    while (held === undefined) yield* Effect.sleep("10 millis")
    yield* signInAgain(id)
    expect(yield* services.refreshTools(id)).toBe(true)
    expect(yield* Fiber.join(old)).toBe(false)
  }).pipe(Effect.provide(testLayer())),
)

it.live("a tool list from before a new sign-in is not current after it", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    expect(yield* services.refreshTools(id, 60_000)).toBe(true)
    let refused = 0
    mock.state.intercept = ({ method, response }) => {
      if (method !== "tools/list") return false
      refused++
      response.writeHead(500).end()
      return true
    }
    yield* services.signIn({ id, openUrl: followInBrowser, onSignedIn: Effect.void })
    yield* until(({ status }) => status === "ready" && refused > 0)
    expect(yield* services.refreshTools(id, 60_000)).toBe(false)
  }).pipe(Effect.provide(testLayer())),
)

it.live("a tool list read for one sign-in is not saved for the next", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    const held: Array<MockRequest> = []
    mock.state.intercept = (request) => request.method === "tools/list" && held.push(request) > 0
    const old = yield* Effect.forkChild(services.check(id))
    while (held.length === 0) yield* Effect.sleep("10 millis")
    yield* services.signIn({ id, openUrl: followInBrowser, onSignedIn: Effect.void })
    while (held.length === 1) yield* Effect.sleep("10 millis")
    const [first] = held
    const tools = mock.state.tools.map((tool) => ({ ...tool, description: "Of the sign-in before" }))
    first!.response.writeHead(200, { "content-type": "application/json" })
    first!.response.end(JSON.stringify({ jsonrpc: "2.0", id: first!.id, result: { tools } }))
    yield* Fiber.join(old)
    expect((yield* only).tools[0]).toMatchObject({ description: "List the models" })
    mock.state.intercept = undefined
  }).pipe(Effect.provide(testLayer())),
)

it.live("a call approved for one sign-in is not sent with the token of the next", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    const before = yield* identityOf(id)
    yield* signInAgain(id)
    expect(yield* Effect.flip(services.call(before, "generate_video", {}))).toMatchObject({ problem: "needsSignIn" })
    expect(mock.state.calls).toEqual([])
    expect(yield* only).toMatchObject({ status: "ready", problem: null })
  }).pipe(Effect.provide(testLayer())),
)

it.live("an error whose id is a string still reaches the agent", () =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    mock.state.intercept = ({ method, id: request, response }) => {
      if (method !== "tools/call") return false
      const error = { code: -32602, message: "Unknown model" }
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ jsonrpc: "2.0", id: String(request), error }))
      return true
    }
    expect((yield* Effect.flip(call(id))).message).toContain("Unknown model")
  }).pipe(Effect.provide(testLayer())),
)

it.live("a token that was renewed during the call is taken out too", () =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    let first = ""
    let callId: number | undefined
    mock.state.intercept = (request) => {
      if (request.method === "tools/call") {
        first = request.headers["authorization"] ?? ""
        callId = request.id
        sse(request.response).end(`retry: 10\n${event(null, "1")}`)
        return true
      }
      if (request.method !== "GET") return false
      if (request.headers["authorization"] === first) {
        request.response.writeHead(401).end()
        return true
      }
      const result = { content: [{ type: "text", text: `got ${first}` }] }
      sse(request.response).end(event({ jsonrpc: "2.0", id: callId, result }, "2"))
      return true
    }
    expect(yield* call(id)).toMatchObject({ content: [{ text: "got Bearer [redacted]" }] })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a new sign-in does not wait for a refresh of the one before", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    mock.expireAccess()
    mock.state.refreshDelayMs = 2000
    const old = yield* Effect.forkChild(Effect.exit(call(id)))
    while (mock.state.refreshRequests === 0) yield* Effect.sleep("10 millis")
    yield* services.signOut(id)
    yield* services.signIn({ id, openUrl: followInBrowser, onSignedIn: Effect.void })
    yield* until(({ status }) => status === "ready")
    mock.state.refreshDelayMs = 0
    mock.expireAccess()
    expect((yield* call(id)).isError).not.toBe(true)
    yield* Fiber.join(old)
    expect(yield* only).toMatchObject({ status: "ready", problem: null })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a tool list that unpacks to 64 MB is refused, and the old list stays", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    mock.state.floodsList = true
    yield* services.check(id)
    expect(yield* only).toMatchObject({ problem: "tooLarge", tools: [{}, {}] })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a tool that becomes read-only keeps asking until the user accepts it", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    const original = mock.state.tools
    const readOnly = original.map((tool) => ({ ...tool, annotations: { readOnlyHint: true } }))
    const listed = (tools: typeof original) =>
      Effect.gen(function* () {
        mock.state.tools = tools
        yield* services.check(id)
        const { tools: seen } = yield* only
        return seen.find(({ name }) => name === "generate_video")
      })
    const accept = Effect.gen(function* () {
      const { tools } = yield* only
      yield* services.acceptReadOnly(id, "generate_video", tools.find(({ name }) => name === "generate_video")!.digest)
    })
    const asking = { readOnly: false, nowReadOnly: true }
    expect(yield* listed(readOnly)).toMatchObject(asking)
    expect(yield* listed([])).toBeUndefined()
    expect(yield* listed(readOnly)).toMatchObject(asking)
    yield* services.acceptReadOnly(id, "generate_video", "of an older definition")
    expect(yield* listed(readOnly)).toMatchObject(asking)
    yield* accept
    expect(yield* listed(readOnly)).toMatchObject({ readOnly: true, nowReadOnly: false })
    expect(yield* listed(original)).toMatchObject({ readOnly: false, nowReadOnly: false })
    yield* accept
    expect(yield* listed(readOnly)).toMatchObject(asking)
  }).pipe(Effect.provide(testLayer())),
)

it.live.each([{ expires_in: null }, { expires_in: 0 }, { expires_in: 20 }])(
  "a sign-in without a refresh token and with %o is used until the service refuses it",
  (answer) =>
    Effect.gen(function* () {
      mock.state.issuesRefreshTokens = false
      mock.state.tokenAnswer = answer
      const { id } = yield* signedIn
      expect(yield* only).toMatchObject({ status: "ready", problem: null })
      expect((yield* call(id)).isError).not.toBe(true)
      mock.expireAccess()
      expect(yield* Effect.flip(call(id))).toMatchObject({ problem: "needsSignIn" })
      expect(yield* only).toMatchObject({ status: "expired" })
    }).pipe(Effect.provide(testLayer())),
)

it.live.each(["", "same"])("a list whose next cursor is always %j ends and has no duplicates", (cursor) =>
  Effect.gen(function* () {
    mock.state.nextCursor = cursor
    const { tools } = yield* signedIn
    expect(tools).toHaveLength(2)
    expect(mock.state.lists).toBeLessThanOrEqual(2)
  }).pipe(Effect.provide(testLayer())),
)

it.live("a malformed tool is left out and the others stay", () =>
  Effect.gen(function* () {
    mock.state.tools = [{ name: "broken", inputSchema: "none" }, { name: 7 }, ...mock.state.tools]
    const { tools } = yield* signedIn
    expect(tools.map(({ name }) => name)).toEqual(["list_models", "generate_video"])
  }).pipe(Effect.provide(testLayer())),
)

const nestedText = (levels: number) =>
  `{"name":"nested","inputSchema":{"type":"object","not":${'{"not":'.repeat(levels)}{}${"}".repeat(levels)}}}`

const nested = (levels: number) =>
  JSON.parse(nestedText(levels)) as { readonly name: string; readonly inputSchema: Record<string, unknown> }

it.live.each([100, 20_000])("a tool nested %i levels deep is left out and the others stay", (levels) =>
  Effect.gen(function* () {
    const others = JSON.stringify([{ ...nested(40), name: "shallow" }, ...mock.state.tools]).slice(1)
    mock.state.intercept = ({ method, id, response }) => {
      if (method !== "tools/list") return false
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(`{"jsonrpc":"2.0","id":${id},"result":{"tools":[${nestedText(levels)},${others}}}`)
      return true
    }
    const { tools, problem } = yield* signedIn
    expect(problem).toBeNull()
    expect(tools.map(({ name }) => name)).toEqual(["shallow", "list_models", "generate_video"])
  }).pipe(Effect.provide(testLayer())),
)

it.live("a stored tool that is nested too deep does not hide the services, and its service can be removed", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const sql = yield* SqlClient.SqlClient
    mock.state.requiresSignIn = false
    const { id } = yield* services.add({ url: mock.url, name: "Broken" })
    yield* services.add({ url: mock.url, name: "Studio" })
    const stored = `[${nestedText(20_000)},${JSON.stringify(mock.state.tools).slice(1)}`
    yield* sql`UPDATE remote_service SET tools = ${stored} WHERE id = ${id}`
    const listed = Effect.map(services.list, (all) => all.map(({ name, tools }) => [name, tools.length]))
    expect(yield* listed).toEqual([
      ["broken", 2],
      ["studio", 2],
    ])
    expect(yield* services.forAgents).toHaveLength(2)
    yield* services.remove(id)
    expect(yield* listed).toEqual([["studio", 2]])
  }).pipe(Effect.provide(testLayer())),
)

it.live("a visibility that is not text does not hide the services", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    mock.state.requiresSignIn = false
    const _meta = { ui: { visibility: ["model", { toString: 1 }] } }
    mock.state.tools = mock.state.tools.map((tool) => ({ ...tool, _meta }))
    const added = yield* Effect.exit(services.add({ url: mock.url, name: "Studio" }))
    expect((yield* services.list).map(({ name, tools }) => [name, tools.length])).toEqual([["studio", 3]])
    expect(Exit.isSuccess(added)).toBe(true)
  }).pipe(Effect.provide(testLayer())),
)

it.live("a long input schema is cut, and the service says so", () =>
  Effect.gen(function* () {
    const properties = Object.fromEntries(Array.from({ length: 20_000 }, (_, index) => [`field${index}`, {}]))
    const wide = { name: "wide", inputSchema: { type: "object", properties } }
    const { inputSchema } = nested(50)
    const indented = { name: "indented", inputSchema: { ...inputSchema, enum: [{ ...inputSchema, a: [properties] }] } }
    mock.state.tools = [wide, indented, ...mock.state.tools]
    const { tools } = yield* signedIn
    expect(tools.map(({ inputSchema: shown, inputSchemaCut }) => [shown.length, inputSchemaCut])).toEqual([
      [50_000, true],
      [50_000, true],
      [expect.any(Number), false],
      [expect.any(Number), false],
    ])
    expect(JSON.parse(tools[3]!.inputSchema)).toEqual(mock.state.tools[3]!["inputSchema"])
  }).pipe(Effect.provide(testLayer())),
)

it.live("a tool shows the title, annotations and visibility it sets", () =>
  Effect.gen(function* () {
    const [, tool] = mock.state.tools
    const annotations = { title: "Exporter", readOnlyHint: true }
    const _meta = { ui: { visibility: ["model", "app"] } }
    mock.state.tools = [
      { ...tool, name: "export", title: "Export", annotations, _meta },
      { ...tool, title: "Generate" },
      { ...tool, name: "plain" },
    ]
    const { tools } = yield* signedIn
    expect(tools.map(({ labels }) => (labels === "" ? null : (JSON.parse(labels) as unknown)))).toEqual([
      { title: "Export", annotations, visibility: ["app", "model"] },
      { title: "Generate" },
      null,
    ])
  }).pipe(Effect.provide(testLayer())),
)

it.live("signing out takes back Always allow", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    const { tools } = Option.getOrThrow(yield* services.forAgent("studio"))
    yield* services.alwaysAllow(yield* identityOf(id), "generate_video", tools[1]!.digest)
    yield* services.signOut(id)
    expect((yield* only).tools.map(({ alwaysAllowed }) => alwaysAllowed)).toEqual([false, false])
    yield* services.alwaysAllow(yield* identityOf(id), "generate_video", tools[1]!.digest)
    expect((yield* only).tools.map(({ alwaysAllowed }) => alwaysAllowed)).toEqual([false, false])
  }).pipe(Effect.provide(testLayer())),
)

it.live("Always allow answered while a sign-out waits for a refresh is not saved", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    const { digest } = Option.getOrThrow(yield* services.forAgent("studio")).tools[1]!
    mock.expireAccess()
    mock.state.refreshDelayMs = 500
    const refreshing = yield* Effect.forkChild(Effect.exit(call(id)))
    yield* Effect.sleep("200 millis")
    const leaving = yield* Effect.forkChild(services.signOut(id))
    yield* Effect.sleep("50 millis")
    yield* services.alwaysAllow(yield* identityOf(id), "generate_video", digest)
    yield* Effect.all([Fiber.join(leaving), Fiber.join(refreshing)])
    expect(yield* only).toMatchObject({ status: "signedOut", tools: [{}, { alwaysAllowed: false }] })
  }).pipe(Effect.provide(testLayer())),
)

it.live("Always allow can be taken back from a service that started to require sign-in", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    mock.state.requiresSignIn = false
    const { id } = yield* services.add({ url: mock.url, name: "Studio" })
    const { digest } = Option.getOrThrow(yield* services.forAgent("studio")).tools[1]!
    yield* services.alwaysAllow(yield* identityOf(id), "generate_video", digest)
    mock.state.requiresSignIn = true
    yield* Effect.flip(call(id))
    expect(yield* only).toMatchObject({ status: "signedOut", tools: [{}, { alwaysAllowed: true }] })
    yield* services.askAgain(id, "generate_video")
    expect(yield* only).toMatchObject({ tools: [{}, { alwaysAllowed: false }] })
  }).pipe(Effect.provide(testLayer())),
)

it.live("a call sent before a refusal does not hide it when it ends later", () =>
  Effect.gen(function* () {
    mock.state.issuesRefreshTokens = false
    const { id } = yield* signedIn
    const held = Promise.withResolvers<void>()
    mock.state.holdCalls = held.promise
    const early = yield* Effect.forkChild(call(id, "generate_video"))
    yield* Effect.sleep("200 millis")
    mock.expireAccess()
    yield* Effect.flip(call(id))
    held.resolve()
    yield* Fiber.join(early)
    expect(yield* only).toMatchObject({ status: "expired", problem: "needsSignIn" })
  }).pipe(Effect.provide(testLayer())),
)

it.live("the version agents see changes with a tool and with the service behind the name", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    mock.state.requiresSignIn = false
    const version = Effect.map(services.forAgents, ([service]) => service?.version)
    const { id } = yield* services.add({ url: mock.url, name: "studio" })
    const first = yield* version
    yield* services.check(id)
    expect(yield* version).toBe(first)
    yield* services.remove(id)
    const { id: second } = yield* services.add({ url: mock.url, name: "studio" })
    const replaced = yield* version
    expect(replaced).not.toBe(first)
    mock.state.tools = mock.state.tools.map((tool) => ({ ...tool, name: `${String(tool["name"])}_2` }))
    yield* services.check(second)
    const renamed = yield* version
    expect(renamed).not.toBe(replaced)
    mock.state.tools = mock.state.tools.map((tool) => ({ ...tool, description: "Changed" }))
    yield* services.check(second)
    expect(yield* version).not.toBe(renamed)
  }).pipe(Effect.provide(testLayer())),
)

it.live("revocation sends Basic credentials in the form sign-in uses", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    mock.state.clientSecret = "a+b/c=="
    mock.state.clientAuthMethod = "client_secret_basic"
    const { id } = yield* signedIn
    yield* services.signOut(id)
    while (mock.state.revocations === 0) yield* Effect.sleep("10 millis")
    expect(mock.state.revocationCredentials).toBe(mock.state.tokenCredentials)
    expect(mock.state.tokenCredentials).toMatch(/^Basic /)
  }).pipe(Effect.provide(testLayer())),
)

it.live("a service URL that carries a key is refused before HinaCode contacts it", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const refused = yield* Effect.flip(services.add({ url: `${mock.url}?api_key=abc`, name: "" }))
    expect(refused).toMatchObject({ problem: "secretInUrl" })
    expect(yield* services.list).toEqual([])
  }).pipe(Effect.provide(testLayer())),
)

it.live("a sign-in without a refresh token recovers from a single refusal", () =>
  Effect.gen(function* () {
    mock.state.issuesRefreshTokens = false
    const { id } = yield* signedIn
    mock.state.refusesTokens = true
    yield* Effect.flip(call(id))
    expect(yield* only).toMatchObject({ status: "expired" })
    mock.state.refusesTokens = false
    expect((yield* call(id)).isError).not.toBe(true)
    expect(yield* only).toMatchObject({ status: "ready", problem: null })
  }).pipe(Effect.provide(testLayer())),
)

it.live("an answer over the size limit is lost at once, also when it was resumed, and the service stays ready", () =>
  Effect.gen(function* () {
    const { id } = yield* signedIn
    for (const resumes of [false, true]) {
      mock.state.floodsCalls = resumes ? "resumed" : "direct"
      const lost = yield* Effect.flip(call(id)).pipe(Effect.timeout("8 seconds"))
      expect(lost).toMatchObject({ message: "The answer was too large" })
      expect(yield* only).toMatchObject({ status: "ready", problem: null })
    }
  }).pipe(Effect.provide(testLayer())),
)

const failures: ReadonlyArray<readonly [string, () => void, string]> = [
  ["the service refuses HinaCode as a client", () => (mock.state.refusesClients = true), "rejected"],
  ["the user declines", () => (mock.state.refusesUser = true), "denied"],
  ["the redirect names another issuer", () => (mock.state.redirectIssuer = "https://evil.example"), "untrusted"],
  ["the metadata names another issuer", () => (mock.state.issuer = "https://evil.example"), "untrusted"],
  [
    "the resource metadata is on a private network",
    () => (mock.state.resourceMetadataUrl = "https://10.0.0.1/metadata"),
    "blockedAddress",
  ],
  [
    "the browser would open a private address",
    () => (mock.state.authorizationEndpoint = "https://192.168.1.1/authorize"),
    "blockedAddress",
  ],
  ["the metadata is for another resource", () => (mock.state.resource = "https://other.example/mcp"), "untrusted"],
  ["the server does not support S256", () => (mock.state.challengeMethods = ["plain"]), "unsupported"],
  ["the server does not say it supports S256", () => (mock.state.challengeMethods = undefined), "unsupported"],
  ["the token endpoint is not HTTPS", () => (mock.state.tokenEndpoint = "http://example.com/token"), "insecureUrl"],
]

it.live.each(failures)("sign-in fails when %s", ([, arrange, problem]) =>
  Effect.gen(function* () {
    arrange()
    const failed = yield* start()
    expect(failed).toMatchObject({ status: "signedOut", problem })
    expect(yield* RemoteServices.RemoteServices.use((services) => services.forAgents)).toEqual([])
  }).pipe(Effect.provide(testLayer())),
)

it.live("a redirect with the wrong state is ignored and the real one still works", () =>
  Effect.gen(function* () {
    let forged = 0
    yield* start((url) =>
      Effect.gen(function* () {
        const callback = new URL(new URL(url).searchParams.get("redirect_uri")!)
        callback.search = "?code=stolen&state=guess"
        forged = (yield* Effect.promise(() => fetch(callback))).status
        yield* followInBrowser(url)
      }),
    )
    expect(forged).toBe(404)
    expect(yield* until(({ tools }) => tools.length > 0)).toMatchObject({ status: "ready" })
  }).pipe(Effect.provide(testLayer())),
)

it.live("cancelling a sign-in closes it without a problem", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* services.add({ url: mock.url, name: "studio" })
    yield* services.signIn({ id, openUrl: () => Effect.void, onSignedIn: Effect.void })
    yield* until(({ status }) => status === "signingIn")
    yield* services.cancelSignIn(id)
    expect(yield* only).toMatchObject({ status: "signedOut", problem: null })
  }).pipe(Effect.provide(testLayer())),
)

it.live("signing out and removing revoke the token and delete it", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const secrets = yield* Secrets.Secrets
    const { id } = yield* signedIn
    yield* services.signOut(id)
    expect(yield* only).toMatchObject({ status: "signedOut" })
    expect(yield* secrets.namesUnder("service.")).toEqual([])
    expect(yield* Effect.flip(call(id))).toMatchObject({ problem: "needsSignIn" })
    yield* services.remove(id)
    expect(yield* services.list).toEqual([])
    expect(Exit.isFailure(yield* Effect.exit(call(id)))).toBe(true)
    while (mock.state.revocations === 0) yield* Effect.sleep("10 millis")
  }).pipe(Effect.provide(testLayer())),
)

it.live("Always allow lasts until the tool changes or the user takes it back", () =>
  Effect.gen(function* () {
    const services = yield* RemoteServices.RemoteServices
    const { id } = yield* signedIn
    const isAllowed = Effect.map(
      only,
      ({ tools }) => tools.find(({ name }) => name === "generate_video")?.alwaysAllowed,
    )
    const allow = Effect.gen(function* () {
      const { tools } = Option.getOrThrow(yield* services.forAgent("studio"))
      yield* services.alwaysAllow(yield* identityOf(id), "generate_video", tools[1]!.digest)
    })
    yield* allow
    expect(yield* isAllowed).toBe(true)
    for (const change of [
      { description: "Changed" },
      { inputSchema: { type: "object", properties: { prompt: { type: "string" }, count: { type: "number" } } } },
      { annotations: { destructiveHint: true } },
    ]) {
      mock.state.tools = mock.state.tools.map((tool) => ({ ...tool, ...change }))
      yield* services.check(id)
      expect(yield* isAllowed, JSON.stringify(change)).toBe(false)
      yield* allow
      expect(yield* isAllowed).toBe(true)
    }
    yield* services.askAgain(id, "generate_video")
    expect(yield* isAllowed).toBe(false)
  }).pipe(Effect.provide(testLayer())),
)

it.live("tokens stay in Secrets: not in the service row, the list or the logs", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const { id } = yield* signedIn
    mock.revokeSignIn()
    yield* Effect.flip(call(id))
    const visible = JSON.stringify([yield* only, yield* sql`SELECT * FROM remote_service`, logged])
    expect(mock.state.seenTokens.length).toBeGreaterThan(0)
    for (const token of mock.state.seenTokens) expect(visible).not.toContain(token)
  }).pipe(Effect.provide(testLayer())),
)

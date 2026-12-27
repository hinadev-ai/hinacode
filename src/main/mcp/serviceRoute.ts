import { randomUUID } from "node:crypto"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import {
  CallToolRequestSchema,
  CancelledNotificationSchema,
  type CallToolResult,
  isInitializeRequest,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { Effect, Layer, Option, Schema } from "effect"
import { McpSchema } from "effect/ai"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import type { RemoteServiceProblem } from "../../shared/domain.ts"
import { AgentRunner } from "../services/AgentRunner.ts"
import { type AgentService, RemoteServices, type ServiceToolAccess } from "../services/remoteServices/RemoteServices.ts"
import { CallLostError, ServiceAnswerError } from "../services/remoteServices/upstream.ts"
import { Threads } from "../services/Threads.ts"
import { authenticatedThread, invalidToken } from "./authenticatedThread.ts"
import * as PendingCalls from "./pendingCalls.ts"
import { SERVICE_ROUTE } from "./servicePath.ts"
import { text } from "./tools/tool.ts"

const SESSION_HEADER = "mcp-session-id"
const MAX_DETAIL_CHARS = 20_000

const INVISIBLE = /[\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g

const showArguments = (args: Record<string, unknown>) => {
  const shown = JSON.stringify(args, null, 2).replace(
    INVISIBLE,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )
  const hidden = shown.length - MAX_DETAIL_CHARS
  return hidden > 0
    ? `[${hidden} of ${shown.length} characters are not shown]\n${shown.slice(0, MAX_DETAIL_CHARS)}`
    : shown
}

const unavailable = (service: string, problem: RemoteServiceProblem) =>
  problem === "needsSignIn"
    ? `${service} signed the user out, so the tool did not run. Ask the user to sign in again in HinaCode under Settings > Services.`
    : `${service} did not answer, so the tool did not run. It may be down. Continue without it, or try again later.`

const failureText = (service: string, error: Error | { readonly _tag: string; readonly message: string }) => {
  if (error instanceof ServiceAnswerError) return `${service} answered with an error: ${error.message}`
  if (error instanceof CallLostError) {
    return `The connection to ${service} was lost while the tool ran, so it may or may not have finished. Check with the user before you call it again.`
  }
  if ("_tag" in error && error._tag === "RemoteServiceError") {
    return unavailable(service, error.message as RemoteServiceProblem)
  }
  return error.message
}

const listed = ({ definition }: ServiceToolAccess) => ({
  ...definition,
  inputSchema: { ...definition.inputSchema, type: "object" as const },
})

const decodeResult = Schema.decodeUnknownEffect(McpSchema.CallToolResult)
const encodeResult = Schema.encodeSync(McpSchema.CallToolResult)

const callServiceTool = (threadId: string, serviceName: string, name: string, args: Record<string, unknown>) =>
  Effect.gen(function* () {
    const services = yield* RemoteServices
    const runner = yield* AgentRunner
    const service = yield* services.forAgent(serviceName)
    if (Option.isNone(service)) return text(`${serviceName} is not signed in, so the tool did not run.`, true)
    const tool = service.value.tools.find(({ definition }) => definition.name === name)
    if (tool === undefined) return text(`${serviceName} has no tool named ${name}.`, true)
    const { accessMode } = yield* Threads.use((threads) => threads.get(threadId))
    const runsUnasked = tool.alwaysAllowed || (tool.readOnly && accessMode !== "supervised")
    if (!runsUnasked) {
      const answer = yield* runner.askUser(threadId, {
        title: `Run ${name} on ${serviceName}`,
        detail: showArguments(args),
        serviceTool: { service: serviceName, tool: name, readOnly: tool.readOnly },
      })
      if (!answer.allowed) {
        const said = answer.note === undefined ? "." : ` and said: ${answer.note}`
        return text(`The user declined ${name}${said} It did not run. Do not try again unless they ask.`, true)
      }
      if (answer.always) yield* services.alwaysAllow(service.value.id, name, tool.digest)
    }
    const result = yield* services.call(service.value.id, name, args)
    return yield* decodeResult(result).pipe(
      Effect.catch(() =>
        Effect.succeed(text(`${name} ran, but ${serviceName} answered in a form HinaCode cannot read.`, true)),
      ),
    )
  }).pipe(Effect.catch((error) => Effect.succeed(text(failureText(serviceName, error), true))))

const untilTurnEnds = (threadId: string, name: string, call: Effect.Effect<McpSchema.CallToolResult>) =>
  AgentRunner.use((runner) =>
    Effect.flatMap(runner.isBusy(threadId), (busy) =>
      busy
        ? Effect.raceFirst(
            call,
            Effect.as(runner.turnEnded(threadId), text(`The turn ended while ${name} was running.`, true)),
          )
        : call,
    ),
  )

const answerWith = (
  service: AgentService,
  body: unknown,
  request: Request,
  onCall: (requestId: string | number, name: string, args: Record<string, unknown>) => Promise<CallToolResult>,
  tools: () => Promise<ReadonlyArray<ServiceToolAccess>>,
) => {
  const server = new Server({ name: service.name, version: "0.1.0" }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: (await tools()).map(listed) }))
  server.setRequestHandler(CallToolRequestSchema, ({ params }, { requestId }) =>
    onCall(requestId, params.name, params.arguments ?? {}),
  )
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })
  return server
    .connect(transport)
    .then(() => transport.handleRequest(request, { parsedBody: body }))
    .finally(() => server.close())
}

const handler = (pending: PendingCalls.PendingCalls["Service"], calls: Map<string, AbortController>) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const threadId = yield* (yield* authenticatedThread)(request.headers["authorization"])
    if (Option.isNone(threadId)) return invalidToken
    if (request.method !== "POST") return HttpServerResponse.empty({ status: 405 })
    const services = yield* RemoteServices
    const { name = "" } = yield* HttpRouter.params
    const service = yield* services.forAgent(name)
    if (Option.isNone(service)) return HttpServerResponse.empty({ status: 404 })
    const body = yield* Effect.option(request.json)
    if (Option.isNone(body)) return HttpServerResponse.empty({ status: 400 })

    const session = request.headers[SESSION_HEADER] ?? randomUUID()
    const keyOf = (requestId: string | number) => JSON.stringify([threadId.value, name, session, requestId])
    const cancelled = CancelledNotificationSchema.safeParse(body.value)
    if (cancelled.success) {
      const { requestId } = cancelled.data.params
      if (requestId !== undefined) calls.get(keyOf(requestId))?.abort()
      return HttpServerResponse.empty({ status: 202 })
    }

    const context = yield* Effect.context<
      AgentRunner | RemoteServices | Threads | HttpServerRequest.HttpServerRequest
    >()
    const run = Effect.runPromiseWith(context)
    const response = yield* Effect.promise((signal) =>
      answerWith(
        service.value,
        body.value,
        new Request(new URL(request.url, "http://127.0.0.1"), { method: "POST", headers: request.headers }),
        (requestId, tool, args) => {
          const key = keyOf(requestId)
          const cancel = new AbortController()
          calls.set(key, cancel)
          const call = callServiceTool(threadId.value, name, tool, args).pipe(Effect.provide(context))
          return run(
            Effect.flatMap(
              pending.run(
                threadId.value,
                tool,
                untilTurnEnds(threadId.value, tool, call).pipe(Effect.provide(context)),
              ),
              (result) => Effect.sync(() => encodeResult(result) as CallToolResult),
            ),
            { signal: AbortSignal.any([signal, cancel.signal]) },
          ).finally(() => calls.delete(key))
        },
        () =>
          run(
            Effect.andThen(
              services.refreshTools(service.value.id),
              Effect.map(services.forAgent(name), (fresh) => Option.getOrElse(fresh, () => service.value).tools),
            ),
            { signal },
          ),
      ),
    )
    if (isInitializeRequest(body.value)) response.headers.set(SESSION_HEADER, session)
    return HttpServerResponse.fromWeb(response)
  }).pipe(
    Effect.catchTag("PersistenceError", (error) =>
      Effect.as(
        Effect.logWarning("a remote service request failed", error.message),
        HttpServerResponse.empty({ status: 500 }),
      ),
    ),
  )

export const serviceRoute = Layer.unwrap(
  Effect.map(PendingCalls.PendingCalls, (pending) => HttpRouter.add("*", SERVICE_ROUTE, handler(pending, new Map()))),
).pipe(Layer.provide(PendingCalls.layer))

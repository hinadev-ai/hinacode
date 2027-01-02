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
import { showHidden } from "../../shared/hiddenCharacters.ts"
import { AgentRunner } from "../services/AgentRunner.ts"
import { RemoteServiceError } from "../services/remoteServices/problem.ts"
import { type AgentService, RemoteServices, type ServiceToolAccess } from "../services/remoteServices/RemoteServices.ts"
import { CallLostError, ServiceAnswerError } from "../services/remoteServices/upstream.ts"
import { Threads } from "../services/Threads.ts"
import { authenticatedThread, invalidToken } from "./authenticatedThread.ts"
import * as PendingCalls from "./pendingCalls.ts"
import { SERVICE_ROUTE } from "./servicePath.ts"
import { text } from "./tools/tool.ts"

const SESSION_HEADER = "mcp-session-id"
const MAX_DETAIL_CHARS = 200_000

const MAX_LIST_AGE_MS = 60_000
const SHORT_ARGUMENT_CHARS = 80

const isLong = (value: unknown) =>
  (typeof value === "object" && value !== null) || JSON.stringify(value).length > SHORT_ARGUMENT_CHARS

const showArguments = (args: Record<string, unknown>) => {
  const shortFirst = Object.entries(args).toSorted(([, a], [, b]) => Number(isLong(a)) - Number(isLong(b)))
  return showHidden(JSON.stringify(Object.fromEntries(shortFirst), null, 2))
}

const unavailable = (service: string, name: string, { problem, status }: RemoteServiceError) => {
  if (problem === "needsSignIn") {
    return `${service} signed the user out or the user signed in again, so ${name} did not run. Ask the user to check the sign-in in HinaCode under Settings > Services.`
  }
  return status === undefined
    ? `${service} did not answer, so ${name} did not run. It may be down. Continue without it, or try again later.`
    : `${service} refused the connection with HTTP ${status}, so ${name} did not run.`
}

const failureText = (service: string, name: string, error: { readonly message: string }) => {
  if (error instanceof ServiceAnswerError) return `${service} answered with an error: ${error.message}`
  if (error instanceof CallLostError) {
    const reason = error.message === "" ? "" : ` (${error.message})`
    return `The call failed after it was sent to ${service}${reason}, so the tool may or may not have run. Check with the user before you call it again.`
  }
  if (error instanceof RemoteServiceError) return unavailable(service, name, error)
  return `${error.message} ${name} did not run.`
}

const listed = ({ definition }: ServiceToolAccess) => ({
  ...definition,
  inputSchema: { ...definition.inputSchema, type: "object" as const },
})

const decodeResult = Schema.decodeUnknownEffect(McpSchema.CallToolResult)
const encodeResult = Schema.encodeSync(McpSchema.CallToolResult)

interface CallProgress {
  isAsking: boolean
  wasSent: boolean
}

const callServiceTool = (
  threadId: string,
  serviceName: string,
  name: string,
  args: Record<string, unknown>,
  progress: CallProgress,
) =>
  Effect.gen(function* () {
    const services = yield* RemoteServices
    const runner = yield* AgentRunner
    const signedOut = text(`${serviceName} is not signed in, so ${name} did not run.`, true)
    let approved: { readonly definition: string; readonly always: boolean } | undefined
    let sendTo: AgentService
    while (true) {
      const before = yield* services.forAgent(serviceName)
      if (Option.isNone(before)) return signedOut
      const isRefreshed = yield* services.refreshTools(before.value.id, MAX_LIST_AGE_MS)
      const service = yield* services.forAgent(serviceName)
      if (Option.isNone(service)) return signedOut
      const { id, account, host } = service.value
      const isCurrent = isRefreshed && before.value.account === account
      const tool = service.value.tools.find(({ definition }) => definition.name === name)
      if (tool === undefined) return text(`${serviceName} has no tool named ${name}, so it did not run.`, true)
      sendTo = service.value
      const definition = JSON.stringify([id, account, tool.digest])
      if (approved?.definition === definition) {
        if (!isCurrent) {
          return text(
            `HinaCode could not check whether the tool changed on ${serviceName}, so ${name} did not run. Try again later.`,
            true,
          )
        }
        if (approved.always) yield* services.alwaysAllow(service.value, name, tool.digest)
        break
      }
      const { accessMode } = yield* Threads.use((threads) => threads.get(threadId))
      const runsUnasked = tool.alwaysAllowed || (tool.readOnly && accessMode !== "supervised")
      if (approved === undefined && isCurrent && runsUnasked) break
      const detail = showArguments(args)
      if (detail.length > MAX_DETAIL_CHARS) {
        return text(
          `The arguments are too long for the user to check, so ${name} did not run. Send less at once.`,
          true,
        )
      }
      const { readOnly, nowReadOnly } = tool
      progress.isAsking = true
      const answer = yield* runner.askUser(threadId, {
        title: `Run ${name} on ${serviceName} (${host})`,
        detail,
        serviceTool: { service: serviceName, host, tool: name, readOnly, nowReadOnly },
      })
      progress.isAsking = false
      if (!answer.allowed) {
        const said = answer.note === undefined ? "." : ` and said: ${answer.note}`
        return text(`The user declined ${name}${said} It did not run. Do not try again unless they ask.`, true)
      }
      approved = { definition, always: answer.always }
    }
    progress.wasSent = true
    const result = yield* services.call(sendTo, name, args)
    return yield* decodeResult(result).pipe(
      Effect.catch(() =>
        Effect.succeed(text(`${name} ran, but ${serviceName} answered in a form HinaCode cannot read.`, true)),
      ),
    )
  }).pipe(Effect.catch((error) => Effect.succeed(text(failureText(serviceName, name, error), true))))

const untilTurnEnds = (
  threadId: string,
  name: string,
  call: Effect.Effect<McpSchema.CallToolResult>,
  progress: CallProgress,
) =>
  AgentRunner.use((runner) =>
    Effect.flatMap(runner.isBusy(threadId), (busy) =>
      busy
        ? Effect.raceFirst(
            call,
            Effect.map(runner.turnEnded(threadId), () =>
              text(
                progress.wasSent
                  ? `The turn ended while ${name} was running, so it may or may not have finished. Check with the user before you call it again.`
                  : `The turn ended before ${name} ran.`,
                true,
              ),
            ),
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
    const messages: ReadonlyArray<unknown> = Array.isArray(body.value) ? body.value : [body.value]
    const cancelled = new Set(
      messages.flatMap((message) => CancelledNotificationSchema.safeParse(message).data?.params.requestId ?? []),
    )
    for (const requestId of cancelled) calls.get(keyOf(requestId))?.abort()
    const remaining = messages.filter(
      (message) =>
        !CancelledNotificationSchema.safeParse(message).success &&
        !cancelled.has(Reflect.get(Object(message), "id") as string | number),
    )
    if (remaining.length === 0) return HttpServerResponse.empty({ status: 202 })

    const context = yield* Effect.context<
      AgentRunner | RemoteServices | Threads | HttpServerRequest.HttpServerRequest
    >()
    const run = Effect.runPromiseWith(context)
    const response = yield* Effect.promise((signal) =>
      answerWith(
        service.value,
        Array.isArray(body.value) ? remaining : remaining[0],
        new Request(new URL(request.url, "http://127.0.0.1"), { method: "POST", headers: request.headers }),
        (requestId, tool, args) => {
          const key = keyOf(requestId)
          if (calls.has(key)) {
            const refusal = text(`Another call with this request id is open, so ${tool} did not run.`, true)
            return Promise.resolve(encodeResult(refusal) as CallToolResult)
          }
          const cancel = new AbortController()
          calls.set(key, cancel)
          const progress: CallProgress = { isAsking: false, wasSent: false }
          const call = callServiceTool(threadId.value, name, tool, args, progress).pipe(Effect.provide(context))
          return run(
            Effect.flatMap(
              pending.run(
                threadId.value,
                tool,
                untilTurnEnds(threadId.value, tool, call, progress).pipe(Effect.provide(context)),
                () => progress.isAsking,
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

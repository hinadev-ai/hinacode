// oxlint-disable unicorn/prefer-add-event-listener -- MCP clients take callbacks, not event listeners
import { setTimeout as delay } from "node:timers/promises"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import {
  type ClientCapabilities,
  ErrorCode,
  isJSONRPCErrorResponse,
  McpError,
  ResultSchema,
  ToolSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { Option, Schema } from "effect"
import { CALL_TIMEOUT_MS } from "./guardedFetch.ts"
import { failWith, RemoteServiceError } from "./problem.ts"
import { redactJson, type ServiceEndpoint } from "./serviceFetch.ts"

const CLIENT_CAPABILITIES: ClientCapabilities = {}
const CONNECT_TIMEOUT_MS = 15_000
const STREAM_END_GRACE_MS = 1000
const RESUME_DELAY_MS = 1000
const MAX_EMPTY_RESUMES = 20
const CLOSE_TIMEOUT_MS = 2000
const MAX_TOOL_PAGES = 20
const MAX_TOOLS = 500
const MAX_TOOL_LEVELS = 64
const MAX_ERROR_CHARS = 2000
const TOOL_NAME = /^[\w.-]{1,128}$/

export const ToolDefinition = Schema.Struct({
  name: Schema.String,
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  inputSchema: Schema.Record(Schema.String, Schema.Json),
  annotations: Schema.optionalKey(
    Schema.Struct({
      title: Schema.optionalKey(Schema.String),
      readOnlyHint: Schema.optionalKey(Schema.Boolean),
      destructiveHint: Schema.optionalKey(Schema.Boolean),
      idempotentHint: Schema.optionalKey(Schema.Boolean),
      openWorldHint: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  _meta: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
})
export type ToolDefinition = typeof ToolDefinition.Type

const AppVisibility = Schema.Struct({ ui: Schema.Struct({ visibility: Schema.Array(Schema.Json) }) })
const declaresVisibility = Schema.is(AppVisibility)

export const visibilityOf = ({ _meta }: ToolDefinition) =>
  declaresVisibility(_meta)
    ? _meta.ui.visibility.map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry))).toSorted()
    : null

export const isForModel = (tool: ToolDefinition) => visibilityOf(tool)?.includes("model") ?? true

const fitsIn = (levels: number, value: unknown): boolean =>
  typeof value !== "object" ||
  value === null ||
  (levels > 0 && Object.values(value).every((child) => fitsIn(levels - 1, child)))

export const isShallow = (tool: unknown) => fitsIn(MAX_TOOL_LEVELS, tool)

const decodeTool = (tool: unknown) =>
  ToolSchema.safeParse(tool).success
    ? Option.filter(Schema.decodeUnknownOption(ToolDefinition)(tool), ({ name }) => TOOL_NAME.test(name))
    : Option.none()

export class CallLostError extends Error {
  readonly status: number | undefined
  constructor(detail = "", status?: number) {
    super(detail)
    this.status = status
  }
}

export class ServiceAnswerError extends Error {}

export const isTransportFailure = ({ code }: McpError) =>
  code === ErrorCode.ConnectionClosed || code === ErrorCode.RequestTimeout

interface Sent {
  readonly method?: string
  readonly id?: string | number
}

const messageIn = (init: RequestInit | undefined): Sent =>
  typeof init?.body === "string" ? (JSON.parse(init.body) as Sent) : {}

const isEventStream = (response: Response) =>
  (response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/event-stream")

const unreachable = () => new RemoteServiceError({ problem: "unreachable" })

const connect = (client: Client, transport: StreamableHTTPClientTransport, signal: AbortSignal) => {
  const stopped = Promise.withResolvers<never>()
  const onAbort = () => stopped.reject(signal.reason)
  signal.addEventListener("abort", onAbort)
  const timer = setTimeout(() => stopped.reject(unreachable()), CONNECT_TIMEOUT_MS)
  return Promise.race([client.connect(transport, { timeout: CONNECT_TIMEOUT_MS, signal }), stopped.promise]).finally(
    () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", onAbort)
    },
  )
}

const withSession = async <A>(
  { url, fetch, sendOnce }: ServiceEndpoint,
  use: (client: Client, onEventId: (id: string) => void) => Promise<A>,
  signal: AbortSignal,
  onCall: () => void = () => undefined,
  onRefusal: (message: string) => void = () => undefined,
) => {
  const lost = Promise.withResolvers<never>()
  lost.promise.catch(() => undefined)
  let lastEventId: string | undefined
  let resumedFrom: string | undefined
  let emptyResumes = 0
  let resumeTimer: NodeJS.Timeout | undefined
  let callId: string | number | undefined
  let latest = {}
  let address: string | URL = url
  const watchEnd = (response: Response, request: object) => {
    const lose = () => {
      if (latest === request) lost.reject(unreachable())
    }
    const resumeDelay = () => Math.min(transport["_serverRetryMs"] ?? RESUME_DELAY_MS, CALL_TIMEOUT_MS)
    const onEnd = () => {
      if (latest !== request) return
      clearTimeout(resumeTimer)
      resumeTimer = setTimeout(() => {
        if (lastEventId === undefined) return lose()
        resumeTimer = setTimeout(lose, resumeDelay()).unref()
      }, STREAM_END_GRACE_MS).unref()
    }
    if (response.body === null) {
      onEnd()
      return response
    }
    const reader = response.body.getReader()
    const watched = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        try {
          const { done, value } = await reader.read()
          if (!done) return controller.enqueue(value)
          controller.close()
          onEnd()
        } catch (error) {
          controller.error(error)
          if (error instanceof RemoteServiceError) lost.reject(error)
          else onEnd()
        }
      },
      cancel: (reason) => reader.cancel(reason),
    })
    return new Response(watched, response)
  }
  const transport = new StreamableHTTPClientTransport(url, {
    fetch: async (input, init) => {
      if (init?.method === "GET") {
        const headers = new Headers(init.headers)
        const from = headers.get("last-event-id") ?? lastEventId
        if (from === undefined) return new Response(null, { status: 405 })
        clearTimeout(resumeTimer)
        emptyResumes = from === resumedFrom ? emptyResumes + 1 : 0
        resumedFrom = from
        if (emptyResumes > MAX_EMPTY_RESUMES) lost.reject(unreachable())
        headers.set("last-event-id", from)
        const resumed = await fetch(input, { ...init, headers })
        if (resumed.status === 405 || (resumed.ok && !isEventStream(resumed))) lost.reject(unreachable())
        return watchEnd(resumed, latest)
      }
      const { method, id } = messageIn(init)
      const request = method === undefined ? {} : (latest = {})
      if (method === "tools/call") {
        callId = id
        const signals = init?.signal ? [init.signal, signal] : [signal]
        const answer = await sendOnce(address, { ...init, signal: AbortSignal.any(signals) }, onCall)
        if (answer.status < 300 || answer.status >= 400) return watchEnd(answer, request)
        await answer.body?.cancel()
        throw new StreamableHTTPError(answer.status, "The service redirected the call")
      }
      address = input
      return watchEnd(await fetch(input, init), request)
    },
  })
  transport.onmessage = (message) => {
    if (isJSONRPCErrorResponse(message) && String(message.id) === String(callId)) onRefusal(message.error.message)
  }
  const client = new Client({ name: "HinaCode", version: "0.1.0" }, { capabilities: CLIENT_CAPABILITIES })
  client.onerror = (error) => {
    if (error.message.startsWith("Maximum reconnection attempts")) lost.reject(error)
  }
  try {
    await connect(client, transport, signal)
    return await Promise.race([use(client, (id) => (lastEventId = id)), lost.promise])
  } finally {
    clearTimeout(resumeTimer)
    void Promise.race([transport.terminateSession(), delay(CLOSE_TIMEOUT_MS, undefined, { ref: false })])
      .catch(() => undefined)
      .finally(() => client.close())
  }
}

export const listTools = (endpoint: ServiceEndpoint, signal: AbortSignal): Promise<ReadonlyArray<ToolDefinition>> =>
  withSession(
    endpoint,
    async (client) => {
      const tools = new Map<string, ToolDefinition>()
      const cursors = new Set<string>()
      let cursor: string | undefined
      for (let read = 0; read < MAX_TOOL_PAGES; read++) {
        const params = cursor === undefined ? {} : { cursor }
        const listed = await client.request({ method: "tools/list", params }, ResultSchema, { signal })
        const page: unknown = listed["tools"]
        if (!Array.isArray(page)) return failWith("notMcp")
        for (const tool of redactJson(endpoint, page.filter(isShallow)).flatMap((entry) =>
          Option.toArray(decodeTool(entry)),
        )) {
          if (!tools.has(tool.name)) tools.set(tool.name, tool)
        }
        const next = listed["nextCursor"]
        if (typeof next !== "string" || next === "" || cursors.has(next)) break
        cursors.add((cursor = next))
      }
      return [...tools.values()].slice(0, MAX_TOOLS)
    },
    signal,
  )

export const callTool = async (
  endpoint: ServiceEndpoint,
  call: { readonly name: string; readonly arguments: Record<string, unknown> },
  signal: AbortSignal,
): Promise<Record<string, unknown>> => {
  let sent = false
  let refusal: string | undefined
  const shown = (message: string) => endpoint.redact(message).slice(0, MAX_ERROR_CHARS)
  try {
    const result = await withSession(
      endpoint,
      (client, onresumptiontoken) =>
        client.request({ method: "tools/call", params: call }, ResultSchema, {
          signal,
          timeout: CALL_TIMEOUT_MS,
          onresumptiontoken,
        }),
      signal,
      () => {
        signal.throwIfAborted()
        sent = true
      },
      (message) => (refusal = message),
    )
    return redactJson(endpoint, { content: [], ...result })
  } catch (error) {
    if (!sent) throw error
    if (refusal !== undefined) throw new ServiceAnswerError(shown(refusal))
    if (error instanceof StreamableHTTPError) throw new CallLostError(shown(error.message), error.code)
    if (error instanceof RemoteServiceError && error.problem === "tooLarge") {
      throw new CallLostError("The answer was too large", 200)
    }
    throw new CallLostError()
  }
}

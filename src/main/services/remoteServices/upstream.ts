// oxlint-disable unicorn/prefer-add-event-listener -- MCP clients take callbacks, not event listeners
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import {
  type CallToolResult,
  CallToolResultSchema,
  type ClientCapabilities,
  ErrorCode,
  McpError,
  ResultSchema,
  ToolSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { Option, Schema } from "effect"
import { CALL_TIMEOUT_MS } from "./guardedFetch.ts"
import { failWith, RemoteServiceError } from "./problem.ts"
import type { ServiceEndpoint } from "./serviceFetch.ts"

const CLIENT_CAPABILITIES: ClientCapabilities = {}
const CONNECT_TIMEOUT_MS = 15_000
const STREAM_END_GRACE_MS = 1000
const MAX_TOOL_PAGES = 20
const MAX_TOOLS = 500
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

export const isForModel = ({ _meta }: ToolDefinition) =>
  !declaresVisibility(_meta) || _meta.ui.visibility.includes("model")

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

const isEventStream = (response: Response) =>
  (response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/event-stream")

const isToolCall = (init: RequestInit | undefined) =>
  typeof init?.body === "string" && Reflect.get(JSON.parse(init.body) as object, "method") === "tools/call"

const withSession = async <A>(
  { url, fetch, sendOnce }: ServiceEndpoint,
  use: (client: Client, onEventId: () => void) => Promise<A>,
  signal: AbortSignal,
  onCall: () => void = () => undefined,
) => {
  const lost = Promise.withResolvers<never>()
  lost.promise.catch(() => undefined)
  let resumable = false
  let latest = {}
  let address: string | URL = url
  const watchEnd = (response: Response, request: object) => {
    if (!isEventStream(response) || response.body === null) return response
    const reader = response.body.getReader()
    const onEnd = () =>
      void setTimeout(() => {
        if (!resumable && latest === request) lost.reject(new RemoteServiceError({ problem: "unreachable" }))
      }, STREAM_END_GRACE_MS).unref()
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
        if (!new Headers(init.headers).has("last-event-id")) return new Response(null, { status: 405 })
        const resumed = await fetch(input, init)
        if (resumed.status === 405) lost.reject(new RemoteServiceError({ problem: "unreachable" }))
        return watchEnd(resumed, latest)
      }
      const request = (latest = {})
      if (isToolCall(init)) {
        const answer = await sendOnce(address, init, onCall)
        if (answer.status < 300 || answer.status >= 400) return watchEnd(answer, request)
        await answer.body?.cancel()
        throw new StreamableHTTPError(answer.status, "The service redirected the call")
      }
      address = input
      return watchEnd(await fetch(input, init), request)
    },
  })
  const client = new Client({ name: "HinaCode", version: "0.1.0" }, { capabilities: CLIENT_CAPABILITIES })
  client.onerror = (error) => {
    if (error.message.startsWith("Maximum reconnection attempts")) lost.reject(error)
  }
  try {
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS, signal })
    return await Promise.race([use(client, () => (resumable = true)), lost.promise])
  } finally {
    void transport
      .terminateSession()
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
        for (const tool of page.flatMap((entry) => Option.toArray(decodeTool(entry)))) {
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
): Promise<CallToolResult> => {
  let sent = false
  try {
    return await withSession(
      endpoint,
      (client, onresumptiontoken) =>
        client.request({ method: "tools/call", params: call }, CallToolResultSchema, {
          signal,
          timeout: CALL_TIMEOUT_MS,
          onresumptiontoken,
        }),
      signal,
      () => (sent = true),
    )
  } catch (error) {
    if (!sent) throw error
    if (error instanceof McpError && !isTransportFailure(error)) {
      throw new ServiceAnswerError(error.message.slice(0, MAX_ERROR_CHARS))
    }
    if (error instanceof StreamableHTTPError) {
      throw new CallLostError(error.message.slice(0, MAX_ERROR_CHARS), error.code)
    }
    if (error instanceof RemoteServiceError && error.problem === "tooLarge") {
      throw new CallLostError("The answer was too large", 200)
    }
    throw new CallLostError()
  }
}

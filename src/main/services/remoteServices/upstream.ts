// oxlint-disable unicorn/prefer-add-event-listener -- MCP clients take callbacks, not event listeners
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import {
  type CallToolResult,
  CallToolResultSchema,
  type ClientCapabilities,
  ErrorCode,
  ListToolsResultSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js"
import { Schema } from "effect"
import { CALL_TIMEOUT_MS } from "./guardedFetch.ts"
import { RemoteServiceError } from "./problem.ts"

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

const decodeTool = Schema.decodeUnknownSync(ToolDefinition)

export class CallLostError extends Error {}

export class ServiceAnswerError extends Error {}

export const isTransportFailure = ({ code }: McpError) =>
  code === ErrorCode.ConnectionClosed || code === ErrorCode.RequestTimeout

const isEventStream = (response: Response) =>
  (response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/event-stream")

const withSession = async <A>(
  { url, fetch }: { readonly url: URL; readonly fetch: FetchLike },
  use: (client: Client, onEventId: () => void) => Promise<A>,
  signal?: AbortSignal,
) => {
  const lost = Promise.withResolvers<never>()
  lost.promise.catch(() => undefined)
  let resumable = false
  let latest = {}
  const watchEnd = (response: Response, request: object) => {
    if (!isEventStream(response) || response.body === null) return response
    const ended = new TransformStream({
      flush: () => {
        setTimeout(() => {
          if (!resumable && latest === request) lost.reject(new RemoteServiceError({ problem: "unreachable" }))
        }, STREAM_END_GRACE_MS).unref()
      },
    })
    return new Response(response.body.pipeThrough(ended), response)
  }
  const transport = new StreamableHTTPClientTransport(url, {
    fetch: async (input, init) => {
      if (init?.method === "GET") {
        if (!new Headers(init.headers).has("last-event-id")) return new Response(null, { status: 405 })
        const resumed = await fetch(input, init)
        if (resumed.status === 405) lost.reject(new RemoteServiceError({ problem: "unreachable" }))
        return resumed
      }
      const request = (latest = {})
      return watchEnd(await fetch(input, init), request)
    },
  })
  const client = new Client({ name: "HinaCode", version: "0.1.0" }, { capabilities: CLIENT_CAPABILITIES })
  client.onerror = (error) => {
    if (!resumable || error.message.startsWith("Maximum reconnection attempts")) lost.reject(error)
  }
  try {
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS, ...(signal && { signal }) })
    return await Promise.race([use(client, () => (resumable = true)), lost.promise])
  } finally {
    void transport
      .terminateSession()
      .catch(() => undefined)
      .finally(() => client.close())
  }
}

type Endpoint = Parameters<typeof withSession>[0]

export const listTools = (endpoint: Endpoint, signal: AbortSignal): Promise<ReadonlyArray<ToolDefinition>> =>
  withSession(
    endpoint,
    async (client) => {
      const tools: Array<ToolDefinition> = []
      let cursor: string | undefined
      for (let page = 0; page < MAX_TOOL_PAGES; page++) {
        const params = cursor === undefined ? {} : { cursor }
        const listed = await client.request({ method: "tools/list", params }, ListToolsResultSchema, { signal })
        for (const tool of listed.tools) if (TOOL_NAME.test(tool.name)) tools.push(decodeTool(tool))
        cursor = listed.nextCursor
        if (cursor === undefined) break
      }
      return tools.slice(0, MAX_TOOLS)
    },
    signal,
  )

export const callTool = async (
  endpoint: Endpoint,
  call: { readonly name: string; readonly arguments: Record<string, unknown> },
  signal: AbortSignal,
): Promise<CallToolResult> => {
  let sent = false
  try {
    return await withSession(
      endpoint,
      (client, onresumptiontoken) => {
        sent = true
        return client.request({ method: "tools/call", params: call }, CallToolResultSchema, {
          signal,
          timeout: CALL_TIMEOUT_MS,
          onresumptiontoken,
        })
      },
      signal,
    )
  } catch (error) {
    if (error instanceof RemoteServiceError && error.problem === "needsSignIn") throw error
    const isAnswer =
      (error instanceof McpError && !isTransportFailure(error)) ||
      (error instanceof StreamableHTTPError && error.code !== undefined && error.code >= 400 && error.code < 500)
    if (sent && isAnswer) throw new ServiceAnswerError(error.message.slice(0, MAX_ERROR_CHARS))
    if (sent) throw new CallLostError()
    throw error
  }
}

import { Context, Duration, Effect, Option } from "effect"
import { HttpServerRequest } from "effect/http"
import type { McpConnection, ProviderId } from "../../shared/agent.ts"
import { MCP_TOOL_TIMEOUT_SECONDS } from "../agents/provider.ts"

const TIMEOUT_PARAMETER = "toolTimeout"
const SHORTEST_TIMEOUT_SECONDS = Math.min(...Object.values(MCP_TOOL_TIMEOUT_SECONDS))
const ANSWER_MARGIN_SECONDS = 30

export const connectionOf = (provider: ProviderId, { url, headers }: McpConnection): McpConnection => {
  const target = new URL(url)
  target.searchParams.set(TIMEOUT_PARAMETER, String(MCP_TOOL_TIMEOUT_SECONDS[provider]))
  return { url: target.href, headers }
}

export const InScript = Context.Reference<boolean>("hinacode/mcp/InScript", { defaultValue: () => false })

export const callLimit = Effect.gen(function* () {
  if (yield* InScript) return Duration.infinity
  const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest)
  const declared = Option.match(request, {
    onNone: () => 0,
    onSome: ({ url }) => Number(new URL(url, "http://localhost").searchParams.get(TIMEOUT_PARAMETER)),
  })
  return Duration.seconds((declared > 0 ? declared : SHORTEST_TIMEOUT_SECONDS) - ANSWER_MARGIN_SECONDS)
})

import { createServer } from "node:http"
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import { Effect, Layer, Option } from "effect"
import { McpProtocol, McpServer as AiMcpServer } from "effect/ai"
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"
import { McpCredentials } from "./credentials.ts"
import { secretRoute } from "./secretRoute.ts"
import * as Tools from "./tools/index.ts"

const MCP_PATH = "/mcp"

const requireCredential = HttpRouter.middleware(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const credentials = yield* McpCredentials
    const threadExists = (threadId: string) =>
      sql`SELECT 1 FROM thread WHERE id = ${threadId}`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orElseSucceed(() => false),
      )
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const threadId = credentials.authenticate(request.headers["authorization"])
        if (Option.isNone(threadId) || !(yield* threadExists(threadId.value))) {
          return HttpServerResponse.jsonUnsafe({ error: "invalid_token" }, { status: 401 })
        }
        return yield* httpEffect
      })
  }),
).layer

const httpServer = HttpRouter.serve(
  Tools.layer.pipe(
    Layer.provideMerge(
      AiMcpServer.layerHttp({
        name: "hinacode",
        version: "0.1.0",
        path: MCP_PATH,
        protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
        allowSessionTermination: true,
      }).pipe(Layer.provide(requireCredential)),
    ),
    Layer.merge(secretRoute),
  ),
  { disableListenLog: true, disableLogger: true },
).pipe(Layer.provideMerge(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })))

const announce = Layer.effectDiscard(
  Effect.gen(function* () {
    const { address } = yield* HttpServer.HttpServer
    if (address._tag === "UnixPathAddress") return yield* Effect.die("MCP server must listen on TCP")
    const url = `http://127.0.0.1:${address.port}${MCP_PATH}`
    yield* Effect.logInfo("mcp server listening", url)
    yield* (yield* McpCredentials).listening(url)
  }),
)

export const layer = announce.pipe(Layer.provide(httpServer))

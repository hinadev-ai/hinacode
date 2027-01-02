import { createServer } from "node:http"
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import { Effect, Layer, Option } from "effect"
import { McpProtocol, McpServer as AiMcpServer } from "effect/ai"
import { HttpRouter, HttpServer, HttpServerRequest } from "effect/http"
import { authenticatedThread, invalidToken } from "./authenticatedThread.ts"
import { McpCredentials } from "./credentials.ts"
import { secretRoute } from "./secretRoute.ts"
import { serviceRoute } from "./serviceRoute.ts"
import * as Tools from "./tools/index.ts"

const MCP_PATH = "/mcp"

const requireCredential = HttpRouter.middleware(
  Effect.gen(function* () {
    const authenticated = yield* authenticatedThread
    return (httpEffect) =>
      Effect.gen(function* () {
        const { headers } = yield* HttpServerRequest.HttpServerRequest
        if (Option.isNone(yield* authenticated(headers["authorization"]))) return invalidToken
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
    Layer.merge(serviceRoute),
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

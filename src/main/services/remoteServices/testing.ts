import { createHash, randomUUID } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { setTimeout } from "node:timers/promises"
import { gzipSync } from "node:zlib"

interface Grant {
  readonly clientId: string
  readonly challenge: string
  readonly redirectUri: string
}

export interface MockServiceOptions {
  readonly port?: number
  readonly tokenLifeSeconds?: number
}

const TOOLS = [
  {
    name: "list_models",
    description: "List the models",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "generate_video",
    description: "Generate a video. Spends credits.",
    inputSchema: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] },
    _meta: { ui: { resourceUri: "ui://studio/generations" }, "studio/revision": 3 },
  },
  {
    name: "refresh_generations",
    description: "Refresh the panel",
    inputSchema: { type: "object", properties: {} },
    _meta: { ui: { resourceUri: "ui://studio/generations", visibility: ["app"] } },
  },
]

const readBody = async (request: IncomingMessage) => {
  let body = ""
  for await (const chunk of request) body += String(chunk)
  return body
}

export interface MockRequest {
  readonly method: string
  readonly id: number | undefined
  readonly headers: IncomingMessage["headers"]
  readonly response: ServerResponse
}

export const startMockService = async ({ port = 0, tokenLifeSeconds = 3600 }: MockServiceOptions = {}) => {
  const state = {
    tools: TOOLS as ReadonlyArray<Record<string, unknown>>,
    calls: [] as Array<{ readonly name: string; readonly arguments: unknown }>,
    clientCapabilities: undefined as unknown,
    seenTokens: [] as Array<string>,
    refreshes: 0,
    refusedRefreshes: 0,
    revocations: 0,
    registrations: [] as Array<{ readonly redirect_uris: ReadonlyArray<string> }>,
    outage: false,
    refusesClients: false,
    refusesUser: false,
    requiresSignIn: true,
    loseNextCall: false,
    streams: false,
    dropsStreams: false,
    callDelayMs: 0,
    issuesRefreshTokens: true,
    clientSecret: undefined as string | undefined,
    refusesTokens: false,
    refusesAfterCall: false,
    callStatus: undefined as number | undefined,
    redirects: "none" as "none" | "always" | "calls",
    straysDuringCalls: false,
    pingsDuringCalls: "none" as "none" | "drops" | "ends",
    callAnswer: undefined as Record<string, unknown> | undefined,
    refreshDelayMs: 0,
    refreshRequests: 0,
    refreshOutage: false,
    sessionId: undefined as string | undefined,
    intercept: undefined as ((request: MockRequest) => boolean) | undefined,
    floodsList: false,
    floodsCalls: "none" as "none" | "direct" | "resumed",
    nextCursor: undefined as string | undefined,
    lists: 0,
    listDelayMs: 0,
    tokenAnswer: {} as Record<string, unknown>,
    subject: undefined as string | undefined,
    challengeMethods: ["S256"] as ReadonlyArray<string> | undefined,
    resource: undefined as string | undefined,
    authorizationEndpoint: undefined as string | undefined,
    revocationCredentials: undefined as string | undefined,
    tokenCredentials: undefined as string | undefined,
    clientAuthMethod: "client_secret_post",
    holdCalls: undefined as Promise<void> | undefined,
    issuer: undefined as string | undefined,
    redirectIssuer: undefined as string | undefined,
    resourceMetadataUrl: undefined as string | undefined,
    tokenEndpoint: undefined as string | undefined,
  }
  const grants = new Map<string, Grant>()
  const access = new Set<string>()
  const refreshTokens = new Set<string>()

  const issue = () => {
    const tokens = { access_token: `access-${randomUUID()}`, refresh_token: `refresh-${randomUUID()}` }
    access.add(tokens.access_token)
    refreshTokens.add(tokens.refresh_token)
    state.seenTokens.push(tokens.access_token, tokens.refresh_token)
    const { refresh_token, ...withoutRefresh } = tokens
    const granted = state.issuesRefreshTokens ? { ...withoutRefresh, refresh_token } : withoutRefresh
    return { ...granted, token_type: "Bearer", expires_in: tokenLifeSeconds, ...state.tokenAnswer }
  }

  const json = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
    void response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body))

  const mcp = async (request: IncomingMessage, response: ServerResponse, origin: string) => {
    const flood = () =>
      void response
        .writeHead(200, { "content-type": "text/event-stream", "content-encoding": "gzip" })
        .end(gzipSync(`data: ${"x".repeat(2 ** 25)}\n\n`))
    const intercepts = (method: string, id?: number) =>
      state.intercept?.({ method, id, headers: request.headers, response }) === true
    if (request.method !== "POST" && intercepts(request.method ?? "")) return
    if (request.method === "GET" && state.floodsCalls === "resumed") return flood()
    if (request.method !== "POST") return void response.writeHead(405).end()
    const body = JSON.parse(await readBody(request)) as {
      id?: number
      method?: string
      params?: { name: string; arguments: unknown; protocolVersion?: string; capabilities?: unknown }
    }
    const isRedirected = state.redirects === "always" || (state.redirects === "calls" && body.method === "tools/call")
    if (isRedirected && request.url === "/mcp") {
      if (body.method === "tools/call") state.calls.push({ name: "redirected", arguments: {} })
      return void response.writeHead(307, { location: "/mcp/" }).end()
    }
    const token = (request.headers["authorization"] ?? "").replace("Bearer ", "")
    if (state.requiresSignIn && (state.refusesTokens || !access.has(token))) {
      const metadata = state.resourceMetadataUrl ?? `${origin}/.well-known/oauth-protected-resource/mcp`
      return json(
        response,
        401,
        { error: "invalid_token" },
        { "www-authenticate": `Bearer resource_metadata="${metadata}", scope="video offline_access"` },
      )
    }
    if (body.method === "tools/call" && body.params !== undefined && state.intercept !== undefined) {
      state.calls.push({ name: body.params.name, arguments: body.params.arguments })
      if (intercepts(body.method, body.id)) return
      state.calls.pop()
    } else if (intercepts(body.method ?? "", body.id)) return
    if (body.id === undefined || body.method === undefined) return void response.writeHead(202).end()
    const answer = (result: unknown) => {
      const message = { jsonrpc: "2.0", id: body.id, result }
      return state.streams
        ? void response
            .writeHead(200, { "content-type": "text/event-stream" })
            .end(`event: message\ndata: ${JSON.stringify(message)}\n\n`)
        : json(response, 200, message)
    }
    if (body.method === "initialize") {
      state.clientCapabilities = body.params?.capabilities
      if (state.sessionId !== undefined) response.setHeader("mcp-session-id", state.sessionId)
      return answer({
        protocolVersion: body.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "Mock Studio", version: "1" },
      })
    }
    if (body.method === "tools/list") {
      state.lists++
      await setTimeout(state.listDelayMs)
      if (state.floodsList) {
        const list = JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { tools: [], filler: "x".repeat(2 ** 26) },
        })
        return void response
          .writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" })
          .end(gzipSync(list))
      }
      return answer({ tools: state.tools, ...(state.nextCursor !== undefined && { nextCursor: state.nextCursor }) })
    }
    if (body.method === "tools/call" && body.params !== undefined) {
      state.calls.push({ name: body.params.name, arguments: body.params.arguments })
      if (state.loseNextCall) {
        state.loseNextCall = false
        return void request.socket.destroy()
      }
      if (state.floodsCalls === "direct") return flood()
      if (state.dropsStreams || state.floodsCalls === "resumed") {
        return void response.writeHead(200, { "content-type": "text/event-stream" }).end("id: 1\ndata: \n\n")
      }
      if (state.refusesAfterCall) access.delete(token)
      if (state.refusesAfterCall) return json(response, 401, { error: "invalid_token" })
      if (state.callStatus !== undefined) return json(response, state.callStatus, { error: "no" })
      if (state.callAnswer !== undefined) return json(response, 200, state.callAnswer)
      if (state.pingsDuringCalls !== "none") {
        response.writeHead(200, { "content-type": "text/event-stream" })
        response.write(`data: ${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n\n`)
        await setTimeout(200)
        return void (state.pingsDuringCalls === "drops" ? response.destroy() : response.end())
      }
      await state.holdCalls
      if (state.straysDuringCalls) {
        const progress = {
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: { progressToken: 99, progress: 1 },
        }
        response.writeHead(200, { "content-type": "text/event-stream" })
        response.write(`data: ping\n\ndata: ${JSON.stringify(progress)}\n\n`)
        await setTimeout(50)
        const result = { content: [{ type: "text", text: `${body.params.name} done` }] }
        return void response.end(`data: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result })}\n\n`)
      }
      await setTimeout(state.callDelayMs)
      return answer({
        content: [{ type: "text", text: `${body.params.name} done` }],
        structuredContent: { tool: body.params.name },
        _meta: { "studio/panel": { page: 1 } },
      })
    }
    return json(response, 200, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } })
  }

  const token = async (request: IncomingMessage, response: ServerResponse) => {
    const params = new URLSearchParams(await readBody(request))
    const refused = () => json(response, 400, { error: "invalid_grant" })
    state.tokenCredentials = request.headers["authorization"]
    const isPost = state.clientAuthMethod === "client_secret_post"
    if (state.clientSecret !== undefined && isPost && params.get("client_secret") !== state.clientSecret) {
      return json(response, 401, { error: "invalid_client" })
    }
    if (params.get("grant_type") === "refresh_token") {
      state.refreshRequests++
      await setTimeout(state.refreshDelayMs)
      if (state.refreshOutage) return json(response, 503, {})
      if (!refreshTokens.delete(params.get("refresh_token") ?? "")) {
        state.refusedRefreshes++
        return refused()
      }
      state.refreshes++
      return json(response, 200, issue())
    }
    const grant = grants.get(params.get("code") ?? "")
    grants.delete(params.get("code") ?? "")
    const challenge = createHash("sha256")
      .update(params.get("code_verifier") ?? "")
      .digest("base64url")
    const matches =
      grant?.challenge === challenge &&
      (state.clientAuthMethod === "client_secret_basic" || grant.clientId === params.get("client_id")) &&
      grant.redirectUri === params.get("redirect_uri")
    if (!matches) return refused()
    if (state.subject === undefined) return json(response, 200, issue())
    const claims = { iss: `http://${request.headers.host}`, aud: grant.clientId, sub: state.subject }
    const idToken = ["{}", JSON.stringify(claims), ""].map((part) => Buffer.from(part).toString("base64url")).join(".")
    return json(response, 200, { ...issue(), id_token: idToken })
  }

  const authorize = (url: URL, response: ServerResponse, origin: string) => {
    const redirectUri = url.searchParams.get("redirect_uri") ?? ""
    const back = new URL(redirectUri)
    back.searchParams.set("state", url.searchParams.get("state") ?? "")
    back.searchParams.set("iss", state.redirectIssuer ?? origin)
    if (state.refusesUser) back.searchParams.set("error", "access_denied")
    else {
      const code = randomUUID()
      grants.set(code, {
        clientId: url.searchParams.get("client_id") ?? "",
        challenge: url.searchParams.get("code_challenge") ?? "",
        redirectUri,
      })
      back.searchParams.set("code", code)
    }
    response.writeHead(302, { location: back.href }).end()
  }

  const server = createServer((request, response) => {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const url = new URL(request.url ?? "/", origin)
    if (state.outage) return void request.socket.destroy()
    switch (url.pathname) {
      case "/mcp":
      case "/mcp/":
        return void mcp(request, response, origin)
      case "/.well-known/oauth-protected-resource/mcp":
        return json(response, 200, { resource: state.resource ?? `${origin}/mcp`, authorization_servers: [origin] })
      case "/.well-known/oauth-authorization-server":
        return json(response, 200, {
          issuer: state.issuer ?? origin,
          authorization_endpoint: state.authorizationEndpoint ?? `${origin}/authorize`,
          token_endpoint: state.tokenEndpoint ?? `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          revocation_endpoint: `${origin}/revoke`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: state.challengeMethods,
          token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
          authorization_response_iss_parameter_supported: true,
        })
      case "/register":
        return void readBody(request).then((body) => {
          if (state.refusesClients) return json(response, 403, { error: "invalid_client_metadata" })
          const client = JSON.parse(body) as { redirect_uris: ReadonlyArray<string> }
          state.registrations.push(client)
          const secret = state.clientSecret !== undefined && {
            client_secret: state.clientSecret,
            token_endpoint_auth_method: state.clientAuthMethod,
          }
          return json(response, 201, { ...client, client_id: randomUUID(), ...secret })
        })
      case "/authorize":
        return authorize(url, response, origin)
      case "/token":
        return void token(request, response)
      case "/revoke":
        return void readBody(request).then((body) => {
          state.revocations++
          state.revocationCredentials = request.headers["authorization"]
          refreshTokens.delete(new URLSearchParams(body).get("token") ?? "")
          access.clear()
          response.writeHead(200).end()
        })
      default:
        return void response.writeHead(404).end()
    }
  })
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve))
  return {
    state,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    connections: () => new Promise<number>((resolve) => server.getConnections((_, open) => resolve(open))),
    expireAccess: () => access.clear(),
    revokeSignIn: () => {
      access.clear()
      refreshTokens.clear()
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

export type MockService = Awaited<ReturnType<typeof startMockService>>

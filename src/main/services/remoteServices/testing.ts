import { createHash, randomUUID } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { setTimeout } from "node:timers/promises"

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
    return { ...granted, token_type: "Bearer", expires_in: tokenLifeSeconds }
  }

  const json = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
    void response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body))

  const mcp = async (request: IncomingMessage, response: ServerResponse, origin: string) => {
    if (request.method !== "POST") return void response.writeHead(405).end()
    const body = JSON.parse(await readBody(request)) as {
      id?: number
      method: string
      params?: { name: string; arguments: unknown; protocolVersion?: string; capabilities?: unknown }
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
    if (body.id === undefined) return void response.writeHead(202).end()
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
      return answer({
        protocolVersion: body.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "Mock Studio", version: "1" },
      })
    }
    if (body.method === "tools/list") return answer({ tools: state.tools })
    if (body.method === "tools/call" && body.params !== undefined) {
      state.calls.push({ name: body.params.name, arguments: body.params.arguments })
      if (state.loseNextCall) {
        state.loseNextCall = false
        return void request.socket.destroy()
      }
      if (state.dropsStreams) {
        return void response.writeHead(200, { "content-type": "text/event-stream" }).end("id: 1\ndata: \n\n")
      }
      await state.holdCalls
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
    if (state.clientSecret !== undefined && params.get("client_secret") !== state.clientSecret) {
      return json(response, 401, { error: "invalid_client" })
    }
    if (params.get("grant_type") === "refresh_token") {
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
      grant.clientId === params.get("client_id") &&
      grant.redirectUri === params.get("redirect_uri")
    return matches ? json(response, 200, issue()) : refused()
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
        return void mcp(request, response, origin)
      case "/.well-known/oauth-protected-resource/mcp":
        return json(response, 200, { resource: `${origin}/mcp`, authorization_servers: [origin] })
      case "/.well-known/oauth-authorization-server":
        return json(response, 200, {
          issuer: state.issuer ?? origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: state.tokenEndpoint ?? `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          revocation_endpoint: `${origin}/revoke`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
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
            token_endpoint_auth_method: "client_secret_post",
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

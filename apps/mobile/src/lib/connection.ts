import { Effect, Exit, Option, Schema, SchemaAST } from "effect"
import { create } from "zustand"
import {
  mutations,
  type PushEvent,
  type RpcEnvelope,
  type RpcMethod,
  RpcMethods,
  type RpcRequest,
  type RpcResponse,
} from "@shared/contract.ts"
import type { HostApproval, HostRefusal } from "@shared/domain.ts"
import { encodeKey, type KeyPair } from "@shared/noise.ts"
import { learnFromAnswer, learnFromPush, makeOwners, type Owners, stampEnvironment } from "@shared/owners.ts"
import { dialPlan, pairingUrl, parsePairingUrl } from "@shared/remote.ts"
import { type Entity, routes } from "@shared/routes.ts"
import { copy } from "./copy"
import type { StoredServer } from "./stored-target"
import {
  CONNECT_TIMEOUT_MS,
  PROBE_TIMEOUT_MS,
  RpcError,
  Transport,
  type TransportMessages,
  type TransportStatus,
} from "@shared/transport.ts"

export { RpcError } from "@shared/transport.ts"

export type ConnectionStatus = TransportStatus

export interface Server extends StoredServer {
  readonly status: ConnectionStatus
  readonly error: string | null
  readonly refusal: HostRefusal | null
  readonly approval: HostApproval | null
  readonly features: ReadonlySet<string>
  readonly generation: number
  readonly listed: boolean
}

interface ConnectionState {
  readonly servers: readonly Server[]
  readonly paired: boolean
  readonly status: ConnectionStatus
  readonly generation: number
  readonly features: ReadonlySet<string>
}

const statusRank: Record<ConnectionStatus, number> = {
  connected: 4,
  approval: 3,
  connecting: 2,
  offline: 1,
  unauthorized: 0,
}

const summarize = (servers: readonly Server[]): ConnectionState => {
  const connected = servers.filter((server) => server.status === "connected")
  return {
    servers,
    paired: servers.some((server) => server.status !== "unauthorized"),
    status: servers.reduce<ConnectionStatus>(
      (best, server) => (statusRank[server.status] > statusRank[best] ? server.status : best),
      servers.length === 0 ? "offline" : "unauthorized",
    ),
    generation: servers.reduce((sum, server) => sum + server.generation, 0),
    features:
      connected.length === 0
        ? new Set()
        : new Set(
            [...connected[0]!.features].filter((feature) => connected.every((server) => server.features.has(feature))),
          ),
  }
}

export const useConnection = create<ConnectionState>()(() => summarize([]))

const updateServer = (id: string, patch: Partial<Server> | ((server: Server) => Partial<Server>)) =>
  useConnection.setState((state) =>
    summarize(
      state.servers.map((server) =>
        server.id === id ? { ...server, ...(typeof patch === "function" ? patch(server) : patch) } : server,
      ),
    ),
  )

const transports = new Map<string, Transport>()
let foreground = true
let watching: readonly string[] = []
const owners = makeOwners()
export type RememberedAnswers = Readonly<Partial<Record<RpcMethod, { readonly payload: string; readonly result: unknown }>>>

const remembered = new Map<string, RememberedAnswers>()
const relaunchLists: readonly RpcMethod[] = [
  "projects.list",
  "threads.list",
  "worktrees.list",
  "pullRequests.all",
  "artifacts.list",
  "linear.issues",
]
const forRelaunch = (answers: RememberedAnswers): RememberedAnswers =>
  Object.fromEntries(relaunchLists.flatMap((method) => (answers[method] ? [[method, answers[method]]] : [])))
const rememberListeners = new Set<(serverId: string, answers: RememberedAnswers) => void>()
const listeners = new Set<(event: PushEvent) => void>()

export function restoreAnswers(serverId: string, answers: RememberedAnswers) {
  if (remembered.has(serverId) || !useConnection.getState().servers.some((server) => server.id === serverId)) return
  remembered.set(serverId, answers)
  const unclaimed: Owners = {
    ...owners,
    teach: (environmentId, entity, id) => {
      if (owners.owner(entity, id) === undefined) owners.teach(environmentId, entity, id)
    },
  }
  for (const method of relaunchLists)
    learnFromAnswer(unclaimed, serverId, method, undefined, answers[method]?.result)
}

export function onRemembered(listener: (serverId: string, answers: RememberedAnswers) => void) {
  rememberListeners.add(listener)
  return () => {
    rememberListeners.delete(listener)
  }
}

const sameTarget = (a: StoredServer, b: StoredServer) =>
  a.port === b.port && a.key === b.key && (b.secret === null || b.secret === a.secret) && a.verified === b.verified

const sameDials = (a: StoredServer, b: StoredServer) => a.relay === b.relay && a.hosts.join(" ") === b.hosts.join(" ")

const transportMessages = (machine: string): TransportMessages => ({
  notSent: copy("mobile_transport_not_sent"),
  mayHaveRun: copy("mobile_transport_may_have_run"),
  lostReply: copy("mobile_transport_lost_reply"),
  disconnected: copy("mobile_transport_disconnected"),
  notConnected: copy("mobile_transport_not_connected"),
  refusal: (refusal) => copy(`mobile_transport_refusal_${refusal}`, { machine }),
  protocolMismatch: (server, client) =>
    copy("mobile_transport_protocol_mismatch", { desktop: String(server), app: String(client) }),
})

export interface Device {
  readonly key: KeyPair
  readonly name: string
}

let device: Device | null = null

export function setDevice(next: Device) {
  device = next
}

export const devicePublicKey = () => (device === null ? null : encodeKey(device.key.publicKey))

function open(server: StoredServer) {
  if (device === null) throw new Error("setDevice runs before any server connects")
  const live = (patch: Partial<Server>) => {
    if (transports.get(server.id) === transport) updateServer(server.id, patch)
  }
  const transport = new Transport({
    dials: dialPlan(server),
    hostKey: server.key,
    device: device.key,
    name: device.name,
    secret: server.secret,
    verified: server.verified,
    messages: transportMessages(server.name ?? server.hosts[0]),
    compact: true,
    isMutation: (method) => mutations.has(method),
    onStatus: (status, error, refusal) => live({ status, error, refusal }),
    onSecretUsed: () => live({ secret: null }),
    onApproval: (approval) => live({ approval }),
    onVerified: () => live({ verified: true }),
    onReady: (features, environment, relay, reported) => {
      if (transports.get(server.id) !== transport) return
      updateServer(server.id, (current) => ({
        features,
        generation: current.generation + 1,
        name: current.name ?? environment?.name ?? null,
        environmentId: environment?.id ?? current.environmentId,
      }))
      const { servers } = useConnection.getState()
      const olderPairingOfSameMachine = servers.find(
        (other) => other.id !== server.id && environment !== undefined && other.environmentId === environment.id,
      )
      const self = servers.find((other) => other.id === server.id)
      if (self === undefined) return
      const valid =
        reported === undefined || self.key === null
          ? null
          : parsePairingUrl(pairingUrl({ ...self, key: self.key, hosts: reported }))
      const hosts = valid?.hosts ?? self.hosts
      if (olderPairingOfSameMachine !== undefined || !sameDials(self, { ...self, relay, hosts }))
        setServers(
          servers
            .filter((other) => other !== olderPairingOfSameMachine)
            .map((other) => (other === self ? { ...other, relay, hosts } : other)),
        )
    },
    onEvent: (event) => {
      learnFromPush(owners, server.id, event)
      for (const listener of Array.from(listeners)) listener(event)
    },
  })
  transports.set(server.id, transport)
  transport.setForeground(foreground)
  transport.setWatching(watching)
  transport.start()
}

function close(id: string) {
  transports.get(id)?.stop()
  transports.delete(id)
  owners.forget(id)
  remembered.delete(id)
}

const toStored = ({
  id,
  name,
  environmentId,
  hosts,
  port,
  relay,
  key,
  secret,
  verified,
  source,
}: StoredServer): StoredServer => ({ id, name, environmentId, hosts, port, relay, key, secret, verified, source })

export const storedServers = () => useConnection.getState().servers.map(toStored)

export function setServers(servers: readonly StoredServer[]) {
  const previous = new Map(useConnection.getState().servers.map((server) => [server.id, server]))
  for (const id of previous.keys()) if (!servers.some((server) => server.id === id)) close(id)
  const next = servers.map((server): Server => {
    const existing = previous.get(server.id)
    const stored = toStored(server)
    if (existing !== undefined && sameTarget(existing, server)) {
      if (!sameDials(existing, server)) transports.get(server.id)?.setDials(dialPlan(server))
      return { ...existing, ...stored }
    }
    if (existing !== undefined) close(server.id)
    return {
      ...stored,
      status: foreground ? "connecting" : "offline",
      error: null,
      refusal: null,
      approval: null,
      features: new Set(),
      generation: 0,
      listed: false,
    }
  })
  useConnection.setState(summarize(next))
  for (const server of next) if (!transports.has(server.id)) open(server)
}

export function retryRefusedRelayServers() {
  for (const server of useConnection.getState().servers) {
    if (server.source !== "relay" || server.status !== "unauthorized") continue
    close(server.id)
    updateServer(server.id, { status: foreground ? "connecting" : "offline", error: null, refusal: null, approval: null })
    open(server)
  }
}

export const confirmHost = (id: string, accepted: boolean) => transports.get(id)?.confirmHost(accepted)

export function reconnectNow(id?: string) {
  for (const [serverId, transport] of transports) if (id === undefined || id === serverId) transport.reconnectNow()
}

export const networkChanged = () => transports.forEach((transport) => transport.networkChanged())

export function setForeground(active: boolean) {
  foreground = active
  transports.forEach((transport) => transport.setForeground(active))
}

export function setWatching(threadIds: readonly string[]) {
  watching = threadIds
  transports.forEach((transport) => transport.setWatching(threadIds))
}

export function onEvent(listener: (event: PushEvent) => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const payloadId = (payload: unknown, key: string) => {
  const value = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>)[key] : undefined
  return typeof value === "string" ? value : undefined
}

const ownersSettled = () =>
  useConnection
    .getState()
    .servers.every((server) => server.listed || server.status === "offline" || server.status === "unauthorized")

function findOwner(entity: Entity, id: string): Promise<string | null> {
  const check = () => owners.owner(entity, id) ?? (ownersSettled() ? null : undefined)
  const now = check()
  if (now !== undefined) return Promise.resolve(now)
  return new Promise((resolve) => {
    const done = (owner: string | null) => {
      unsubscribe()
      clearTimeout(timer)
      resolve(owner)
    }
    const timer = setTimeout(() => done(owners.owner(entity, id) ?? null), CONNECT_TIMEOUT_MS)
    const unsubscribe = useConnection.subscribe(() => {
      const owner = check()
      if (owner !== undefined) done(owner)
    })
  })
}

const offline = () => new RpcError("Offline", copy("mobile_connection_no_server"))

async function send(serverId: string, method: RpcMethod, payload: unknown): Promise<RpcEnvelope<unknown>> {
  const transport = transports.get(serverId)
  if (transport === undefined) throw offline()
  const envelope = await transport.call(method, payload)
  if ("error" in envelope) return envelope
  learnFromAnswer(owners, serverId, method, payload, envelope.result)
  if (method === "threads.list") updateServer(serverId, { listed: true })
  return { result: stampEnvironment(method, envelope.result, serverId) }
}

const failureOf = (cause: unknown): RpcEnvelope<never> =>
  cause instanceof RpcError
    ? { error: { tag: cause.tag, message: cause.message } }
    : { error: { tag: "Offline", message: String(cause) } }

async function gather(method: RpcMethod, payload: unknown): Promise<RpcEnvelope<unknown>> {
  const key = JSON.stringify(payload ?? null)
  const answers = await Promise.all(
    useConnection.getState().servers.map(async (server): Promise<RpcEnvelope<unknown[]> | undefined> => {
      const last = remembered.get(server.id)?.[method]
      const fallback = last?.payload === key && Array.isArray(last.result) ? { result: last.result } : undefined
      if (server.status !== "connected") return fallback
      const envelope = await Promise.race([
        send(server.id, method, payload).catch(failureOf),
        new Promise<undefined>((resolve) => setTimeout(resolve, PROBE_TIMEOUT_MS)),
      ])
      if (envelope !== undefined && "error" in envelope) return fallback ?? envelope
      if (envelope === undefined || !Array.isArray(envelope.result)) return fallback
      const answers = { ...remembered.get(server.id), [method]: { payload: key, result: envelope.result } }
      remembered.set(server.id, answers)
      if (relaunchLists.includes(method))
        for (const listener of rememberListeners) listener(server.id, forRelaunch(answers))
      return { result: envelope.result }
    }),
  )
  const lists = answers.filter((answer) => answer !== undefined && "result" in answer)
  const failure = answers.find((answer) => answer !== undefined && "error" in answer)
  if (lists.length === 0 && failure !== undefined) return failure
  return { result: lists.flatMap((answer) => answer.result) }
}

async function dispatch(method: RpcMethod, payload: unknown, named: string | undefined) {
  const route = routes[method]
  const { servers } = useConnection.getState()
  if (servers.length === 0) throw offline()
  if (route.to === "all") return named === undefined ? gather(method, payload) : send(named, method, payload)
  if (route.to === "owner" && servers.length > 1) {
    const id = payloadId(payload, route.key)
    const known = id === undefined ? undefined : owners.owner(route.entity, id)
    const owner = known ?? named ?? (id === undefined ? null : await findOwner(route.entity, id))
    if (owner === null) throw new RpcError("NotFoundError", copy("mobile_connection_server_gone"))
    return send(owner, method, payload)
  }
  const target =
    servers.find((server) => server.id === named) ??
    servers.find((server) => server.status === "connected") ??
    servers[0]!
  return send(target.id, method, payload)
}

function responseDecoder(schema: Schema.Top) {
  const whole = Schema.decodeUnknownEffect(schema as Schema.Decoder<unknown>)
  if (!SchemaAST.isArrays(schema.ast) || !("value" in schema)) return whole
  const item = Schema.decodeUnknownOption(schema.value as Schema.Decoder<unknown>)
  return (input: unknown) => {
    if (!Array.isArray(input)) return whole(input)
    const known = input.flatMap((each) => Option.toArray(item(each)))
    return known.length === 0 && input.length > 0 ? whole(input) : Effect.succeed(known)
  }
}

interface RpcCodec {
  readonly encodeRequest: (input: unknown) => Effect.Effect<unknown, Schema.SchemaError>
  readonly decodeResponse: ReturnType<typeof responseDecoder>
}

const codecs = new Map<RpcMethod, RpcCodec>()

function codecFor(method: RpcMethod): RpcCodec {
  const cached = codecs.get(method)
  if (cached !== undefined) return cached
  const spec = RpcMethods[method]
  const codec: RpcCodec = {
    encodeRequest: Schema.encodeEffect(spec.request) as (input: unknown) => Effect.Effect<unknown, Schema.SchemaError>,
    decodeResponse: responseDecoder(spec.response),
  }
  codecs.set(method, codec)
  return codec
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

function looksLikeRememberedItem(method: "projects.list" | "worktrees.list" | "threads.list", item: unknown): boolean {
  if (!isRecord(item) || typeof item.id !== "string") return false
  if (method === "projects.list") return typeof item.name === "string" && typeof item.rootPath === "string"
  if (method === "worktrees.list") return typeof item.path === "string" && typeof item.branch === "string"
  return typeof item.projectId === "string" && typeof item.status === "string" && typeof item.updatedAt === "string"
}

export function readRememberedList<M extends "projects.list" | "worktrees.list" | "threads.list">(
  method: M,
): RpcResponse<M> | null {
  let found = false
  const items: unknown[] = []
  for (const server of useConnection.getState().servers) {
    const entry = remembered.get(server.id)?.[method]
    if (entry?.payload === "null" && Array.isArray(entry.result)) {
      found = true
      items.push(...entry.result)
    }
  }
  if (!found) return null
  if (items.every((item) => looksLikeRememberedItem(method, item))) return items as unknown as RpcResponse<M>
  const decoded = Effect.runSyncExit(codecFor(method).decodeResponse(items))
  return Exit.isSuccess(decoded) ? (decoded.value as RpcResponse<M>) : null
}

export function request<M extends RpcMethod>(
  method: M,
  payload: RpcRequest<M>,
  options?: { readonly server?: string },
): Effect.Effect<RpcResponse<M>, RpcError> {
  const { encodeRequest, decodeResponse } = codecFor(method)
  return Effect.gen(function* () {
    const encoded = yield* encodeRequest(payload)
    const envelope = yield* Effect.tryPromise({
      try: () => dispatch(method, encoded, options?.server),
      catch: (cause) => (cause instanceof RpcError ? cause : new RpcError("Offline", String(cause))),
    })
    if ("error" in envelope) return yield* Effect.fail(new RpcError(envelope.error.tag, envelope.error.message))
    return yield* decodeResponse(envelope.result).pipe(
      Effect.mapError(() => new RpcError("DesktopVersionMismatch", copy("mobile_desktop_version_mismatch"))),
    )
  }).pipe(
    Effect.catchTag("SchemaError", (error) => Effect.fail(new RpcError(error._tag, error.message))),
  ) as Effect.Effect<RpcResponse<M>, RpcError>
}

export const call = <M extends RpcMethod>(method: M, payload: RpcRequest<M>, options?: { readonly server?: string }) =>
  Effect.runPromise(request(method, payload, options))

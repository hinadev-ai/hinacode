import { createHash, randomUUID } from "node:crypto"
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import { McpError } from "@modelcontextprotocol/sdk/types.js"
import { Clock, Context, Effect, Exit, Fiber, FiberMap, Layer, Option, Schema, Semaphore } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import type { RemoteService, RemoteServiceProblem } from "../../../shared/domain.ts"
import { nowIso } from "../clock.ts"
import { NotFoundError, type PersistenceError, persistence } from "../errors.ts"
import { Events } from "../Events.ts"
import { Secrets } from "../Secrets.ts"
import { makeGuardedFetch, secureUrl } from "./guardedFetch.ts"
import { Authorization, type OpenUrl, refresh, revoke, signIn } from "./oauth.ts"
import { RemoteServiceError } from "./problem.ts"
import { hasSecret } from "./secretInUrl.ts"
import { makeServiceEndpoint } from "./serviceFetch.ts"
import {
  callTool,
  CallLostError,
  isForModel,
  isShallow,
  isTransportFailure,
  listTools,
  ServiceAnswerError,
  ToolDefinition,
  visibilityOf,
} from "./upstream.ts"

const RESERVED_NAMES = ["hinacode", "ide"]
const MAX_NAME_LENGTH = 32
const EXPIRY_MARGIN_MS = 30_000
const LIST_TIMEOUT_MS = 30_000
const MAX_LIST_BYTES = 4 * 1024 * 1024
const MAX_SCHEMA_CHARS = 50_000
const MAX_SIGN_IN_BYTES = 1024 * 1024
const AGENT_LIST_WAIT = "5 seconds"

const Row = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  url: Schema.String,
  auth: Schema.Literals(["oauth", "none"]),
  tools: Schema.fromJsonString(Schema.Array(ToolDefinition)),
  allowed: Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
  asks: Schema.fromJsonString(Schema.Array(Schema.String)),
  account: Schema.NullOr(Schema.String),
})
type Row = typeof Row.Type

const StoredAuthorization = Schema.fromJsonString(Authorization)

const withSortedKeys = (_key: string, value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)))
    : value

const digestOf = (tool: ToolDefinition) =>
  createHash("sha256")
    .update(
      JSON.stringify(
        [tool.title, tool.description, tool.inputSchema, tool.annotations, visibilityOf(tool)],
        withSortedKeys,
      ),
    )
    .digest("hex")

const shownSchema = ({ inputSchema }: ToolDefinition) => {
  const compact = JSON.stringify(inputSchema, withSortedKeys)
  const text = compact.length > MAX_SCHEMA_CHARS ? compact : JSON.stringify(inputSchema, withSortedKeys, 2)
  return { inputSchema: text.slice(0, MAX_SCHEMA_CHARS), inputSchemaCut: text.length > MAX_SCHEMA_CHARS }
}

const shownLabels = (tool: ToolDefinition) => {
  const { title, annotations } = tool
  const labels = JSON.stringify({ title, annotations, visibility: visibilityOf(tool) ?? undefined }, null, 2)
  return labels === "{}" ? "" : labels
}

const claimsReadOnly = ({ annotations }: ToolDefinition) =>
  annotations?.readOnlyHint === true && annotations.destructiveHint !== true

const asksAfter = (
  asks: ReadonlyArray<string>,
  known: ReadonlyArray<ToolDefinition>,
  tools: ReadonlyArray<ToolDefinition>,
) => {
  const digests = new Map(known.filter(isForModel).map((tool) => [tool.name, digestOf(tool)]))
  const isFirstList = known.length === 0 && asks.length === 0
  const mustAsk = (tool: ToolDefinition) =>
    !claimsReadOnly(tool) || (!isFirstList && digests.get(tool.name) !== digestOf(tool))
  const listed = new Set(tools.map(({ name }) => name))
  const gone = known.filter(({ name }) => !listed.has(name))
  return [...new Set([...asks, ...[...gone, ...tools.filter(mustAsk)].map(({ name }) => name)])]
}

const secretName = (id: string) => `service.${id}`

const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, MAX_NAME_LENGTH)
    .replace(/^-+|-+$/g, "")

const nameFromHost = ({ hostname }: URL) => {
  const labels = hostname.split(".").filter((label) => !["mcp", "api", "www"].includes(label))
  return /^[\d.]+$|^\[/.test(hostname) ? "local" : (labels[0] ?? hostname)
}

const uniqueName = (wanted: string, taken: ReadonlySet<string>) => {
  let name = wanted
  for (let suffix = 2; taken.has(name); suffix++) name = `${wanted}-${suffix}`
  return name
}

const problemOf = (error: unknown): RemoteServiceProblem => {
  if (error instanceof RemoteServiceError) return error.problem
  if (error instanceof CallLostError) return "unreachable"
  if (error instanceof StreamableHTTPError) {
    return error.code === 429 || (error.code ?? 0) >= 500 ? "unreachable" : "notMcp"
  }
  if (error instanceof McpError && isTransportFailure(error)) return "unreachable"
  return "notMcp"
}

const failureOf = (error: unknown) =>
  new RemoteServiceError({
    problem: problemOf(error),
    ...(error instanceof StreamableHTTPError && (error.code ?? 0) >= 400 && { status: error.code }),
  })

const isOver = ({ refused, refreshToken, expiresAt }: Authorization) =>
  refused || (refreshToken === null && expiresAt !== null && expiresAt <= Date.now())

const keepMatching = (allowed: Row["allowed"], tools: ReadonlyArray<ToolDefinition>) => {
  const digests = new Map(tools.map((tool) => [tool.name, digestOf(tool)]))
  return Object.fromEntries(Object.entries(allowed).filter(([name, digest]) => digests.get(name) === digest))
}

export interface ServiceToolAccess {
  readonly definition: ToolDefinition
  readonly digest: string
  readonly readOnly: boolean
  readonly nowReadOnly: boolean
  readonly alwaysAllowed: boolean
}

export interface SignedInService {
  readonly id: string
  readonly account: string | null
}

export interface AgentService extends SignedInService {
  readonly name: string
  readonly host: string
  readonly tools: ReadonlyArray<ServiceToolAccess>
}

type ServiceError = RemoteServiceError | PersistenceError | NotFoundError

export class RemoteServices extends Context.Service<
  RemoteServices,
  {
    readonly list: Effect.Effect<ReadonlyArray<RemoteService>, PersistenceError>
    readonly add: (input: { readonly url: string; readonly name: string }) => Effect.Effect<RemoteService, ServiceError>
    readonly signIn: (input: {
      readonly id: string
      readonly openUrl: OpenUrl
      readonly onSignedIn: Effect.Effect<void>
    }) => Effect.Effect<void, ServiceError>
    readonly cancelSignIn: (id: string) => Effect.Effect<void>
    readonly signOut: (id: string) => Effect.Effect<void, ServiceError>
    readonly remove: (id: string) => Effect.Effect<void, ServiceError>
    readonly check: (id: string) => Effect.Effect<void, ServiceError>
    readonly askAgain: (id: string, tool: string) => Effect.Effect<void, PersistenceError>
    readonly acceptReadOnly: (id: string, tool: string, digest: string) => Effect.Effect<void, PersistenceError>
    readonly alwaysAllow: (
      service: SignedInService,
      tool: string,
      digest: string,
    ) => Effect.Effect<void, PersistenceError>
    readonly forAgents: Effect.Effect<
      ReadonlyArray<{ readonly name: string; readonly version: string }>,
      PersistenceError
    >
    readonly forAgent: (name: string) => Effect.Effect<Option.Option<AgentService>, PersistenceError>
    readonly refreshTools: (id: string, maxAgeMs?: number) => Effect.Effect<boolean>
    readonly call: (
      service: SignedInService,
      tool: string,
      args: Record<string, unknown>,
    ) => Effect.Effect<Record<string, unknown>, ServiceError | CallLostError | ServiceAnswerError>
  }
>()("hinacode/RemoteServices") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const secrets = yield* Secrets
  const events = yield* Events
  const scope = yield* Effect.scope
  const signingIn = yield* FiberMap.make<string>()
  const refreshing = yield* FiberMap.make<string, string, RemoteServiceError | PersistenceError>()
  const listing = yield* FiberMap.make<string, void, ServiceError>()
  const adding = yield* Semaphore.make(1)
  const listedAt = new Map<string, number>()
  const listed = new Map<string, number>()
  let lists = 0
  const problems = new Map<string, RemoteServiceProblem>()
  const locks = new Map<string, Semaphore.Semaphore>()

  const changed = events.publish({ type: "services.changed" })

  const findRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Row,
    execute: () =>
      sql`SELECT id, name, url, auth, tools, allowed, asks, account FROM remote_service ORDER BY created_at, name`,
  })
  const rows = findRows(undefined).pipe(
    Effect.map((all) => all.map((service): Row => ({ ...service, tools: service.tools.filter(isShallow) }))),
    Effect.mapError(persistence("remoteServices.list")),
  )
  const row = (id: string) =>
    Effect.flatMap(rows, (all) => {
      const found = all.find((candidate) => candidate.id === id)
      return found === undefined ? Effect.fail(new NotFoundError({ entity: "service", id })) : Effect.succeed(found)
    })

  const locked =
    (id: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) => {
      let lock = locks.get(id)
      if (lock === undefined) locks.set(id, (lock = Semaphore.makeUnsafe(1)))
      return Semaphore.withPermit(lock, effect)
    }

  const authorizationOf = (id: string) =>
    Effect.map(secrets.get(secretName(id)), Option.flatMap(Schema.decodeUnknownOption(StoredAuthorization)))

  const saveAuthorization = (id: string, authorization: Authorization) =>
    secrets.set(secretName(id), JSON.stringify(authorization))

  const report = (id: string, problem: RemoteServiceProblem | null) =>
    Effect.suspend(() => {
      if ((problems.get(id) ?? null) === problem) return Effect.void
      if (problem === null) problems.delete(id)
      else problems.set(id, problem)
      return changed
    })

  const works = (id: string, wasOver: boolean) =>
    Effect.gen(function* () {
      const authorization = Option.getOrNull(yield* authorizationOf(id))
      if (authorization !== null && isOver(authorization)) {
        if (!wasOver) return
        const expiresAt = authorization.refreshToken === null ? null : authorization.expiresAt
        yield* saveAuthorization(id, { ...authorization, refused: false, expiresAt })
      }
      yield* report(id, null)
    }).pipe(locked(id))

  const renew = (id: string, authorization: Authorization, refreshToken: string, guardedFetch: FetchLike) => {
    const whenStillUsed = <A, E, R>(save: Effect.Effect<A, E, R>, otherwise: Effect.Effect<unknown>) =>
      Effect.gen(function* () {
        const stored = Option.getOrNull(yield* authorizationOf(id))
        if (stored?.refreshToken === refreshToken) return yield* save
        yield* Effect.forkIn(otherwise, scope)
        return yield* new RemoteServiceError({ problem: "needsSignIn" })
      }).pipe(locked(id))
    return refresh(authorization, refreshToken, guardedFetch).pipe(
      Effect.tapError(({ problem }) =>
        problem === "needsSignIn"
          ? whenStillUsed(
              saveAuthorization(id, { ...authorization, accessToken: null, refreshToken: null, expiresAt: null }),
              Effect.void,
            )
          : Effect.void,
      ),
      Effect.flatMap((next) =>
        whenStillUsed(Effect.as(saveAuthorization(id, next), next.accessToken ?? ""), revoke(next, guardedFetch)),
      ),
    )
  }

  const accessToken = ({ id, account }: SignedInService, guardedFetch: FetchLike, refused?: string) =>
    Effect.gen(function* () {
      const needsSignIn = new RemoteServiceError({ problem: "needsSignIn" })
      const service = yield* row(id).pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))
      if (service === null || service.account !== account) return yield* needsSignIn
      const authorization = Option.getOrNull(yield* authorizationOf(id))
      if (authorization === null || authorization.accessToken === null) return yield* needsSignIn
      const current = authorization.accessToken
      if (authorization.refreshToken === null) {
        if (current !== refused) return current
        yield* saveAuthorization(id, { ...authorization, refused: true })
        return yield* needsSignIn
      }
      const isFresh = authorization.expiresAt === null || authorization.expiresAt - EXPIRY_MARGIN_MS > Date.now()
      if (current !== refused && isFresh) return current
      const key = `${id} ${authorization.refreshToken}`
      const running = yield* FiberMap.get(refreshing, key)
      if (Option.isSome(running)) return running.value
      return yield* FiberMap.run(refreshing, key, renew(id, authorization, authorization.refreshToken, guardedFetch))
    }).pipe(
      locked(id),
      Effect.flatMap((token) => (typeof token === "string" ? Effect.succeed(token) : Fiber.join(token))),
    )

  const refuseToken = (id: string, token: string, renewed: boolean) =>
    Effect.gen(function* () {
      const authorization = Option.getOrNull(yield* authorizationOf(id))
      if (authorization?.accessToken !== token) return
      const canRenew = !renewed && authorization.refreshToken !== null
      yield* saveAuthorization(id, canRenew ? { ...authorization, expiresAt: 0 } : { ...authorization, refused: true })
    }).pipe(locked(id))

  const endpointOf = ({ id, url: address, auth, account }: Row, maxBytes?: number) => {
    const url = new URL(address)
    const guardedFetch = makeGuardedFetch(url, maxBytes)
    return makeServiceEndpoint(
      url,
      guardedFetch,
      auth === "none"
        ? null
        : {
            current: () => Effect.runPromise(accessToken({ id, account }, guardedFetch)),
            renew: (refused) => Effect.runPromise(accessToken({ id, account }, guardedFetch, refused)),
            refuse: (token, renewed) => Effect.runPromise(refuseToken(id, token, renewed)),
          },
    )
  }

  const problemAfter = (service: Row, error: unknown) =>
    Effect.gen(function* () {
      if (error instanceof ServiceAnswerError) return null
      const status = error instanceof CallLostError ? error.status : undefined
      if (status !== undefined && status < 500 && status !== 401) return null
      const problem = status === 401 ? ("needsSignIn" as const) : problemOf(error)
      if (problem !== "needsSignIn" || service.auth === "none") return problem
      const authorization = Option.getOrNull(yield* authorizationOf(service.id))
      const isUsable = authorization !== null && authorization.accessToken !== null && !isOver(authorization)
      return isUsable ? null : problem
    })

  const recorded = <E extends { readonly message: string }>(id: string, effect: Effect.Effect<unknown, E>) =>
    Effect.catch(effect, (error) => Effect.logWarning("could not record a remote service's state", id, error.message))

  const tracked = <A, E>(service: Row, effect: Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      const wasOver = Option.exists(yield* authorizationOf(service.id), isOver)
      return yield* effect.pipe(
        Effect.tap(() => recorded(service.id, works(service.id, wasOver))),
        Effect.tapError((error) =>
          Effect.gen(function* () {
            const problem = yield* problemAfter(service, error)
            if (problem === null) return yield* works(service.id, wasOver && !(error instanceof CallLostError))
            if (problem === "needsSignIn" && service.auth === "none") {
              yield* sql`UPDATE remote_service SET auth = 'oauth' WHERE id = ${service.id}`.pipe(Effect.ignore)
            }
            yield* report(service.id, problem)
          }).pipe((recording) => recorded(service.id, recording)),
        ),
      )
    })

  const readTools = (service: Row) =>
    Effect.tryPromise({
      try: (signal) =>
        listTools(endpointOf(service, MAX_LIST_BYTES), AbortSignal.any([signal, AbortSignal.timeout(LIST_TIMEOUT_MS)])),
      catch: failureOf,
    })

  const updateTools = (service: Row) =>
    Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis
      const list = ++lists
      const tools = yield* tracked(service, readTools(service))
      const didChange = yield* Effect.gen(function* () {
        const { tools: known, asks: asking, allowed: allowing, account } = yield* row(service.id)
        if (account !== service.account) return yield* new RemoteServiceError({ problem: "needsSignIn" })
        if ((listed.get(service.id) ?? 0) > list) return false
        const next = JSON.stringify(tools)
        const isCurrent = Effect.sync(() => {
          listed.set(service.id, list)
          listedAt.set(service.id, startedAt)
        })
        if (next === JSON.stringify(known)) return yield* Effect.as(isCurrent, false)
        const asks = JSON.stringify(asksAfter(asking, known, tools))
        const allowed = JSON.stringify(keepMatching(allowing, tools))
        yield* sql`UPDATE remote_service SET tools = ${next}, asks = ${asks}, allowed = ${allowed} WHERE id = ${service.id}`.pipe(
          Effect.mapError(persistence("remoteServices.tools")),
        )
        return yield* Effect.as(isCurrent, true)
      }).pipe(locked(service.id))
      if (didChange) yield* changed
    })

  const access = (service: Row): AgentService => ({
    id: service.id,
    account: service.account,
    name: service.name,
    host: new URL(service.url).host,
    tools: service.tools.filter(isForModel).map((definition) => {
      const digest = digestOf(definition)
      return {
        definition,
        digest,
        readOnly: claimsReadOnly(definition) && !service.asks.includes(definition.name),
        nowReadOnly: claimsReadOnly(definition) && service.asks.includes(definition.name),
        alwaysAllowed: Object.hasOwn(service.allowed, definition.name) && service.allowed[definition.name] === digest,
      }
    }),
  })

  const statusOf = (service: Row) =>
    Effect.gen(function* () {
      if (yield* FiberMap.has(signingIn, service.id)) return "signingIn" as const
      if (service.auth === "none") return "ready" as const
      const authorization = Option.getOrNull(yield* authorizationOf(service.id))
      if (authorization === null) return "signedOut" as const
      return authorization.accessToken === null || isOver(authorization) ? ("expired" as const) : ("ready" as const)
    })

  const view = (service: Row) =>
    Effect.map(statusOf(service), (status): RemoteService => ({
      id: service.id,
      name: service.name,
      url: service.url,
      auth: service.auth,
      status,
      problem: status === "signingIn" ? null : (problems.get(service.id) ?? null),
      tools: access(service).tools.map(({ definition, digest, readOnly, nowReadOnly, alwaysAllowed }) => ({
        name: definition.name,
        description: definition.description ?? "",
        ...shownSchema(definition),
        labels: shownLabels(definition),
        digest,
        readOnly,
        nowReadOnly,
        alwaysAllowed,
      })),
    }))

  const add = ({ url: address, name }: { readonly url: string; readonly name: string }) =>
    Effect.gen(function* () {
      const url = yield* Effect.try({
        try: () => secureUrl(address.trim()),
        catch: () => new RemoteServiceError({ problem: /^http:/i.test(address.trim()) ? "insecureUrl" : "invalidUrl" }),
      })
      if (hasSecret(url)) return yield* new RemoteServiceError({ problem: "secretInUrl" })
      url.hash = ""
      const draft: Row = {
        id: randomUUID(),
        name: "",
        url: url.href,
        auth: "none",
        tools: [],
        allowed: {},
        asks: [],
        account: null,
      }
      const startedAt = yield* Clock.currentTimeMillis
      const tools = yield* readTools(draft).pipe(
        Effect.catchIf(
          ({ problem }) => problem === "needsSignIn",
          () => Effect.succeed(null),
        ),
      )
      const taken = new Set([...RESERVED_NAMES, ...(yield* rows).map((service) => service.name)])
      const service: Row = {
        ...draft,
        name: uniqueName(slug(name) || slug(nameFromHost(url)) || "service", taken),
        auth: tools === null ? "oauth" : "none",
        tools: tools ?? [],
        asks: asksAfter([], [], tools ?? []),
      }
      yield* sql`INSERT INTO remote_service ${sql.insert({
        id: service.id,
        name: service.name,
        url: service.url,
        auth: service.auth,
        tools: JSON.stringify(service.tools),
        asks: JSON.stringify(service.asks),
        createdAt: yield* nowIso,
      })}`.pipe(Effect.mapError(persistence("remoteServices.add")))
      if (tools !== null) listedAt.set(service.id, startedAt)
      yield* changed
      return yield* view(service)
    }).pipe(Semaphore.withPermit(adding))

  const challengeOf = (url: URL, guardedFetch: FetchLike) =>
    Effect.tryPromise({
      try: async (signal) => {
        const response = await guardedFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "ping" }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(LIST_TIMEOUT_MS)]),
        })
        await response.body?.cancel()
        return response
      },
      catch: (error) => new RemoteServiceError({ problem: problemOf(error) }),
    })

  const startSignIn = (
    id: string,
    openUrl: OpenUrl,
    onSignedIn: Effect.Effect<void>,
  ): Effect.Effect<void, ServiceError> =>
    Effect.gen(function* () {
      const service = yield* row(id)
      const url = new URL(service.url)
      const guardedFetch = makeGuardedFetch(url, MAX_SIGN_IN_BYTES)
      const challenge = yield* challengeOf(url, guardedFetch)
      const { authorization, account } = yield* signIn({ service: url, challenge, guardedFetch, openUrl })
      yield* Effect.gen(function* () {
        yield* row(id)
        yield* sql`UPDATE remote_service SET allowed = '{}', account = ${account} WHERE id = ${id}`
        yield* saveAuthorization(id, authorization)
      }).pipe(
        sql.withTransaction,
        Effect.catchTag("SqlError", (error) => Effect.fail(persistence("remoteServices.signIn")(error))),
        Effect.andThen(Effect.sync(() => listedAt.delete(id))),
        locked(id),
        Effect.andThen(FiberMap.remove(listing, id)),
        Effect.uninterruptible,
      )
      yield* report(id, null)
      yield* onSignedIn
      yield* updateTools({ ...service, account })
    })

  const beginSignIn = ({
    id,
    openUrl,
    onSignedIn,
  }: {
    readonly id: string
    readonly openUrl: OpenUrl
    readonly onSignedIn: Effect.Effect<void>
  }) =>
    Effect.gen(function* () {
      yield* row(id)
      problems.delete(id)
      const fiber = yield* FiberMap.run(
        signingIn,
        id,
        startSignIn(id, openUrl, onSignedIn).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              yield* Effect.logWarning("signing in to a remote service failed", id, error.message)
              yield* report(id, error._tag === "RemoteServiceError" ? error.problem : "signInFailed")
            }),
          ),
        ),
      )
      fiber.addObserver(() => Effect.runFork(changed))
      yield* changed
    })

  const cancelSignIn = (id: string) => Effect.andThen(FiberMap.remove(signingIn, id), changed)

  const forget = (id: string, alongside: Effect.Effect<unknown, PersistenceError>) =>
    Effect.gen(function* () {
      const service = yield* row(id)
      yield* FiberMap.remove(signingIn, id)
      const authorization = yield* Effect.gen(function* () {
        const stored = yield* authorizationOf(id)
        yield* secrets.clear(secretName(id))
        yield* alongside
        return stored
      }).pipe(locked(id), Effect.uninterruptible)
      yield* FiberMap.remove(listing, id)
      problems.delete(id)
      yield* changed
      if (Option.isSome(authorization)) {
        yield* Effect.forkIn(revoke(authorization.value, makeGuardedFetch(new URL(service.url))), scope)
      }
    })

  const isOffered = ({ id, auth }: Row) =>
    auth === "none" ? Effect.succeed(true) : Effect.map(authorizationOf(id), Option.isSome)

  const changeTrust = (
    id: string,
    change: (service: Row) => Effect.Effect<Partial<Pick<Row, "allowed" | "asks">>, PersistenceError>,
  ) =>
    Effect.gen(function* () {
      const service = yield* Effect.option(row(id))
      if (Option.isNone(service)) return
      const { allowed, asks } = { ...service.value, ...(yield* change(service.value)) }
      yield* sql`UPDATE remote_service SET allowed = ${JSON.stringify(allowed)}, asks = ${JSON.stringify(asks)} WHERE id = ${id}`.pipe(
        Effect.mapError(persistence("remoteServices.trust")),
      )
      yield* changed
    }).pipe(locked(id))

  const offered = Effect.flatMap(rows, (all) => Effect.filter(all, isOffered))

  return RemoteServices.of({
    list: Effect.flatMap(rows, (all) => Effect.forEach(all, view)),
    add,
    signIn: beginSignIn,
    cancelSignIn,
    signOut: (id) =>
      forget(
        id,
        sql`UPDATE remote_service SET allowed = '{}', account = NULL WHERE id = ${id}`.pipe(
          Effect.mapError(persistence("remoteServices.signOut")),
        ),
      ),
    remove: (id) =>
      forget(
        id,
        sql`DELETE FROM remote_service WHERE id = ${id}`.pipe(Effect.mapError(persistence("remoteServices.remove"))),
      ),
    check: (id) => Effect.flatMap(row(id), updateTools).pipe(Effect.catchTag("RemoteServiceError", () => Effect.void)),
    askAgain: (id, tool) =>
      changeTrust(id, ({ allowed, asks }) =>
        Effect.succeed({
          allowed: Object.fromEntries(Object.entries(allowed).filter(([name]) => name !== tool)),
          asks: [...new Set([...asks, tool])],
        }),
      ),
    acceptReadOnly: (id, tool, digest) =>
      changeTrust(id, ({ tools, asks }) => {
        const shown = tools.find((definition) => definition.name === tool)
        const accepts = shown !== undefined && claimsReadOnly(shown) && digestOf(shown) === digest
        return Effect.succeed(accepts ? { asks: asks.filter((name) => name !== tool) } : {})
      }),
    alwaysAllow: ({ id, account }, tool, digest) =>
      changeTrust(id, (service) =>
        Effect.map(isOffered(service), (offers) =>
          offers && service.account === account
            ? {
                allowed: keepMatching(
                  Object.fromEntries([...Object.entries(service.allowed), [tool, digest]]),
                  service.tools,
                ),
              }
            : {},
        ),
      ),
    forAgents: Effect.map(offered, (services) =>
      services.map(access).map(({ id, name, tools }) => ({
        name,
        version: createHash("sha256")
          .update(JSON.stringify([id, ...tools.map(({ definition, digest }) => [definition.name, digest])]))
          .digest("hex"),
      })),
    ),
    forAgent: (name) =>
      Effect.map(offered, (services) =>
        Option.map(Option.fromUndefinedOr(services.find((service) => service.name === name)), access),
      ),
    refreshTools: (id, maxAgeMs = 0) =>
      Effect.gen(function* () {
        const age = (yield* Clock.currentTimeMillis) - (listedAt.get(id) ?? -Infinity)
        if (age < maxAgeMs) return true
        const running =
          Option.getOrUndefined(yield* FiberMap.get(listing, id)) ??
          (yield* FiberMap.run(listing, id, Effect.flatMap(row(id), updateTools)))
        const exit = yield* Fiber.await(running).pipe(Effect.timeoutOption(AGENT_LIST_WAIT))
        if (Option.isNone(exit) || Exit.hasInterrupts(exit.value)) return false
        return yield* Effect.as(exit.value, true)
      }).pipe(
        Effect.catch((error) =>
          Effect.as(Effect.logWarning("could not read a remote service's tools", id, error.message), false),
        ),
      ),
    call: ({ id, account }, tool, args) =>
      Effect.flatMap(row(id), (current) => {
        const service = { ...current, account }
        return tracked(
          service,
          Effect.tryPromise({
            try: (signal) => callTool(endpointOf(service), { name: tool, arguments: args }, signal),
            catch: (error) =>
              error instanceof CallLostError || error instanceof ServiceAnswerError ? error : failureOf(error),
          }),
        )
      }),
  })
})

export const layer = Layer.effect(RemoteServices, make)

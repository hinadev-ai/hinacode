import { randomUUID } from "node:crypto"
import { Context, Effect, FiberMap, Layer, Option, Redacted, Schedule, Schema, Semaphore } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import {
  BotConnector,
  BotConnectorConfig,
  BotConnectorKind,
  type BotConnectRequest,
  BotPendingRequest,
  BotSender,
  isProjectArchived,
  type Message,
  Timestamp,
} from "../../shared/domain.ts"
import { fenceFor } from "../../shared/fence.ts"
import { AgentRunner, type SendError } from "./AgentRunner.ts"
import { github, type GitHubOptions } from "./botConnectors/github.ts"
import { linear, type LinearOptions } from "./botConnectors/linear.ts"
import { slack } from "./botConnectors/slack.ts"
import { telegram, type TelegramOptions } from "./botConnectors/telegram.ts"
import {
  type Credentials,
  type Inbound,
  splitReply,
  type Transport,
  type TransportKind,
} from "./botConnectors/transport.ts"
import { nowIso } from "./clock.ts"
import { Events, PushBroadcast } from "./Events.ts"
import { type CommandError } from "./Git.ts"
import { GitHub } from "./GitHub.ts"
import { Linear } from "./Linear.ts"
import { Messages, userMessageId } from "./Messages.ts"
import { coordinatorOptions } from "./botChat.ts"
import { type NotFoundError, type PersistenceError, persistence } from "./errors.ts"
import { Projects } from "./Projects.ts"
import { Secrets } from "./Secrets.ts"
import { Settings } from "./Settings.ts"
import { Threads } from "./Threads.ts"

export class BotConnectorError extends Schema.TaggedError<BotConnectorError>()("BotConnectorError", {
  message: Schema.String,
}) {}

export interface ConnectBot {
  readonly projectId: string
  readonly config: BotConnectRequest
  readonly secrets?: { readonly token?: string | undefined; readonly appToken?: string | undefined } | undefined
}

export interface SenderChange {
  readonly projectId: string
  readonly connectorId: string
  readonly senderId: string
}

export interface AllowRequest extends SenderChange {
  readonly requestId: string
}

type ConnectorError = PersistenceError | BotConnectorError

export class BotConnectors extends Context.Service<
  BotConnectors,
  {
    readonly list: (projectId: string) => Effect.Effect<ReadonlyArray<BotConnector>, PersistenceError>
    readonly connect: (input: ConnectBot) => Effect.Effect<BotConnector, ConnectorError | NotFoundError>
    readonly disconnect: (input: {
      readonly projectId: string
      readonly connectorId: string
    }) => Effect.Effect<void, ConnectorError>
    readonly allow: (
      input: AllowRequest,
    ) => Effect.Effect<BotConnector, ConnectorError | NotFoundError | CommandError | SendError>
    readonly forget: (input: SenderChange) => Effect.Effect<BotConnector, ConnectorError>
  }
>()("hinacode/BotConnectors") {}

export interface BotConnectorsOptions {
  readonly telegram?: TelegramOptions | undefined
  readonly slackApi?: string | undefined
  readonly github?: GitHubOptions | undefined
  readonly linear?: LinearOptions | undefined
}

const StoredPending = Schema.Struct({
  ...BotPendingRequest.fields,
  replyTo: Schema.String,
  about: Schema.optional(Schema.String),
})
type StoredPending = typeof StoredPending.Type

const ConnectorRow = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  kind: BotConnectorKind,
  config: Schema.fromJsonString(BotConnectorConfig),
  allowed: Schema.fromJsonString(Schema.Array(BotSender)),
  pending: Schema.fromJsonString(Schema.Array(StoredPending)),
  cursor: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  createdAt: Timestamp,
})
type ConnectorRow = typeof ConnectorRow.Type

const ConversationRow = Schema.Struct({
  connectorId: Schema.String,
  key: Schema.String,
  threadId: Schema.String,
})

const RequestRow = Schema.Struct({
  messageId: Schema.String,
  connectorId: Schema.String,
  replyTo: Schema.String,
})

const PENDING_LIMIT = 20
const TITLE_LIMIT = 60
const SILENT = "[silent]"
const REPLY_RETRIES = 4
const EVENT_MEMORY_DAYS = 30

const NAME_LIMIT = 64

const ABOUT_LIMIT = 400

const oneLine = (text: string, limit: number) =>
  text
    .replace(/[\p{Cc}[\]]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit)

const headerName = (name: string) => oneLine(name, NAME_LIMIT) || "Someone"

export const requestPrompt = (name: string, service: string, text: string, about?: string) => {
  const fence = fenceFor(text)
  const context = about === undefined ? "" : `${oneLine(about, ABOUT_LIMIT)}\n`
  return `[HinaCode: ${headerName(name)} asked through ${service}]\n${context}${fence}text\n${text}\n${fence}`
}

const approvalNotice = (name: string, bot: string) =>
  `Hi ${name}. ${bot} only takes requests from people its owner allows. Your request is waiting for their approval.`

const failureNotice = (bot: string) =>
  `Sorry, ${bot} could not start on this request. Its owner can see why in HinaCode. Please try again later.`

const titleFrom = (text: string) => {
  const line = text.trim().split("\n")[0]?.trim() ?? ""
  return line.length > TITLE_LIMIT ? `${line.slice(0, TITLE_LIMIT - 1).trimEnd()}…` : line
}

const finishedTurn = (messages: ReadonlyArray<Message>) => {
  const request = messages.findLast((candidate) => candidate.role === "user")
  const reply = messages.findLast((candidate) => candidate.role === "assistant")
  if (request === undefined || reply?.completedAt == null || reply.completedAt < request.createdAt) return undefined
  const part = reply.parts.findLast((candidate) => candidate.type === "text" && candidate.text.trim() !== "")
  return { requestId: request.id, replyId: reply.id, text: part?.type === "text" ? part.text.trim() : "" }
}

const backoffSeconds = (failures: number) => Math.min(60, 2 ** (failures - 1))

const secretPrefix = (connectorId: string) => `bot.${connectorId}.`

const make = (options: BotConnectorsOptions) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const events = yield* Events
    const broadcast = yield* PushBroadcast
    const secrets = yield* Secrets
    const projects = yield* Projects
    const threads = yield* Threads
    const messages = yield* Messages
    const runner = yield* AgentRunner
    const settingsContext = yield* Effect.context<Settings>()
    const runFork = Effect.runForkWith(yield* Effect.context<never>())
    const gitHub = options.github?.api ?? (yield* GitHub)
    const linearClient =
      options.linear?.client ??
      Effect.map(
        (yield* Linear).client,
        Option.map((connected) => connected.client),
      )

    const transports: Record<TransportKind, Transport> = {
      telegram: telegram(options.telegram),
      slack: slack({ api: options.slackApi }),
      github: github(gitHub, options.github),
      linear: linear(linearClient, options.linear),
    }
    const transportOf = (config: BotConnectorConfig): Transport => transports[config.kind]

    const fibers = yield* FiberMap.make<string>()
    const listening = new Set<string>()
    const statuses = new Map<string, string>()
    const listeningAs = new Map<string, string>()
    const lock = yield* Semaphore.make(1)
    const delivering = yield* Semaphore.make(1)
    const posting = yield* Semaphore.make(1)

    const findRow = SqlSchema.findOneOption({
      Request: Schema.String,
      Result: ConnectorRow,
      execute: (id) => sql`SELECT * FROM bot_connector WHERE id = ${id}`,
    })
    const findRows = SqlSchema.findAll({
      Request: Schema.String,
      Result: ConnectorRow,
      execute: (projectId) => sql`SELECT * FROM bot_connector WHERE project_id = ${projectId} ORDER BY created_at`,
    })
    const findConversation = SqlSchema.findOneOption({
      Request: Schema.Struct({ connectorId: Schema.String, key: Schema.String }),
      Result: ConversationRow,
      execute: ({ connectorId, key }) =>
        sql`SELECT * FROM bot_conversation WHERE connector_id = ${connectorId} AND key = ${key}`,
    })
    const unansweredRequest = SqlSchema.findOneOption({
      Request: Schema.String,
      Result: RequestRow,
      execute: (messageId) =>
        sql`SELECT message_id, connector_id, reply_to FROM bot_request
          WHERE message_id = ${messageId} AND answered_by IS NULL`,
    })
    const hasUnansweredRequest = (threadId: string) =>
      sql`SELECT 1 FROM bot_request WHERE thread_id = ${threadId} AND answered_by IS NULL LIMIT 1`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(persistence("botConnectors.reply")),
      )

    const changed = (projectId: string) => events.publish({ type: "bot.connectors.changed", projectId })

    const toConnector = (row: ConnectorRow): BotConnector => ({
      id: row.id,
      projectId: row.projectId,
      config: row.config,
      allowed: row.allowed,
      pending: row.pending.map(({ replyTo: _replyTo, about: _about, ...request }) => request),
      listening: listening.has(row.id),
      error: row.error,
    })

    const load = (connectorId: string) =>
      findRow(connectorId).pipe(Effect.mapError(persistence("botConnectors.load")), Effect.map(Option.getOrUndefined))

    const loadIn = (projectId: string, connectorId: string) =>
      load(connectorId).pipe(
        Effect.flatMap((row) =>
          row === undefined || row.projectId !== projectId
            ? Effect.fail(new BotConnectorError({ message: "This bot has no such connection." }))
            : Effect.succeed(row),
        ),
      )

    const writeSenders = (id: string, allowed: ConnectorRow["allowed"], pending: ReadonlyArray<StoredPending>) =>
      Effect.gen(function* () {
        const updatedAt = yield* nowIso
        yield* sql`UPDATE bot_connector SET ${sql.update({
          allowed: JSON.stringify(allowed),
          pending: JSON.stringify(pending),
          updatedAt,
        })} WHERE id = ${id}`.pipe(Effect.mapError(persistence("botConnectors.senders")))
      })

    const recordError = (row: Pick<ConnectorRow, "id" | "projectId">, error: string | null) =>
      Effect.gen(function* () {
        const updatedAt = yield* nowIso
        yield* sql`UPDATE bot_connector SET ${sql.update({ error, updatedAt })} WHERE id = ${row.id}`
        yield* changed(row.projectId)
      }).pipe(Effect.catchCause((cause) => Effect.logWarning("could not record a bot connection error", cause)))

    const credentialsOf = (connectorId: string) =>
      Effect.gen(function* () {
        const token = yield* secrets.get(`${secretPrefix(connectorId)}token`)
        const appToken = yield* secrets.get(`${secretPrefix(connectorId)}appToken`)
        return {
          token: Option.getOrUndefined(Option.map(token, Redacted.make)),
          appToken: Option.getOrUndefined(Option.map(appToken, Redacted.make)),
        } satisfies Credentials
      })

    const stillThere = (threadId: string) =>
      threads.get(threadId).pipe(
        Effect.map((thread) => thread.status !== "archived"),
        Effect.catchTag("NotFoundError", () => Effect.succeed(false)),
      )

    const recordRequest = (row: ConnectorRow, threadId: string, inbound: Inbound) =>
      Effect.gen(function* () {
        const agentsShareAccount = row.config.kind === "github" || row.config.kind === "linear"
        const messageId = agentsShareAccount ? randomUUID() : yield* userMessageId
        yield* sql`INSERT INTO bot_request ${sql.insert({
          messageId,
          connectorId: row.id,
          threadId,
          replyTo: inbound.replyTo,
          createdAt: yield* nowIso,
        })}`.pipe(Effect.mapError(persistence("botConnectors.request")))
        return messageId
      })

    const forgetRequest = (messageId: string) =>
      sql`DELETE FROM bot_request WHERE message_id = ${messageId}`.pipe(
        Effect.mapError(persistence("botConnectors.request")),
      )

    const deliver = (row: ConnectorRow, transport: Transport, inbound: Inbound) =>
      Effect.gen(function* () {
        yield* projects.resetPeerCount(row.projectId)
        const prompt = requestPrompt(inbound.sender.name, transport.service, inbound.text, inbound.about)
        const existing = Option.getOrUndefined(
          yield* findConversation({ connectorId: row.id, key: inbound.conversation }).pipe(
            Effect.mapError(persistence("botConnectors.conversation")),
          ),
        )
        if (existing !== undefined) {
          yield* threads.forgetFailures(existing.threadId)
          const messageId = yield* recordRequest(row, existing.threadId, inbound)
          const steered = yield* runner
            .steerWhen({
              threadId: existing.threadId,
              text: prompt,
              attachments: [],
              messageId,
              when: stillThere(existing.threadId),
              fromUser: true,
            })
            .pipe(Effect.tapError(() => forgetRequest(messageId)))
          if (steered) return existing.threadId
          yield* forgetRequest(messageId)
        }
        const options = yield* coordinatorOptions(row.projectId).pipe(
          Effect.provide(settingsContext),
          Effect.provideService(AgentRunner, runner),
          Effect.provideService(Threads, threads),
        )
        const thread = yield* threads.create({
          projectId: row.projectId,
          title: titleFrom(inbound.text),
          ...options,
        })
        yield* sql`INSERT OR REPLACE INTO bot_conversation ${sql.insert({
          connectorId: row.id,
          key: inbound.conversation,
          threadId: thread.id,
        })}`.pipe(Effect.mapError(persistence("botConnectors.conversation")))
        const messageId = yield* recordRequest(row, thread.id, inbound)
        yield* events.publish({ type: "thread.updated", thread })
        yield* runner.send(thread.id, prompt, [], { messageId })
        return thread.id
      }).pipe(delivering.withPermit)

    const firstSighting = (connectorId: string, eventId: string) =>
      Effect.gen(function* () {
        const now = yield* nowIso
        const forgetBefore = new Date(Date.parse(now) - EVENT_MEMORY_DAYS * 86_400_000).toISOString()
        yield* sql`DELETE FROM bot_event WHERE connector_id = ${connectorId} AND seen_at < ${forgetBefore}`
        const claimed = yield* sql`INSERT INTO bot_event ${sql.insert({ connectorId, eventId, seenAt: now })}
          ON CONFLICT DO NOTHING RETURNING event_id`
        return claimed.length > 0
      }).pipe(Effect.mapError(persistence("botConnectors.event")))

    const receive = (connectorId: string, transport: Transport, credentials: Credentials) => (inbound: Inbound) =>
      Effect.gen(function* () {
        if (!(yield* firstSighting(connectorId, inbound.id))) return
        const outcome = yield* lock.withPermit(
          Effect.gen(function* () {
            const row = yield* load(connectorId)
            if (row === undefined) return undefined
            if (row.allowed.some((sender) => sender.id === inbound.sender.id))
              return { row, allowed: true, notify: false }
            const known = row.pending.some((request) => request.id === inbound.sender.id)
            const request: StoredPending = {
              ...inbound.sender,
              requestId: randomUUID(),
              text: inbound.text,
              conversation: inbound.conversation,
              at: yield* nowIso,
              replyTo: inbound.replyTo,
              ...(inbound.about === undefined ? {} : { about: inbound.about }),
            }
            const pending = [request, ...row.pending.filter((other) => other.id !== inbound.sender.id)].slice(
              0,
              PENDING_LIMIT,
            )
            yield* writeSenders(row.id, row.allowed, pending)
            yield* changed(row.projectId)
            return { row, allowed: false, notify: !known }
          }),
        )
        if (outcome === undefined) return
        const bot = yield* projects.get(outcome.row.projectId)
        if (isProjectArchived(bot)) return
        if (outcome.allowed) {
          yield* deliver(outcome.row, transport, inbound).pipe(
            Effect.catch((error) =>
              recordError(outcome.row, `A request could not start. ${error.message}`).pipe(
                Effect.andThen(transport.reply(credentials, inbound.replyTo, failureNotice(bot.name), bot.name)),
              ),
            ),
          )
          return
        }
        if (!outcome.notify) return
        yield* transport.reply(credentials, inbound.replyTo, approvalNotice(inbound.sender.name, bot.name), bot.name)
      }).pipe(Effect.catchCause((cause) => Effect.logWarning("a bot request was not handled", cause)))

    const healthy = (row: Pick<ConnectorRow, "id" | "projectId">, reset: () => void) =>
      Effect.suspend(() => {
        reset()
        if (listening.has(row.id)) return Effect.void
        listening.add(row.id)
        return recordError(row, null)
      })

    const listenOnce = (connectorId: string, reset: () => void) =>
      Effect.gen(function* () {
        const row = yield* load(connectorId)
        if (row === undefined) return false
        const transport = transportOf(row.config)
        const credentials = yield* credentialsOf(connectorId)
        const bot = yield* projects.get(row.projectId)
        listeningAs.set(connectorId, bot.name)
        yield* transport.listen(row.config, credentials, {
          bot: bot.name,
          cursor: load(connectorId).pipe(
            Effect.map((current) => current?.cursor ?? null),
            Effect.orElseSucceed(() => null),
          ),
          saveCursor: (cursor) =>
            sql`UPDATE bot_connector SET cursor = ${cursor} WHERE id = ${connectorId}`.pipe(
              Effect.catchCause((cause) => Effect.logWarning("could not save a bot connection cursor", cause)),
            ),
          healthy: healthy(row, reset),
          emit: receive(connectorId, transport, credentials),
        })
        return true
      })

    const maintain = (connectorId: string) =>
      Effect.gen(function* () {
        let failures = 0
        while (true) {
          const outcome = yield* listenOnce(connectorId, () => (failures = 0)).pipe(
            Effect.map((keepGoing) => (keepGoing ? { error: null } : undefined)),
            Effect.catch((error) => Effect.succeed({ error: error.message })),
            Effect.catchCause((cause) =>
              Effect.logWarning("a bot connection stopped", cause).pipe(
                Effect.as({ error: "The connection stopped unexpectedly." }),
              ),
            ),
          )
          listening.delete(connectorId)
          if (outcome === undefined) return
          if (outcome.error === null) continue
          failures += 1
          const row = yield* load(connectorId).pipe(Effect.orElseSucceed(() => undefined))
          if (row === undefined) return
          yield* recordError(row, outcome.error)
          yield* Effect.sleep(`${backoffSeconds(failures)} seconds`)
        }
      })

    const start = (connectorId: string) => FiberMap.run(fibers, connectorId, maintain(connectorId))

    const stop = (connectorId: string) =>
      FiberMap.remove(fibers, connectorId).pipe(
        Effect.andThen(
          Effect.sync(() => {
            listening.delete(connectorId)
            listeningAs.delete(connectorId)
          }),
        ),
        Effect.andThen(secrets.clearUnder(secretPrefix(connectorId))),
      )

    const markAnswered = (messageId: string, replyId: string) =>
      sql`UPDATE bot_request SET answered_by = ${replyId} WHERE message_id = ${messageId}`.pipe(
        Effect.mapError(persistence("botConnectors.answered")),
      )

    const postReply = (threadId: string) =>
      Effect.gen(function* () {
        if (!(yield* hasUnansweredRequest(threadId))) return
        yield* posting.withPermit(
          Effect.gen(function* () {
            if (!(yield* hasUnansweredRequest(threadId))) return
            yield* runner.turnEnded(threadId)
            const turn = finishedTurn(yield* messages.list(threadId))
            if (turn === undefined) return
            const request = Option.getOrUndefined(
              yield* unansweredRequest(turn.requestId).pipe(Effect.mapError(persistence("botConnectors.reply"))),
            )
            if (request === undefined) return
            const row = yield* load(request.connectorId)
            if (row === undefined) return
            if (turn.text !== "" && turn.text !== SILENT) {
              const transport = transportOf(row.config)
              const credentials = yield* credentialsOf(row.id)
              const bot = yield* projects.get(row.projectId)
              const posted = yield* Effect.forEach(splitReply(turn.text, transport.replyLimit), (chunk) =>
                transport.reply(credentials, request.replyTo, chunk, bot.name),
              ).pipe(
                Effect.retry({ schedule: Schedule.exponential("2 seconds"), times: REPLY_RETRIES }),
                Effect.as(true),
                Effect.catchTag("BotTransportError", (error) =>
                  recordError(row, `Could not post a reply. ${error.message}`).pipe(Effect.as(false)),
                ),
              )
              if (!posted) return
              if (row.error !== null) yield* recordError(row, null)
            }
            yield* markAnswered(request.messageId, turn.replyId)
          }),
        )
      }).pipe(Effect.catchCause((cause) => Effect.logWarning("a bot reply was not posted", cause)))

    const reconcile = Effect.gen(function* () {
      const stored = yield* sql<{ id: string; name: string }>`SELECT bot_connector.id, project.name
        FROM bot_connector JOIN project ON project.id = bot_connector.project_id`
      const names = new Map(stored.map(({ id, name }) => [id, name]))
      const gone = [...listening, ...[...fibers].map(([id]) => id)].filter((id) => !names.has(id))
      yield* Effect.forEach(new Set(gone), stop)
      const renamed = [...listeningAs].filter(([id, name]) => names.has(id) && names.get(id) !== name)
      yield* Effect.forEach(renamed, ([id]) => start(id))
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("could not update bot connections", cause)))

    yield* broadcast.subscribe((event) => {
      if (event.type === "thread.updated") {
        const previous = statuses.get(event.thread.id)
        statuses.set(event.thread.id, event.thread.status)
        if (previous === "running" && event.thread.status === "idle") runFork(postReply(event.thread.id))
      }
      if (event.type === "thread.removed") statuses.delete(event.id)
      if (event.type === "projects.changed") runFork(reconcile)
    })

    const stored = yield* sql<{ id: string }>`SELECT id FROM bot_connector`.pipe(
      Effect.mapError(persistence("botConnectors.start")),
    )
    yield* Effect.forEach(stored, ({ id }) => start(id))

    const list = (projectId: string) =>
      findRows(projectId).pipe(
        Effect.mapError(persistence("botConnectors.list")),
        Effect.map((rows) => rows.map(toConnector)),
      )

    const connect = ({ projectId, config, secrets: given }: ConnectBot) =>
      Effect.gen(function* () {
        const project = yield* projects.get(projectId)
        if (project.kind !== "bot") {
          return yield* new BotConnectorError({ message: "Only a bot can connect to chat services." })
        }
        const token = given?.token?.trim()
        const appToken = given?.appToken?.trim()
        const verified = yield* transports[config.kind]
          .verify(
            {
              token: token === undefined ? undefined : Redacted.make(token),
              appToken: appToken === undefined ? undefined : Redacted.make(appToken),
            },
            config,
          )
          .pipe(Effect.mapError((error) => new BotConnectorError({ message: error.message })))
        const id = randomUUID()
        const now = yield* nowIso
        if (token !== undefined) yield* secrets.set(`${secretPrefix(id)}token`, token)
        if (appToken !== undefined) yield* secrets.set(`${secretPrefix(id)}appToken`, appToken)
        yield* sql`INSERT INTO bot_connector ${sql.insert({
          id,
          projectId,
          kind: verified.config.kind,
          config: JSON.stringify(verified.config),
          allowed: JSON.stringify(verified.owner === null ? [] : [verified.owner]),
          createdAt: now,
          updatedAt: now,
        })}`.pipe(
          Effect.mapError(persistence("botConnectors.connect")),
          Effect.tapError(() => secrets.clearUnder(secretPrefix(id))),
        )
        yield* start(id)
        yield* changed(projectId)
        const row = yield* load(id)
        if (row === undefined) return yield* new BotConnectorError({ message: "The connection was removed." })
        return toConnector(row)
      })

    const disconnect = ({ projectId, connectorId }: { readonly projectId: string; readonly connectorId: string }) =>
      Effect.gen(function* () {
        yield* loadIn(projectId, connectorId)
        yield* stop(connectorId)
        yield* sql`DELETE FROM bot_connector WHERE id = ${connectorId}`.pipe(
          Effect.mapError(persistence("botConnectors.disconnect")),
        )
        yield* changed(projectId)
      })

    const allow = ({ projectId, connectorId, senderId, requestId }: AllowRequest) =>
      Effect.gen(function* () {
        const current = yield* loadIn(projectId, connectorId)
        const request = current.pending.find((candidate) => candidate.requestId === requestId)
        if (request === undefined || request.id !== senderId) {
          return yield* new BotConnectorError({
            message: "That request is no longer waiting. Read the latest one before you allow it.",
          })
        }
        yield* deliver(current, transportOf(current.config), {
          id: request.requestId,
          conversation: request.conversation,
          sender: { id: request.id, name: request.name },
          text: request.text,
          replyTo: request.replyTo,
          about: request.about,
        })
        const row = yield* lock.withPermit(
          Effect.gen(function* () {
            const latest = yield* loadIn(projectId, connectorId)
            const allowed = [
              ...latest.allowed.filter((sender) => sender.id !== senderId),
              { id: request.id, name: request.name },
            ]
            const pending = latest.pending.filter((candidate) => candidate.requestId !== requestId)
            yield* writeSenders(connectorId, allowed, pending)
            return { ...latest, allowed, pending }
          }),
        )
        yield* changed(projectId)
        return toConnector(row)
      })

    const forget = ({ projectId, connectorId, senderId }: SenderChange) =>
      lock
        .withPermit(
          Effect.gen(function* () {
            const current = yield* loadIn(projectId, connectorId)
            const allowed = current.allowed.filter((sender) => sender.id !== senderId)
            const pending = current.pending.filter((request) => request.id !== senderId)
            yield* writeSenders(connectorId, allowed, pending)
            return { ...current, allowed, pending }
          }),
        )
        .pipe(
          Effect.tap(() => changed(projectId)),
          Effect.map(toConnector),
        )

    return BotConnectors.of({ list, connect, disconnect, allow, forget })
  })

export const layer = (options: BotConnectorsOptions = {}) => Layer.effect(BotConnectors, make(options))

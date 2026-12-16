import { Effect, Queue, Redacted, Schema } from "effect"
import { WebSocket } from "ws"
import {
  BotTransportError,
  type Credentials,
  fetchJson,
  type Inbound,
  requireToken,
  type Transport,
} from "./transport.ts"

export const SLACK_API = "https://slack.com/api"

const SERVICE = "Slack"

const Answer = Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) })

const AuthTest = Schema.Struct({
  ...Answer.fields,
  team: Schema.optional(Schema.String),
  user_id: Schema.optional(Schema.String),
  bot_id: Schema.optional(Schema.String),
})

const BotsInfo = Schema.Struct({
  ...Answer.fields,
  bot: Schema.optional(Schema.Struct({ app_id: Schema.optional(Schema.String) })),
})

const ConnectionsOpen = Schema.Struct({ ...Answer.fields, url: Schema.optional(Schema.String) })

const UsersInfo = Schema.Struct({
  ...Answer.fields,
  user: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      real_name: Schema.optional(Schema.String),
      profile: Schema.optional(
        Schema.Struct({ display_name: Schema.optional(Schema.String), real_name: Schema.optional(Schema.String) }),
      ),
    }),
  ),
})

const SlackEvent = Schema.Struct({
  type: Schema.String,
  user: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  channel: Schema.optional(Schema.String),
  channel_type: Schema.optional(Schema.String),
  ts: Schema.optional(Schema.String),
  thread_ts: Schema.optional(Schema.String),
  bot_id: Schema.optional(Schema.String),
  subtype: Schema.optional(Schema.String),
})

const Envelope = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.String,
    envelope_id: Schema.optional(Schema.String),
    connection_info: Schema.optional(Schema.Struct({ app_id: Schema.optional(Schema.String) })),
    payload: Schema.optional(Schema.Struct({ event: Schema.optional(SlackEvent) })),
  }),
)

const ReplyTo = Schema.fromJsonString(Schema.Struct({ channel: Schema.String, threadTs: Schema.String }))

type SocketSignal =
  | { readonly type: "envelope"; readonly raw: string }
  | { readonly type: "closed"; readonly reason: string }

export const parseEvent = (
  event: typeof SlackEvent.Type,
  botUserId: string,
): (Omit<Inbound, "sender"> & { readonly userId: string }) | undefined => {
  const accepted = event.type === "app_mention" || (event.type === "message" && event.channel_type === "im")
  if (!accepted || event.bot_id !== undefined || event.subtype !== undefined) return undefined
  if (event.user === undefined || event.user === botUserId) return undefined
  if (event.channel === undefined || event.ts === undefined || event.text === undefined) return undefined
  const text = event.text.replace(new RegExp(`^\\s*<@${botUserId}>`), "").trim()
  if (text === "") return undefined
  const threadTs = event.thread_ts ?? event.ts
  return {
    userId: event.user,
    id: `${event.channel}:${event.ts}`,
    conversation: `${event.channel}:${threadTs}`,
    text,
    replyTo: Schema.encodeSync(ReplyTo)({ channel: event.channel, threadTs }),
  }
}

const appToken = (credentials: Credentials) =>
  credentials.appToken === undefined
    ? Effect.fail(new BotTransportError({ message: "Slack needs an app token that starts with xapp-." }))
    : Effect.succeed(credentials.appToken)

const socketSignals = (url: string) =>
  Effect.gen(function* () {
    const signals = yield* Queue.unbounded<SocketSignal>()
    const socket = yield* Effect.acquireRelease(
      Effect.sync(() => new WebSocket(url)),
      (opened) => Effect.sync(() => opened.terminate()),
    )
    socket.on("message", (raw) => Queue.offerUnsafe(signals, { type: "envelope", raw: String(raw) }))
    socket.on("error", (error) => Queue.offerUnsafe(signals, { type: "closed", reason: error.message }))
    socket.on("close", (code) => Queue.offerUnsafe(signals, { type: "closed", reason: `code ${code}` }))
    const ack = (envelopeId: string) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ envelope_id: envelopeId }))
    }
    return { signals, ack }
  })

export const slack = ({ api = SLACK_API }: { readonly api?: string | undefined } = {}): Transport => {
  const call = <S extends Schema.Top & { readonly DecodingServices: never; readonly Type: typeof Answer.Type }>(
    token: Redacted.Redacted<string>,
    which: "bot token" | "app token",
    method: string,
    fields: Readonly<Record<string, string>>,
    schema: S,
  ) =>
    fetchJson(
      SERVICE,
      schema,
      `${api}/${method}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${Redacted.value(token)}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(fields).toString(),
      },
      [Redacted.value(token)],
    ).pipe(
      Effect.flatMap((response) =>
        response.ok
          ? Effect.succeed(response)
          : Effect.fail(
              new BotTransportError({
                message: `Slack refused ${method} with the ${which}: ${response.error ?? "no reason given"}.`,
              }),
            ),
      ),
    )

  const authTest = (credentials: Credentials) =>
    Effect.flatMap(requireToken(credentials), (token) => call(token, "bot token", "auth.test", {}, AuthTest))

  const openConnection = (credentials: Credentials) =>
    Effect.gen(function* () {
      const opened = yield* call(
        yield* appToken(credentials),
        "app token",
        "apps.connections.open",
        {},
        ConnectionsOpen,
      )
      if (opened.url === undefined) {
        return yield* new BotTransportError({ message: "Slack did not return a Socket Mode address." })
      }
      return opened.url
    })

  const appOf = (credentials: Credentials, botId: string | undefined) =>
    botId === undefined
      ? Effect.succeed(undefined)
      : Effect.flatMap(requireToken(credentials), (token) =>
          call(token, "bot token", "bots.info", { bot: botId }, BotsInfo),
        ).pipe(
          Effect.map(({ bot }) => bot?.app_id),
          Effect.orElseSucceed(() => undefined),
        )

  const userName = (credentials: Credentials, userId: string) =>
    Effect.flatMap(requireToken(credentials), (token) =>
      call(token, "bot token", "users.info", { user: userId }, UsersInfo),
    ).pipe(
      Effect.map(
        ({ user }) =>
          user?.profile?.display_name || user?.profile?.real_name || user?.real_name || user?.name || userId,
      ),
      Effect.orElseSucceed(() => userId),
    )

  return {
    service: SERVICE,
    replyLimit: 39_000,
    verify: (credentials) =>
      Effect.gen(function* () {
        if (credentials.token === undefined || !Redacted.value(credentials.token).startsWith("xoxb-")) {
          return yield* new BotTransportError({ message: "The Slack bot token starts with xoxb-." })
        }
        if (credentials.appToken === undefined || !Redacted.value(credentials.appToken).startsWith("xapp-")) {
          return yield* new BotTransportError({ message: "The Slack app token starts with xapp-." })
        }
        const auth = yield* authTest(credentials)
        yield* openConnection(credentials)
        return { config: { kind: "slack" as const, team: auth.team ?? "" }, owner: null }
      }),
    listen: (_config, credentials, context) =>
      Effect.gen(function* () {
        const auth = yield* authTest(credentials)
        const botUserId = auth.user_id ?? ""
        const botApp = yield* appOf(credentials, auth.bot_id)
        const { signals, ack } = yield* socketSignals(yield* openConnection(credentials))
        while (true) {
          const signal = yield* Queue.take(signals)
          if (signal.type === "closed") {
            return yield* new BotTransportError({ message: `The Slack connection closed (${signal.reason}).` })
          }
          const envelope = Schema.decodeUnknownOption(Envelope)(signal.raw)
          if (envelope._tag === "None") continue
          const { type, envelope_id, connection_info, payload } = envelope.value
          if (envelope_id !== undefined) ack(envelope_id)
          const socketApp = connection_info?.app_id
          if (type === "hello" && botApp !== undefined && socketApp !== undefined && socketApp !== botApp) {
            return yield* new BotTransportError({
              message: "The bot token and the app token come from different Slack apps. Copy both from the same app.",
            })
          }
          if (type === "hello") yield* context.healthy
          if (type === "disconnect") return
          const request =
            type === "events_api" && payload?.event !== undefined ? parseEvent(payload.event, botUserId) : undefined
          if (request === undefined) continue
          const { userId, ...inbound } = request
          yield* context.emit({ ...inbound, sender: { id: userId, name: yield* userName(credentials, userId) } })
        }
      }).pipe(Effect.scoped),
    reply: (credentials, replyTo, text) =>
      Effect.gen(function* () {
        const target = yield* Schema.decodeUnknownEffect(ReplyTo)(replyTo).pipe(
          Effect.mapError(() => new BotTransportError({ message: "The Slack reply target is unreadable." })),
        )
        yield* call(
          yield* requireToken(credentials),
          "bot token",
          "chat.postMessage",
          { channel: target.channel, thread_ts: target.threadTs, text },
          Answer,
        )
      }),
  }
}

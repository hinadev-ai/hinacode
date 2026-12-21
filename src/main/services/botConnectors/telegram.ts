import { Effect, Option, Redacted, Schema } from "effect"
import {
  BotTransportError,
  type Credentials,
  escapeRegExp,
  fetchJson,
  type Inbound,
  requireToken,
  type Transport,
} from "./transport.ts"

export const TELEGRAM_API = "https://api.telegram.org"

const SERVICE = "Telegram"

const User = Schema.Struct({
  id: Schema.Number,
  is_bot: Schema.optional(Schema.Boolean),
  first_name: Schema.optional(Schema.String),
  last_name: Schema.optional(Schema.String),
  username: Schema.optional(Schema.String),
})

const Message = Schema.Struct({
  message_id: Schema.Number,
  from: Schema.optional(User),
  chat: Schema.Struct({ id: Schema.Number, type: Schema.String }),
  text: Schema.optional(Schema.String),
  reply_to_message: Schema.optional(Schema.Struct({ from: Schema.optional(User) })),
})

const Update = Schema.Struct({ update_id: Schema.Number, message: Schema.optional(Message) })

const Cursor = Schema.fromJsonString(Schema.Struct({ offset: Schema.Number }))

const ReplyTo = Schema.fromJsonString(Schema.Struct({ chatId: Schema.Number, messageId: Schema.Number }))

const answer = <S extends Schema.Top & { readonly DecodingServices: never }>(result: S) =>
  Schema.Struct({ ok: Schema.Boolean, result: Schema.optional(result), description: Schema.optional(Schema.String) })

const senderName = (user: typeof User.Type) =>
  [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || String(user.id)

const COMMAND = /^\/\w+(?:@(\w+))?(?:\s+|$)/

export const parseUpdate = (update: typeof Update.Type, username: string): Inbound | undefined => {
  const message = update.message
  if (message?.from === undefined || message.from.is_bot === true || message.text === undefined) return undefined
  const mention = new RegExp(`(^|\\s)@${escapeRegExp(username)}\\b`, "gi")
  const isPrivate = message.chat.type === "private"
  const repliesToBot = message.reply_to_message?.from?.username?.toLowerCase() === username.toLowerCase()
  const command = COMMAND.exec(message.text)
  const commandTarget = command?.[1]?.toLowerCase()
  if (commandTarget !== undefined && commandTarget !== username.toLowerCase()) return undefined
  const addressed = isPrivate || repliesToBot || commandTarget !== undefined || mention.test(message.text)
  if (!addressed) return undefined
  const text = message.text
    .slice(command?.[0].length ?? 0)
    .replace(mention, " ")
    .trim()
  if (text === "") return undefined
  return {
    id: `${message.chat.id}:${message.message_id}`,
    conversation: String(message.chat.id),
    sender: { id: String(message.from.id), name: senderName(message.from) },
    text,
    replyTo: Schema.encodeSync(ReplyTo)({ chatId: message.chat.id, messageId: message.message_id }),
  }
}

export interface TelegramOptions {
  readonly api?: string | undefined
  readonly pollSeconds?: number | undefined
}

export const telegram = ({ api = TELEGRAM_API, pollSeconds = 50 }: TelegramOptions = {}): Transport => {
  const call = <S extends Schema.Top & { readonly DecodingServices: never }>(
    credentials: Credentials,
    method: string,
    body: object,
    result: S,
  ) =>
    Effect.gen(function* () {
      const token = Redacted.value(yield* requireToken(credentials))
      const response = yield* fetchJson(
        SERVICE,
        answer(result),
        `${api}/bot${token}/${method}`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
        [token],
      )
      if (response.ok && response.result !== undefined) return response.result as S["Type"]
      return yield* new BotTransportError({
        message: `Telegram refused ${method}: ${response.description ?? "no reason given"}.`,
      })
    })

  const newestOffset = (credentials: Credentials) =>
    call(credentials, "getUpdates", { offset: -1, timeout: 0 }, Schema.Array(Update)).pipe(
      Effect.map((updates) => (updates[0]?.update_id ?? -1) + 1),
    )

  return {
    service: SERVICE,
    replyLimit: 4096,
    verify: (credentials) =>
      call(credentials, "getMe", {}, User).pipe(
        Effect.flatMap((me) =>
          me.username === undefined
            ? Effect.fail(new BotTransportError({ message: "Telegram did not return the bot's username." }))
            : Effect.succeed({ config: { kind: "telegram" as const, username: me.username }, owner: null }),
        ),
      ),
    listen: (config, credentials, context) =>
      Effect.gen(function* () {
        if (config.kind !== "telegram") return
        const stored = Option.getOrUndefined(Schema.decodeUnknownOption(Cursor)(yield* context.cursor))?.offset
        let offset: number = stored ?? (yield* newestOffset(credentials))
        if (stored === undefined) yield* context.saveCursor(Schema.encodeSync(Cursor)({ offset }))
        while (true) {
          const updates = yield* call(
            credentials,
            "getUpdates",
            { offset, timeout: pollSeconds, allowed_updates: ["message"] },
            Schema.Array(Update),
          )
          yield* context.healthy
          for (const update of updates) {
            const inbound = parseUpdate(update, config.username)
            if (inbound !== undefined) yield* context.emit(inbound)
            offset = update.update_id + 1
          }
          if (updates.length > 0) yield* context.saveCursor(Schema.encodeSync(Cursor)({ offset }))
        }
      }),
    reply: (credentials, replyTo, text) =>
      Effect.gen(function* () {
        const target = yield* Schema.decodeUnknownEffect(ReplyTo)(replyTo).pipe(
          Effect.mapError(() => new BotTransportError({ message: "The Telegram reply target is unreadable." })),
        )
        yield* call(
          credentials,
          "sendMessage",
          { chat_id: target.chatId, text, reply_to_message_id: target.messageId },
          Schema.Unknown,
        )
      }),
  }
}

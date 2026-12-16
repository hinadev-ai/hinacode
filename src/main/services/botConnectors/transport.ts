import { Effect, type Redacted, Schema } from "effect"
import { type BotConnectorConfig, type BotConnectRequest, type BotSender, botSlug } from "../../../shared/domain.ts"

export class BotTransportError extends Schema.TaggedError<BotTransportError>()("BotTransportError", {
  message: Schema.String,
}) {}

export interface Credentials {
  readonly token: Redacted.Redacted<string> | undefined
  readonly appToken: Redacted.Redacted<string> | undefined
}

export interface Inbound {
  readonly id: string
  readonly conversation: string
  readonly sender: BotSender
  readonly text: string
  readonly replyTo: string
  readonly about?: string | undefined
}

export interface Verified {
  readonly config: BotConnectorConfig
  readonly owner: BotSender | null
}

export interface ListenContext {
  readonly bot: string
  readonly cursor: Effect.Effect<string | null>
  readonly saveCursor: (cursor: string) => Effect.Effect<void>
  readonly healthy: Effect.Effect<void>
  readonly emit: (inbound: Inbound) => Effect.Effect<void>
}

export interface Transport {
  readonly service: string
  readonly replyLimit: number
  readonly verify: (credentials: Credentials, request: BotConnectRequest) => Effect.Effect<Verified, BotTransportError>
  readonly listen: (
    config: BotConnectorConfig,
    credentials: Credentials,
    context: ListenContext,
  ) => Effect.Effect<void, BotTransportError>
  readonly reply: (
    credentials: Credentials,
    replyTo: string,
    text: string,
    bot: string,
  ) => Effect.Effect<void, BotTransportError>
}

export type TransportKind = BotConnectRequest["kind"]

export const requireToken = (credentials: Credentials) =>
  credentials.token === undefined
    ? Effect.fail(new BotTransportError({ message: "The token is missing. Disconnect and connect again." }))
    : Effect.succeed(credentials.token)

export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export type Trigger = "@" | "bot:"

export const triggerOf = (trigger: Trigger, bot: string) =>
  new RegExp(`(?<![\\w@/:-])${escapeRegExp(trigger + botSlug(bot))}(?![\\w-])`, "gi")

export const signed = (text: string, bot: string) => `${text}\n\n${signature(bot)}`

const signature = (bot: string) => `— ${bot} via HinaCode`

export const isSignedBy = (body: string, bot: string) => body.trimEnd().endsWith(signature(bot))

export const withoutTrigger = (text: string, trigger: Trigger, bot: string) =>
  text.replace(new RegExp(`${triggerOf(trigger, bot).source}[ \\t]*`, "gi"), "").trim()

const describeCause = (cause: unknown): string => {
  if (!(cause instanceof Error)) return String(cause)
  return cause.cause instanceof Error ? `${cause.message} (${cause.cause.message})` : cause.message
}

const scrub = (text: string, secrets: ReadonlyArray<string>) =>
  secrets.reduce((scrubbed, secret) => (secret === "" ? scrubbed : scrubbed.replaceAll(secret, "…")), text)

export const fetchJson = <S extends Schema.Top & { readonly DecodingServices: never }>(
  service: string,
  schema: S,
  url: string,
  init: RequestInit,
  secrets: ReadonlyArray<string>,
) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(url, { ...init, signal })
      return { status: response.status, body: (await response.json().catch(() => undefined)) as unknown }
    },
    catch: (cause) =>
      new BotTransportError({ message: `Could not reach ${service}: ${scrub(describeCause(cause), secrets)}` }),
  }).pipe(
    Effect.flatMap(({ status, body }) =>
      Schema.decodeUnknownEffect(schema)(body).pipe(
        Effect.mapError(
          () => new BotTransportError({ message: `${service} sent an unexpected response (HTTP ${status}).` }),
        ),
      ),
    ),
  )

const lastBreak = (text: string, limit: number) => {
  for (const separator of ["\n\n", "\n", " "]) {
    const at = text.lastIndexOf(separator, limit)
    if (at > 0) return { at, skip: separator.length }
  }
  return { at: limit, skip: 0 }
}

export const splitReply = (text: string, limit: number): ReadonlyArray<string> => {
  const chunks: Array<string> = []
  let rest = text.trim()
  while (rest.length > limit) {
    const { at, skip } = lastBreak(rest, limit)
    chunks.push(rest.slice(0, at).trimEnd())
    rest = rest.slice(at + skip).trimStart()
  }
  if (rest !== "") chunks.push(rest)
  return chunks
}

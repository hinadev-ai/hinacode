import { Effect, type Redacted, Schema } from "effect"
import type { BotConnectorConfig, BotConnectRequest, BotSender } from "../../../shared/domain.ts"

export class BotTransportError extends Schema.TaggedError<BotTransportError>()("BotTransportError", {
  message: Schema.String,
}) {}

export interface Credentials {
  readonly token: Redacted.Redacted<string>
  readonly appToken: Redacted.Redacted<string> | undefined
}

export interface Inbound {
  readonly conversation: string
  readonly sender: BotSender
  readonly text: string
  readonly replyTo: string
}

export interface ListenContext {
  readonly cursor: Effect.Effect<string | null>
  readonly saveCursor: (cursor: string) => Effect.Effect<void>
  readonly healthy: Effect.Effect<void>
  readonly emit: (inbound: Inbound) => Effect.Effect<void>
}

export interface Transport {
  readonly service: string
  readonly replyLimit: number
  readonly verify: (credentials: Credentials) => Effect.Effect<BotConnectorConfig, BotTransportError>
  readonly listen: (
    config: BotConnectorConfig,
    credentials: Credentials,
    context: ListenContext,
  ) => Effect.Effect<void, BotTransportError>
  readonly reply: (credentials: Credentials, replyTo: string, text: string) => Effect.Effect<void, BotTransportError>
}

export type TransportKind = BotConnectRequest["kind"]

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

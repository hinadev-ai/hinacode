import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import { failWith } from "./problem.ts"

export interface ServiceTokens {
  readonly current: () => Promise<string>
  readonly renew: (refused: string) => Promise<string>
  readonly refuse: (token: string, renewed: boolean) => Promise<void>
}

export type SendOnce = (input: string | URL, init: RequestInit | undefined, onSend: () => void) => Promise<Response>

export interface ServiceEndpoint {
  readonly url: URL
  readonly fetch: FetchLike
  readonly sendOnce: SendOnce
  readonly redact: (text: string) => string
}

const redactValue = (redact: ServiceEndpoint["redact"], value: unknown): unknown => {
  if (typeof value === "string") return redact(value)
  if (typeof value === "number") return redact(String(value)) === String(value) ? value : redact(String(value))
  if (Array.isArray(value)) return value.map((entry) => redactValue(redact, entry))
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [redact(key), redactValue(redact, entry)]))
}

export const redactJson = <A>({ redact }: ServiceEndpoint, value: A) => redactValue(redact, value) as A

const SHORT_TOKEN_CHARS = 8

const patternOf = (token: string) => {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return token.length < SHORT_TOKEN_CHARS
    ? new RegExp(String.raw`(?<=^|[^A-Za-z0-9]|\\[bfnrt]|\\u[\da-fA-F]{4})${escaped}(?![A-Za-z0-9])`, "g")
    : new RegExp(escaped, "g")
}

const unrepeatable = (init: RequestInit | undefined): RequestInit | undefined => {
  if (typeof init?.body !== "string") return init
  const body = new Blob([init.body])
  const headers = new Headers(init.headers)
  headers.set("content-length", String(body.size))
  // FIXME: undici sends a request again after a 421 unless its body is a stream
  const streamed = { ...init, headers, body: body.stream(), duplex: "half" }
  return streamed
}

export const makeServiceEndpoint = (
  url: URL,
  guardedFetch: FetchLike,
  tokens: ServiceTokens | null,
): ServiceEndpoint => {
  const sent = new Map<string, RegExp>()
  const send = (input: string | URL, init: RequestInit | undefined, token: string | null) => {
    if (new URL(input).origin !== url.origin) return failWith("blockedAddress")
    const headers = new Headers(init?.headers)
    if (token !== null) headers.set("authorization", `Bearer ${token}`)
    const secret = token?.trim() ?? ""
    if (secret !== "" && !sent.has(secret)) sent.set(secret, patternOf(secret))
    return guardedFetch(input, { ...init, headers })
  }
  return {
    url,
    redact: (text) =>
      [...sent]
        .toSorted(([a], [b]) => b.length - a.length)
        .reduce((shown, [, pattern]) => shown.replace(pattern, "[redacted]"), text),
    fetch: async (input, init) => {
      const token = tokens === null ? null : await tokens.current()
      const response = await send(input, init, token)
      if (response.status !== 401) return response
      await response.body?.cancel()
      if (tokens === null || token === null) return failWith("needsSignIn")
      const renewed = await tokens.renew(token)
      const retried = await send(input, init, renewed)
      if (retried.status !== 401) return retried
      await retried.body?.cancel()
      await tokens.refuse(renewed, true)
      return failWith("needsSignIn")
    },
    sendOnce: async (input, init, onSend) => {
      const token = tokens === null ? null : await tokens.current()
      onSend()
      const response = await send(input, unrepeatable(init), token)
      if (response.status === 401 && token !== null) await tokens?.refuse(token, false)
      return response
    },
  }
}

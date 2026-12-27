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
}

export const makeServiceEndpoint = (
  url: URL,
  guardedFetch: FetchLike,
  tokens: ServiceTokens | null,
): ServiceEndpoint => {
  const send = (input: string | URL, init: RequestInit | undefined, token: string | null) => {
    if (new URL(input).origin !== url.origin) return failWith("blockedAddress")
    const headers = new Headers(init?.headers)
    if (token !== null) headers.set("authorization", `Bearer ${token}`)
    return guardedFetch(input, { ...init, headers })
  }
  return {
    url,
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
      const response = await send(input, init, token)
      if (response.status === 401 && token !== null) await tokens?.refuse(token, false)
      return response
    },
  }
}

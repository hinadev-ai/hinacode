import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { Effect } from "effect"

const CALLBACK_PATH = "/callback"

export interface RedirectAnswer {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string
}

export interface Redirected<A> {
  readonly value: A
  readonly answer: RedirectAnswer
}

export const listenForRedirect = <A>(
  accept: (params: URLSearchParams, acceptLanguage: string | undefined) => Redirected<A> | null,
) =>
  Effect.gen(function* () {
    const received = Promise.withResolvers<A>()
    let answered = false
    const listening = yield* Effect.acquireRelease(
      Effect.callback<Server, Error>((resume) => {
        const server = createServer((request, response) => {
          const url = URL.parse(request.url ?? "/", "http://127.0.0.1")
          if (url === null) return void response.writeHead(400).end()
          const redirected =
            answered || request.method !== "GET" || url.pathname !== CALLBACK_PATH
              ? null
              : accept(url.searchParams, request.headers["accept-language"])
          if (redirected === null) return void response.writeHead(404).end()
          answered = true
          const { value, answer } = redirected
          response.writeHead(answer.status, answer.headers).end(answer.body, () => received.resolve(value))
        })
        server.once("error", (cause) => resume(Effect.fail(cause)))
        server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)))
      }),
      (stopping) =>
        Effect.callback<void>((resume) => {
          stopping.close(() => resume(Effect.void))
          stopping.closeAllConnections()
        }),
    )
    return {
      redirectUri: `http://127.0.0.1:${(listening.address() as AddressInfo).port}${CALLBACK_PATH}`,
      received: Effect.promise(() => received.promise),
    }
  })

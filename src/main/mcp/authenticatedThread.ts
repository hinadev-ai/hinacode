import { Effect, Option } from "effect"
import { HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"
import { McpCredentials } from "./credentials.ts"

export const invalidToken = HttpServerResponse.jsonUnsafe({ error: "invalid_token" }, { status: 401 })

export const authenticatedThread = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const credentials = yield* McpCredentials
  return (authorization: string | undefined) =>
    Effect.gen(function* () {
      const threadId = credentials.authenticate(authorization)
      if (Option.isNone(threadId)) return threadId
      const rows = yield* sql`SELECT 1 FROM thread WHERE id = ${threadId.value}`.pipe(Effect.orElseSucceed(() => []))
      return rows.length > 0 ? threadId : Option.none<string>()
    })
})

import { Effect, Option } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { ThreadSecrets } from "../services/ThreadSecrets.ts"

export const SECRET_PATH = "/secret"

const BEARER = "Bearer "

const refuse = (status: number, error: string) => HttpServerResponse.jsonUnsafe({ error }, { status })

export const secretRoute = HttpRouter.add(
  "GET",
  `${SECRET_PATH}/:name`,
  Effect.gen(function* () {
    const threadSecrets = yield* ThreadSecrets
    const { headers } = yield* HttpServerRequest.HttpServerRequest
    const { name = "" } = yield* HttpRouter.params
    const authorization = headers["authorization"] ?? ""
    const threadId = authorization.startsWith(BEARER)
      ? threadSecrets.threadGranted(authorization.slice(BEARER.length))
      : Option.none()
    if (Option.isNone(threadId)) {
      return refuse(401, "The turn this command belongs to has ended. Secrets are available only while a turn runs.")
    }
    return yield* threadSecrets.read(threadId.value, name).pipe(
      Effect.map((value) => HttpServerResponse.jsonUnsafe({ value }, { headers: { "cache-control": "no-store" } })),
      Effect.catchTags({
        NotFoundError: () =>
          Effect.succeed(refuse(404, `No secret named "${name}" in this thread. Call request_secret with that name.`)),
        SecretReferenceError: (error) => Effect.succeed(refuse(502, error.message)),
        PersistenceError: (error) => Effect.succeed(refuse(500, error.message)),
      }),
    )
  }),
)

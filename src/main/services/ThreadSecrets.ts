import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { Context, Effect, Layer, Option } from "effect"
import { NotFoundError, type PersistenceError, SecretReferenceError } from "./errors.ts"
import { Secrets, threadSecretPrefix } from "./Secrets.ts"

const REFERENCE_PREFIX = "op://"
const REFERENCE_TIMEOUT_MS = 60_000
const MAX_REASON_LENGTH = 300
const OP_LOG_PREFIX = /^\[ERROR\] \S+ \S+ /

export const isSecretReference = (value: string) => value.startsWith(REFERENCE_PREFIX)

type ReadError = PersistenceError | NotFoundError | SecretReferenceError

export class ThreadSecrets extends Context.Service<
  ThreadSecrets,
  {
    readonly save: (
      threadId: string,
      name: string,
      value: string,
    ) => Effect.Effect<void, PersistenceError | SecretReferenceError>
    readonly grant: (threadId: string) => Effect.Effect<string>
    readonly revoke: (threadId: string) => Effect.Effect<void>
    readonly threadGranted: (token: string) => Option.Option<string>
    readonly read: (threadId: string, name: string) => Effect.Effect<string, ReadError>
  }
>()("hinacode/ThreadSecrets") {}

const failureReason = (error: Error & { code?: unknown; killed?: boolean }, stderr: string) => {
  if (error.code === "ENOENT") return "The 1Password CLI (op) is not installed on this thread's machine."
  if (error.killed) return "1Password did not answer within a minute. Unlock it on this thread's machine and try again."
  const [firstLine = ""] = stderr.trim().split("\n")
  return firstLine.replace(OP_LOG_PREFIX, "").slice(0, MAX_REASON_LENGTH) || "op failed without a message."
}

const readReference = (reference: string) =>
  Effect.callback<string, SecretReferenceError>((resume) => {
    const child = execFile(
      "op",
      ["read", "--no-newline", reference],
      { timeout: REFERENCE_TIMEOUT_MS, killSignal: "SIGKILL" },
      (error, stdout, stderr) => {
        if (error !== null) resume(Effect.fail(new SecretReferenceError({ reason: failureReason(error, stderr) })))
        else if (stdout === "") resume(Effect.fail(new SecretReferenceError({ reason: "The field is empty." })))
        else resume(Effect.succeed(stdout))
      },
    )
    return Effect.sync(() => child.kill("SIGKILL"))
  })

const make = Effect.gen(function* () {
  const secrets = yield* Secrets
  const threadIdByToken = new Map<string, string>()

  const revoke = (threadId: string) =>
    Effect.sync(() => {
      for (const [token, granted] of threadIdByToken) if (granted === threadId) threadIdByToken.delete(token)
    })

  return ThreadSecrets.of({
    save: (threadId, name, value) =>
      Effect.gen(function* () {
        if (isSecretReference(value)) yield* readReference(value)
        yield* secrets.set(`${threadSecretPrefix(threadId)}${name}`, value)
      }),
    grant: (threadId) =>
      Effect.gen(function* () {
        yield* revoke(threadId)
        const token = randomBytes(32).toString("base64url")
        threadIdByToken.set(token, threadId)
        return token
      }),
    revoke,
    threadGranted: (token) => Option.fromNullishOr(threadIdByToken.get(token)),
    read: (threadId, name) =>
      Effect.gen(function* () {
        const stored = yield* secrets.get(`${threadSecretPrefix(threadId)}${name}`)
        if (Option.isNone(stored)) return yield* new NotFoundError({ entity: "secret", id: name })
        return isSecretReference(stored.value) ? yield* readReference(stored.value) : stored.value
      }),
  })
})

export const layer = Layer.effect(ThreadSecrets, make)

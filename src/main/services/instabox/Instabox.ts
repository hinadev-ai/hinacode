import { randomUUID } from "node:crypto"
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect"
import { Secrets } from "../Secrets.ts"
import { describeCause, SandboxGoneError } from "../tinyVm/sbx.ts"

export const INSTABOX_API_KEY_SECRET = "instabox.apiKey"

export class InstaboxError extends Schema.TaggedError<InstaboxError>()("InstaboxError", { message: Schema.String }) {}

export class InstaboxNotConfiguredError extends Schema.TaggedError<InstaboxNotConfiguredError>()(
  "InstaboxNotConfiguredError",
  {},
) {
  override get message(): string {
    return "No InstaBox API key. Add one in Settings > Sandboxes, or set INSTABOX_API_KEY."
  }
}

type ClientError = InstaboxError | SandboxGoneError

const REQUEST_TIMEOUT_SECONDS = 15
const OPERATION_WAIT_SECONDS = 25
const OPERATION_MAX_POLLS = 40
const READY_POLL_SECONDS = 2
const READY_MAX_POLLS = 90
const UPLOAD_TIMEOUT_SECONDS = 300
const MAX_EXEC_SECONDS = 600
const PAGE_SIZE = 100
const MESSAGE_MAX_CHARS = 300

const Machine = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  state: Schema.String,
  spec: Schema.optional(Schema.Struct({ vcpus: Schema.Number, memMiB: Schema.Number })),
  template: Schema.optional(Schema.NullOr(Schema.Struct({ id: Schema.String }))),
  runtime: Schema.optional(Schema.Struct({ ready: Schema.optional(Schema.Boolean) })),
  metadata: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.String))),
})
export type InstaboxMachine = typeof Machine.Type

const MachinePage = Schema.Struct({
  machines: Schema.Array(Machine),
  nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
})

const Operation = Schema.Struct({
  id: Schema.String,
  machineId: Schema.String,
  state: Schema.String,
  error: Schema.optional(
    Schema.NullOr(Schema.Struct({ code: Schema.optional(Schema.String), message: Schema.optional(Schema.String) })),
  ),
})
type Operation = typeof Operation.Type

const ExecResponse = Schema.Struct({
  stdout: Schema.String,
  stderr: Schema.String,
  exitCode: Schema.NullOr(Schema.Number),
  timedOut: Schema.optional(Schema.Boolean),
})

const Port = Schema.Struct({ url: Schema.String })

const Templates = Schema.Struct({
  templates: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      description: Schema.optional(Schema.NullOr(Schema.String)),
      creatable: Schema.optional(Schema.Boolean),
      latest: Schema.optional(Schema.Boolean),
      default: Schema.optional(Schema.Boolean),
    }),
  ),
})

const Snapshots = Schema.Struct({
  snapshots: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, status: Schema.String })),
})

const ErrorBody = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({
      code: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
      requestId: Schema.optional(Schema.String),
    }),
  }),
)
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody)

const BILLING_STATUS = 402

const errorOf = (status: number, body: string, machineId: string | undefined): ClientError => {
  const error = Option.getOrUndefined(decodeErrorBody(body))?.error
  const detail = (error?.message ?? error?.code ?? `HTTP ${status}`).slice(0, MESSAGE_MAX_CHARS)
  const request = error?.requestId === undefined ? "" : ` (request ${error.requestId})`
  if (status === 404 && machineId !== undefined) return new SandboxGoneError({ id: machineId })
  if (status === 401)
    return new InstaboxError({ message: "InstaBox rejected the API key. Replace it in Settings > Sandboxes." })
  if (status === BILLING_STATUS)
    return new InstaboxError({ message: `InstaBox billing needs attention: ${detail}${request}` })
  if (status >= 500 && error?.code !== "no_capacity")
    return new InstaboxError({ message: `InstaBox is unavailable right now (HTTP ${status}).${request}` })
  return new InstaboxError({ message: `InstaBox: ${detail}${request}` })
}

const machinePath = (id: string, suffix = "") => `/v1/machines/${encodeURIComponent(id)}${suffix}`

export const isInstaboxReady = (machine: InstaboxMachine) =>
  machine.state === "running" && (machine.runtime?.ready ?? true)

export interface InstaboxCreateOptions {
  readonly name?: string
  readonly templateId?: string
  readonly snapshotId?: string
  readonly metadata: Readonly<Record<string, string>>
  readonly secrets: boolean
  readonly deleteAfterSeconds?: number
}

export const instaboxClient = (input: {
  readonly baseUrl: string
  readonly apiKey: Redacted.Redacted<string>
  readonly pollSeconds?: number
}) => {
  const base = input.baseUrl.replace(/\/+$/, "")
  const pollSeconds = input.pollSeconds ?? READY_POLL_SECONDS

  const request = (
    method: string,
    path: string,
    options: {
      readonly json?: unknown
      readonly bytes?: Uint8Array
      readonly machineId?: string
      readonly headers?: Readonly<Record<string, string>>
      readonly timeoutSeconds?: number
    } = {},
  ) =>
    Effect.tryPromise({
      try: (signal) =>
        fetch(`${base}${path}`, {
          method,
          signal,
          headers: {
            "x-api-key": Redacted.value(input.apiKey),
            ...(options.json !== undefined && { "content-type": "application/json" }),
            ...(options.bytes !== undefined && { "content-type": "application/octet-stream" }),
            ...options.headers,
          },
          ...(options.json !== undefined && { body: JSON.stringify(options.json) }),
          ...(options.bytes !== undefined && { body: Buffer.from(options.bytes) }),
        }),
      catch: (cause: unknown) =>
        new InstaboxError({ message: `Could not reach InstaBox at ${base}: ${describeCause(cause)}` }),
    }).pipe(
      Effect.flatMap((response) =>
        response.ok
          ? Effect.succeed(response)
          : Effect.flatMap(
              Effect.promise(() => response.text().catch(() => "")),
              (body) => Effect.fail(errorOf(response.status, body, options.machineId)),
            ),
      ),
      Effect.timeoutOrElse({
        duration: `${options.timeoutSeconds ?? REQUEST_TIMEOUT_SECONDS} seconds`,
        orElse: () => Effect.fail(new InstaboxError({ message: `InstaBox did not answer ${method} ${path} in time.` })),
      }),
    )

  const json = <S extends Schema.Top & { readonly DecodingServices: never }>(
    schema: S,
    method: string,
    path: string,
    options: Parameters<typeof request>[2] = {},
  ) =>
    request(method, path, options).pipe(
      Effect.flatMap((response) =>
        Effect.tryPromise({
          try: () => response.json() as Promise<unknown>,
          catch: () => new InstaboxError({ message: `InstaBox sent an unexpected answer to ${method} ${path}.` }),
        }),
      ),
      Effect.flatMap((body) =>
        Schema.decodeUnknownEffect(schema)(body).pipe(
          Effect.mapError(
            () => new InstaboxError({ message: `InstaBox sent an unexpected answer to ${method} ${path}.` }),
          ),
        ),
      ),
    )

  const operationDone = (started: Operation): Effect.Effect<Operation, ClientError> => {
    const poll = (operation: Operation, attempt: number): Effect.Effect<Operation, ClientError> => {
      if (operation.state === "succeeded") return Effect.succeed(operation)
      if (operation.state === "failed")
        return Effect.fail(
          new InstaboxError({
            message: `InstaBox: ${operation.error?.message ?? operation.error?.code ?? "the operation failed"}`,
          }),
        )
      if (attempt >= OPERATION_MAX_POLLS)
        return Effect.fail(new InstaboxError({ message: `InstaBox operation ${operation.id} did not finish.` }))
      return json(Operation, "GET", `/v1/operations/${operation.id}?wait=${OPERATION_WAIT_SECONDS}s`, {
        timeoutSeconds: OPERATION_WAIT_SECONDS + REQUEST_TIMEOUT_SECONDS,
      }).pipe(Effect.flatMap((next) => poll(next, attempt + 1)))
    }
    return poll(started, 0)
  }

  const lifecycle = (id: string, method: string, suffix: string, headers: Readonly<Record<string, string>> = {}) =>
    json(Operation, method, machinePath(id, suffix), {
      machineId: id,
      headers: { "idempotency-key": randomUUID(), ...headers },
    }).pipe(Effect.flatMap(operationDone), Effect.asVoid)

  const get = (id: string) => json(Machine, "GET", machinePath(id), { machineId: id })

  const waitReady = (id: string) => {
    const poll = (attempt: number): Effect.Effect<void, ClientError> =>
      Effect.flatMap(get(id), (machine) => {
        if (isInstaboxReady(machine)) return Effect.void
        if (machine.state === "error")
          return Effect.fail(new InstaboxError({ message: `InstaBox machine ${machine.name} failed to start.` }))
        if (attempt >= READY_MAX_POLLS)
          return Effect.fail(
            new InstaboxError({ message: `InstaBox machine ${machine.name} is still ${machine.state}.` }),
          )
        return Effect.sleep(`${pollSeconds} seconds`).pipe(Effect.andThen(poll(attempt + 1)))
      })
    return poll(1)
  }

  const list = Effect.gen(function* () {
    const machines: Array<InstaboxMachine> = []
    let cursor: string | null = null
    do {
      const query: string = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`
      const page: typeof MachinePage.Type = yield* json(MachinePage, "GET", `/v1/machines?limit=${PAGE_SIZE}${query}`)
      machines.push(...page.machines)
      cursor = page.nextCursor ?? null
    } while (cursor !== null)
    return machines
  })

  const create = (options: InstaboxCreateOptions) =>
    json(Operation, "POST", "/v1/machines", {
      headers: { "idempotency-key": randomUUID() },
      json: {
        ...(options.name !== undefined && { name: options.name }),
        ...(options.templateId !== undefined && { templateId: options.templateId }),
        ...(options.snapshotId !== undefined && { snapshotId: options.snapshotId }),
        ...(options.deleteAfterSeconds !== undefined && { deleteAfterSeconds: options.deleteAfterSeconds }),
        ...(options.secrets ? { secrets: "all" } : { vault: false, secrets: [] }),
        metadata: options.metadata,
      },
    }).pipe(
      Effect.flatMap(operationDone),
      Effect.tap((operation) => waitReady(operation.machineId)),
      Effect.map((operation) => ({ id: operation.machineId })),
    )

  const start = (id: string) => Effect.andThen(lifecycle(id, "POST", "/start"), waitReady(id))

  const stop = (id: string) => lifecycle(id, "POST", "/stop")

  const remove = (id: string) =>
    lifecycle(id, "DELETE", "", { "x-confirm-delete": id }).pipe(Effect.catchTag("SandboxGoneError", () => Effect.void))

  const exec = (id: string, script: string, timeoutSeconds: number) => {
    const seconds = Math.min(MAX_EXEC_SECONDS, Math.max(1, Math.round(timeoutSeconds)))
    return json(ExecResponse, "POST", machinePath(id, "/exec"), {
      machineId: id,
      json: { cmd: script, timeoutSeconds: seconds },
      timeoutSeconds: seconds + REQUEST_TIMEOUT_SECONDS,
    }).pipe(
      Effect.map((result) => ({
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.timedOut === true ? 124 : (result.exitCode ?? -1),
      })),
    )
  }

  const writeFile = (id: string, path: string, bytes: Uint8Array) =>
    request("PUT", machinePath(id, `/files?path=${encodeURIComponent(path)}&parents=true`), {
      machineId: id,
      bytes,
      timeoutSeconds: UPLOAD_TIMEOUT_SECONDS,
    }).pipe(Effect.asVoid)

  const publish = (id: string, port: number) =>
    json(Port, "POST", machinePath(id, "/ports"), { machineId: id, json: { port, name: "HinaCode" } }).pipe(
      Effect.map((published) => published.url),
    )

  const templates = json(Templates, "GET", "/v1/templates").pipe(
    Effect.map((response) =>
      response.templates
        .filter((template) => template.creatable !== false && template.latest === true)
        .map((template) => ({
          id: template.id,
          description: template.description ?? "",
          isDefault: template.default === true,
        })),
    ),
  )

  const snapshots = json(Snapshots, "GET", "/v1/snapshots").pipe(
    Effect.map((response) =>
      response.snapshots
        .filter((snapshot) => snapshot.status === "ready")
        .map((snapshot) => ({ id: snapshot.id, name: snapshot.name })),
    ),
  )

  return { list, get, create, start, stop, remove, waitReady, exec, writeFile, publish, templates, snapshots }
}

export type InstaboxClient = ReturnType<typeof instaboxClient>

export class Instabox extends Context.Service<
  Instabox,
  { readonly client: Effect.Effect<InstaboxClient, InstaboxNotConfiguredError | InstaboxError> }
>()("hinacode/Instabox") {}

const make = (env: Readonly<Record<string, string | undefined>>) =>
  Effect.gen(function* () {
    const secrets = yield* Secrets
    const baseUrl = env["INSTABOX_API_BASE"] || "https://api.instabox.sh"
    const fromEnv = env["INSTABOX_API_KEY"] || undefined

    const apiKey =
      fromEnv !== undefined
        ? Effect.succeed(fromEnv)
        : secrets.get(INSTABOX_API_KEY_SECRET).pipe(
            Effect.mapError((error) => new InstaboxError({ message: error.message })),
            Effect.flatMap((stored) =>
              Option.isSome(stored) && stored.value.length > 0
                ? Effect.succeed(stored.value)
                : Effect.fail(new InstaboxNotConfiguredError()),
            ),
          )

    return Instabox.of({
      client: Effect.map(apiKey, (key) => instaboxClient({ baseUrl, apiKey: Redacted.make(key) })),
    })
  })

export const layer = (env: Readonly<Record<string, string | undefined>>) => Layer.effect(Instabox, make(env))

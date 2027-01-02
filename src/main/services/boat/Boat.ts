import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect"
import { Secrets } from "../Secrets.ts"
import { BoatVmSize } from "../../../shared/domain.ts"
import { describeCause, SandboxGoneError, type ExecInput, type ExecResult } from "../tinyVm/sbx.ts"

export const BOAT_API_KEY_SECRET = "boat.apiKey"

export const xdgRuntimeDirPreamble = (runUserBase = "/run/user") =>
  `if [ -z "\${XDG_RUNTIME_DIR:-}" ] && [ -d "${runUserBase}/$(id -u)" ]; then export XDG_RUNTIME_DIR="${runUserBase}/$(id -u)"; fi`

export const XDG_RUNTIME_DIR_PREAMBLE = xdgRuntimeDirPreamble()

export class BoatError extends Schema.TaggedError<BoatError>()("BoatError", { message: Schema.String }) {}

export class BoatNotConfiguredError extends Schema.TaggedError<BoatNotConfiguredError>()("BoatNotConfiguredError", {}) {
  override get message(): string {
    return "No boat API key. Add one in Settings > Sandboxes, or set BOAT_API_KEY."
  }
}

export class BoatSnapshotExpiredError extends Schema.TaggedError<BoatSnapshotExpiredError>()(
  "BoatSnapshotExpiredError",
  {},
) {
  override get message(): string {
    return "The stored boat snapshot has expired."
  }
}

interface BoatSandbox {
  readonly id: string
  readonly name: string
  readonly state: string
  readonly labels: Readonly<Record<string, string>>
  readonly type: string
  readonly subdomain: string
  readonly holdsCreatorLogins: boolean | null
  readonly setupStatus: string | null
}

export interface BoatCreateOptions {
  readonly type: string
  readonly env?: Readonly<Record<string, string>>
  readonly name?: string
  readonly labels?: Readonly<Record<string, string>>
  readonly ttlSeconds?: number | null
  readonly environment?: string
  readonly from?: string
  readonly noEnv?: boolean
  readonly snapshots?: boolean
  readonly monitoring?: boolean
  readonly setupScript?: string
}

export const BOAT_SIZES: ReadonlyArray<{
  readonly name: BoatVmSize
  readonly cpus: number
  readonly memoryMiB: number
}> = [
  { name: "small", cpus: 2, memoryMiB: 4096 },
  { name: "default", cpus: 4, memoryMiB: 8192 },
  { name: "large", cpus: 8, memoryMiB: 16384 },
  { name: "xlarge", cpus: 16, memoryMiB: 32768 },
]

export const missingSnapshotMessage = (name: string, ready: ReadonlyArray<string>, settingsPage: string) =>
  `boat.dev has no ready snapshot named "${name}", so no sandbox was started. ${ready.length === 0 ? "The account has no ready snapshots." : `Ready snapshots: ${ready.join(", ")}.`} Pick another in Settings > ${settingsPage}.`

const BOAT_READY_STATES: ReadonlyArray<string> = ["ready", "idle", "running"]
export const isBoatReady = (state: string) => BOAT_READY_STATES.includes(state)

const REQUEST_TIMEOUT_SECONDS = 15
const CLEANUP_TIMEOUT_SECONDS = 5
const FILES_TIMEOUT_SECONDS = 300
const WAIT_READY_POLL_SECONDS = 2
const WAIT_READY_MAX_ATTEMPTS = 120
const SAVE_SNAPSHOT_MAX_ATTEMPTS = 300
const SETUP_SCRIPT_MAX_ATTEMPTS = 300
const DESKTOP_MAX_ATTEMPTS = 5
const DEFAULT_TTL_SECONDS = 7200
const SIGNED_URL_TTL_SECONDS = 900
const DIRECT_FILE_MAX_BYTES = 5 * 1024 * 1024
const SIGNED_FETCH_RETRY_SECONDS = [1, 2, 4, 8] as const
const OUTPUT_SIZES_MARKER = "hinacode-output-sizes"
const OUTPUT_SIZES_LINE = new RegExp(`^${OUTPUT_SIZES_MARKER} (\\d+) (\\d+)$`, "m")

const SandboxObject = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  labels: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.String))),
  type: Schema.optional(Schema.NullOr(Schema.String)),
  subdomain: Schema.optional(Schema.NullOr(Schema.String)),
  holdsCreatorLogins: Schema.optional(Schema.NullOr(Schema.Boolean)),
  setupStatus: Schema.optional(Schema.NullOr(Schema.String)),
})

const EnvironmentsResponse = Schema.Struct({
  environments: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      isDefault: Schema.optional(Schema.Boolean),
      safeForThirdParties: Schema.optional(Schema.Boolean),
      passGithub: Schema.optional(Schema.Boolean),
      passSecrets: Schema.optional(Schema.Boolean),
      envContents: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
})

const GITHUB_TOKEN_LINE = /^\s*(?:export\s+)?(?:GH_TOKEN|GITHUB_TOKEN)=\S/m

const GitHubAccessResponse = Schema.Struct({ user: Schema.Struct({ githubAccess: Schema.Boolean }) })

const SavedSnapshotsResponse = Schema.Struct({
  snapshots: Schema.Array(Schema.Struct({ name: Schema.String, status: Schema.String })),
})

const CreateResponse = Schema.Struct({ sandbox: Schema.Struct({ id: Schema.String }) })

const GetSandboxResponse = Schema.Struct({
  sandbox: Schema.optional(SandboxObject),
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  labels: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.String))),
})

const ListResponse = Schema.Struct({
  sandboxes: Schema.Array(SandboxObject),
  pageInfo: Schema.optional(
    Schema.Struct({
      hasMore: Schema.optional(Schema.Boolean),
      nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
})

const CommandResponse = Schema.Struct({
  success: Schema.optional(Schema.Boolean),
  exitCode: Schema.NullOr(Schema.Number),
  timedOut: Schema.Boolean,
  stdout: Schema.optional(Schema.String),
  stderr: Schema.optional(Schema.String),
  output: Schema.optional(Schema.String),
})

const CommandStartedResponse = Schema.Struct({
  success: Schema.optional(Schema.Boolean),
  pid: Schema.optional(Schema.Number),
  processId: Schema.optional(Schema.Number),
  logPath: Schema.optional(Schema.String),
})

const FileUrlResponse = Schema.Struct({
  url: Schema.String,
  method: Schema.optional(Schema.String),
})

const FileReadResponse = Schema.Struct({
  content: Schema.String,
  size: Schema.optional(Schema.Number),
  encoding: Schema.optional(Schema.String),
})

const FileWriteResponse = Schema.Struct({
  success: Schema.optional(Schema.Boolean),
  size: Schema.optional(Schema.Number),
})

const DesktopResponse = Schema.Struct({
  ok: Schema.optional(Schema.Boolean),
  type: Schema.optional(Schema.String),
  desktopUrl: Schema.optional(Schema.NullOr(Schema.String)),
  provisioning: Schema.optional(Schema.Boolean),
  message: Schema.optional(Schema.String),
})

const HostResponse = Schema.Struct({ url: Schema.String })

const SshKeyResponse = Schema.Struct({
  sshUser: Schema.String,
  machineIp: Schema.String,
  sshEndpoint: Schema.NullOr(Schema.String),
  hostKey: Schema.String,
})

const LimitsResponse = Schema.Struct({
  canStart: Schema.Boolean,
  currentLimits: Schema.optional(Schema.Struct({ activeSandboxes: Schema.optional(Schema.Number) })),
})

const ErrorEnvelope = Schema.Struct({
  ok: Schema.optional(Schema.Boolean),
  type: Schema.optional(Schema.String),
  status: Schema.optional(Schema.Number),
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  error: Schema.optional(
    Schema.Struct({
      code: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
      status: Schema.optional(Schema.Number),
      details: Schema.optional(Schema.Unknown),
    }),
  ),
  window: Schema.optional(Schema.Literals(["minute", "hour", "day"])),
  limit: Schema.optional(Schema.Number),
  retryAfterSeconds: Schema.optional(Schema.Number),
  requestId: Schema.optional(Schema.String),
  requiredPlanDollars: Schema.optional(Schema.Number),
})

const decodeErrorEnvelope = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorEnvelope))

const fetchCauseCode = (cause: unknown): string | undefined => {
  let current: unknown = cause
  for (let level = 0; level < 3; level += 1) {
    if (typeof current !== "object" || current === null) return undefined
    const record = current as { readonly code?: unknown; readonly cause?: unknown }
    if (typeof record.code === "string" && /^[A-Z][A-Z0-9_]{1,48}$/.test(record.code)) return record.code
    current = record.cause
  }
  return undefined
}

const signedFailure = (kind: "download" | "upload", cause: unknown) => {
  const code = fetchCauseCode(cause)
  return new BoatError({ message: `boat file ${kind} failed${code === undefined ? "" : ` (${code})`}` })
}

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

const reportOutputSizes = (outPath: string, errPath: string) =>
  [
    `o=$(stat -c %s ${shellQuote(outPath)} 2>/dev/null || echo 0)`,
    `e=$(stat -c %s ${shellQuote(errPath)} 2>/dev/null || echo 0)`,
    `[ "$o" = 0 ] && rm -f ${shellQuote(outPath)}`,
    `[ "$e" = 0 ] && rm -f ${shellQuote(errPath)}`,
    `echo "${OUTPUT_SIZES_MARKER} $o $e"`,
  ].join("; ")

const parseOutputSizes = (stdout: string) => {
  const match = OUTPUT_SIZES_LINE.exec(stdout)
  return match === null ? undefined : { out: Number(match[1]), err: Number(match[2]) }
}

const resolveGuestPath = (guestPath: string) => {
  if (guestPath.startsWith("/")) return guestPath
  if (guestPath === "~") return "/home/user"
  if (guestPath.startsWith("~/")) return `/home/user/${guestPath.slice(2)}`
  if (guestPath.startsWith("./")) return `/home/user/${guestPath.slice(2)}`
  return `/home/user/${guestPath}`
}

const withOverlayZero = (desktopUrl: string) => {
  const hashIndex = desktopUrl.indexOf("#")
  const before = hashIndex >= 0 ? desktopUrl.slice(0, hashIndex) : desktopUrl
  const fragment = hashIndex >= 0 ? desktopUrl.slice(hashIndex) : ""
  if (/[?&]overlay=/.test(before)) return desktopUrl
  const separator = before.includes("?") ? "&" : "?"
  return `${before}${separator}overlay=0${fragment}`
}

const toBoatSandbox = (value: typeof SandboxObject.Type): BoatSandbox => ({
  id: value.id,
  name: value.name ?? "",
  state: value.state ?? value.status ?? "",
  labels: value.labels ?? {},
  type: value.type ?? "",
  subdomain: value.subdomain ?? "",
  holdsCreatorLogins: value.holdsCreatorLogins ?? null,
  setupStatus: value.setupStatus ?? null,
})

const clampTimeout = (seconds: number) => Math.min(600, Math.max(1, Math.round(seconds)))

const sandboxPath = (id: string, suffix = "") => `/sandboxes/${encodeURIComponent(id)}${suffix}`

const safeCode = (code: string | undefined) => (code !== undefined && /^[a-z0-9_]{1,64}$/.test(code) ? code : "unknown")

const safeRequestId = (requestId: string | undefined) =>
  requestId !== undefined && /^req_[A-Za-z0-9]{8,64}$/.test(requestId) ? requestId : undefined

const BILLING_CODES = new Set([
  "trial_billing_required",
  "billing_required",
  "payment_required",
  "insufficient_credits",
  "account_frozen",
  "subscription_required",
])

const inWords = (seconds: number) =>
  seconds < 60
    ? "in under a minute"
    : seconds < 5400
      ? `in ${Math.ceil(seconds / 60)} min`
      : `in ${Math.ceil(seconds / 3600)} h`

const refusedStart = (code: string | undefined, envelope: typeof ErrorEnvelope.Type | undefined) => {
  if (code === "limit_reached")
    return "Your boat plan runs no more sandboxes at once. Stop one, or raise the plan at boat.dev."
  if (code === "rate_limited" && envelope?.window !== undefined) {
    const allowed = envelope.limit === undefined ? "its" : `all ${envelope.limit}`
    const again = envelope.retryAfterSeconds === undefined ? "later" : inWords(envelope.retryAfterSeconds)
    return `Your boat account used ${allowed} sandbox starts for this ${envelope.window}. Try again ${again}.`
  }
  return "boat rate limited the request. Wait a moment and try again."
}

const errorOf = (status: number, body: string, sandboxId: string | undefined) => {
  const decoded = decodeErrorEnvelope(body)
  const envelope = decoded._tag === "Some" ? decoded.value : undefined
  const rawCode = envelope?.code ?? envelope?.error?.code
  const code = safeCode(rawCode)
  const requestId = safeRequestId(envelope?.requestId)
  const suffix = requestId === undefined ? "" : ` (request ${requestId})`
  if (status === 404 && sandboxId !== undefined) return new SandboxGoneError({ id: sandboxId })
  if (status === 409 && rawCode === "snapshot_data_expired") return new BoatSnapshotExpiredError()
  if (status === 401)
    return new BoatError({ message: "boat rejected the API key. Replace it in Settings > Sandboxes." })
  if (status === 402 || (rawCode !== undefined && BILLING_CODES.has(rawCode)))
    return new BoatError({
      message: `boat billing needs attention before it starts sandboxes. Add a payment method or top up at boat.dev, then try again.${suffix}`,
    })
  if (
    status === 409 &&
    sandboxId !== undefined &&
    (rawCode === "machine_not_running" || rawCode === "sandbox_not_ready")
  )
    return new SandboxGoneError({ id: sandboxId })
  if (status === 403 && rawCode?.endsWith("plan_required"))
    return new BoatError({
      message:
        envelope?.requiredPlanDollars === undefined
          ? `Your boat plan does not include this. Upgrade it at boat.dev.${suffix}`
          : `Your boat plan does not include this. It needs the $${envelope.requiredPlanDollars} plan or higher at boat.dev.${suffix}`,
    })
  if (status === 429) return new BoatError({ message: `${refusedStart(rawCode, envelope)}${suffix}` })
  if (status >= 500) return new BoatError({ message: `boat is unavailable right now (HTTP ${status}).${suffix}` })
  return new BoatError({ message: `boat: request failed (HTTP ${status}, code ${code}).${suffix}` })
}

export const boatClient = (input: {
  readonly baseUrl: string
  readonly apiKey: Redacted.Redacted<string>
  readonly pollSeconds?: number
  readonly signedRetrySeconds?: ReadonlyArray<number>
}) => {
  const base = input.baseUrl.replace(/\/+$/, "")
  const pollSeconds = input.pollSeconds ?? WAIT_READY_POLL_SECONDS
  const signedRetrySeconds = input.signedRetrySeconds ?? SIGNED_FETCH_RETRY_SECONDS
  const authorization = () => `Bearer ${Redacted.value(input.apiKey)}`

  const request = (
    method: string,
    path: string,
    options: {
      readonly body?: unknown
      readonly sandboxId?: string
      readonly headers?: Readonly<Record<string, string>>
    } = {},
  ) =>
    Effect.tryPromise({
      try: (signal) =>
        fetch(`${base}${path}`, {
          method,
          signal,
          headers: {
            authorization: authorization(),
            "content-type": "application/json",
            ...options.headers,
          },
          ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        }),
      catch: (cause: unknown) => new BoatError({ message: `Could not reach boat at ${base}: ${describeCause(cause)}` }),
    }).pipe(
      Effect.flatMap((response) =>
        response.ok
          ? Effect.succeed(response)
          : Effect.flatMap(
              Effect.promise(() => response.text().catch(() => "")),
              (body) => Effect.fail(errorOf(response.status, body, options.sandboxId)),
            ),
      ),
    )

  const within = (seconds: number) =>
    Effect.timeoutOrElse({
      duration: `${seconds} seconds`,
      orElse: () => Effect.fail(new BoatError({ message: `boat at ${base} did not answer within ${seconds} s` })),
    })

  const jsonRequest = <S extends Schema.Top & { readonly DecodingServices: never }>(
    schema: S,
    endpoint: string,
    method: string,
    path: string,
    options: {
      readonly body?: unknown
      readonly sandboxId?: string
      readonly headers?: Readonly<Record<string, string>>
    } = {},
  ) =>
    request(method, path, options).pipe(
      Effect.flatMap((response) =>
        Effect.tryPromise({
          try: () => response.json() as Promise<unknown>,
          catch: () => new BoatError({ message: `boat sent an unexpected response from ${endpoint}` }),
        }),
      ),
      Effect.flatMap((body) =>
        Schema.decodeUnknownEffect(schema)(body).pipe(
          Effect.mapError(() => new BoatError({ message: `boat sent an unexpected response from ${endpoint}` })),
        ),
      ),
    )

  const getSandbox = (id: string) =>
    jsonRequest(GetSandboxResponse, "GET /sandboxes/{id}", "GET", sandboxPath(id), { sandboxId: id }).pipe(
      Effect.flatMap((response) => {
        const found =
          response.sandbox ??
          (response.id !== undefined
            ? {
                id: response.id,
                name: response.name,
                state: response.state,
                status: response.status,
                labels: response.labels,
              }
            : undefined)
        if (found === undefined)
          return Effect.fail(new BoatError({ message: "boat sent an unexpected response from GET /sandboxes/{id}" }))
        return Effect.succeed(toBoatSandbox(found))
      }),
      within(REQUEST_TIMEOUT_SECONDS),
    )

  const waitReady = (id: string) => {
    const poll = (
      attempt: number,
    ): Effect.Effect<{ readonly id: string }, BoatError | SandboxGoneError | BoatSnapshotExpiredError> =>
      Effect.flatMap(getSandbox(id), (sandbox) => {
        if (isBoatReady(sandbox.state)) return Effect.succeed({ id })
        if (sandbox.state === "cancelled") return Effect.fail(new SandboxGoneError({ id }))
        if (sandbox.state === "error")
          return Effect.fail(new BoatError({ message: `boat sandbox ${id} entered state error` }))
        if (attempt >= WAIT_READY_MAX_ATTEMPTS)
          return Effect.fail(
            new BoatError({ message: `boat sandbox ${id} did not become ready; last state is ${sandbox.state}` }),
          )
        return Effect.sleep(`${pollSeconds} seconds`).pipe(Effect.andThen(poll(attempt + 1)))
      })
    return poll(1)
  }

  const waitForSetupScript = (id: string) =>
    Effect.gen(function* () {
      for (let attempt = 1; attempt <= SETUP_SCRIPT_MAX_ATTEMPTS; attempt += 1) {
        const { setupStatus } = yield* getSandbox(id)
        if (setupStatus !== "pending" && setupStatus !== "running") return setupStatus
        yield* Effect.sleep(`${pollSeconds} seconds`)
      }
      return "running"
    })

  const rawCommand = (id: string, command: string, timeoutSeconds = 120) =>
    jsonRequest(CommandResponse, "POST /sandboxes/{id}/commands", "POST", sandboxPath(id, "/commands"), {
      sandboxId: id,
      body: { command, timeoutSeconds: clampTimeout(timeoutSeconds) },
    }).pipe(
      within(clampTimeout(timeoutSeconds) + REQUEST_TIMEOUT_SECONDS),
      Effect.map((response) => ({
        stdout: response.stdout ?? response.output ?? "",
        stderr: response.stderr ?? "",
        exitCode: response.timedOut ? 124 : (response.exitCode ?? (response.success === false ? -1 : 0)),
        timedOut: response.timedOut ?? false,
        success: response.success,
      })),
    )

  interface SignedAttemptFailure {
    readonly retryable: boolean
    readonly error: BoatError
  }

  const retrySigned = <A>(once: Effect.Effect<A, SignedAttemptFailure>): Effect.Effect<A, BoatError> => {
    const attempt = (index: number): Effect.Effect<A, BoatError> =>
      Effect.catch(once, ({ retryable, error }: SignedAttemptFailure) => {
        const delay = signedRetrySeconds[index]
        return retryable && delay !== undefined
          ? Effect.sleep(`${delay} seconds`).pipe(Effect.andThen(attempt(index + 1)))
          : Effect.fail(error)
      })
    return attempt(0)
  }

  const downloadSigned = (url: string) =>
    retrySigned(
      Effect.tryPromise({
        try: (signal) => fetch(url, { method: "GET", signal }),
        catch: (cause: unknown): SignedAttemptFailure => ({ retryable: true, error: signedFailure("download", cause) }),
      }).pipe(
        Effect.flatMap((response) =>
          response.ok
            ? Effect.tryPromise({
                try: () => response.arrayBuffer(),
                catch: (cause: unknown): SignedAttemptFailure => ({
                  retryable: true,
                  error: signedFailure("download", cause),
                }),
              }).pipe(Effect.map((buffer) => Buffer.from(buffer)))
            : Effect.fail<SignedAttemptFailure>({
                retryable: response.status === 502 || response.status === 503 || response.status === 504,
                error: new BoatError({ message: `boat file download failed with HTTP ${response.status}` }),
              }),
        ),
      ),
    ).pipe(within(FILES_TIMEOUT_SECONDS))

  const uploadSigned = (url: string, method: string, bytes: Uint8Array) =>
    retrySigned(
      Effect.tryPromise({
        try: (signal) => fetch(url, { method, signal, body: Buffer.from(bytes) }),
        catch: (cause: unknown): SignedAttemptFailure => ({ retryable: true, error: signedFailure("upload", cause) }),
      }).pipe(
        Effect.flatMap((response) =>
          response.ok
            ? Effect.void
            : Effect.fail<SignedAttemptFailure>({
                retryable: response.status === 502 || response.status === 503 || response.status === 504,
                error: new BoatError({ message: `boat file upload failed with HTTP ${response.status}` }),
              }),
        ),
      ),
    ).pipe(within(FILES_TIMEOUT_SECONDS))

  const readFileDirect = (id: string, guestPath: string) =>
    jsonRequest(
      FileReadResponse,
      "GET /sandboxes/{id}/files",
      "GET",
      sandboxPath(id, `/files?path=${encodeURIComponent(guestPath)}&encoding=base64`),
      { sandboxId: id },
    ).pipe(
      within(FILES_TIMEOUT_SECONDS),
      Effect.map(({ content }) => Buffer.from(content, "base64")),
    )

  const readFileSigned = (id: string, guestPath: string) =>
    jsonRequest(
      FileUrlResponse,
      "POST /sandboxes/{id}/files/download-url",
      "POST",
      sandboxPath(id, "/files/download-url"),
      { sandboxId: id, body: { path: guestPath, ttlSeconds: SIGNED_URL_TTL_SECONDS } },
    ).pipe(
      within(REQUEST_TIMEOUT_SECONDS),
      Effect.flatMap(({ url }) => downloadSigned(url)),
    )

  const readFileBytes = (id: string, guestPath: string, size: number) =>
    size === 0
      ? Effect.succeed(Buffer.alloc(0))
      : size > DIRECT_FILE_MAX_BYTES
        ? readFileSigned(id, guestPath)
        : readFileDirect(id, guestPath)

  const writeFileDirect = (id: string, guestPath: string, bytes: Uint8Array) =>
    jsonRequest(FileWriteResponse, "PUT /sandboxes/{id}/files", "PUT", sandboxPath(id, "/files"), {
      sandboxId: id,
      body: { path: guestPath, content: Buffer.from(bytes).toString("base64"), encoding: "base64" },
    }).pipe(within(FILES_TIMEOUT_SECONDS), Effect.asVoid)

  const writeFileSigned = (id: string, guestPath: string, bytes: Uint8Array) =>
    jsonRequest(
      FileUrlResponse,
      "POST /sandboxes/{id}/files/upload-url",
      "POST",
      sandboxPath(id, "/files/upload-url"),
      { sandboxId: id, body: { path: guestPath, ttlSeconds: SIGNED_URL_TTL_SECONDS } },
    ).pipe(
      within(REQUEST_TIMEOUT_SECONDS),
      Effect.flatMap(({ url, method }) => uploadSigned(url, method ?? "PUT", bytes)),
    )

  const writeFileBytes = (id: string, guestPath: string, bytes: Uint8Array) =>
    bytes.length <= DIRECT_FILE_MAX_BYTES
      ? writeFileDirect(id, guestPath, bytes)
      : writeFileSigned(id, guestPath, bytes)

  const cleanupGuestFiles = (id: string, paths: ReadonlyArray<string>) =>
    paths.length === 0
      ? Effect.void
      : rawCommand(id, `rm -f ${paths.map(shellQuote).join(" ")}`, CLEANUP_TIMEOUT_SECONDS).pipe(
          Effect.asVoid,
          Effect.timeoutOrElse({ duration: `${CLEANUP_TIMEOUT_SECONDS} seconds`, orElse: () => Effect.void }),
          Effect.ignore,
        )

  const createSandbox = ({ type, env, labels, ttlSeconds, ...rest }: BoatCreateOptions) => {
    const size = Schema.is(BoatVmSize)(type) ? type : "default"
    return jsonRequest(CreateResponse, "POST /sandboxes", "POST", "/sandboxes", {
      body: {
        ...rest,
        type: size,
        ttlSeconds: ttlSeconds === undefined ? DEFAULT_TTL_SECONDS : ttlSeconds,
        env: env ?? {},
        labels: { hinacode: "1", ...labels },
      },
      headers: { "Idempotency-Key": randomUUID() },
    }).pipe(
      within(REQUEST_TIMEOUT_SECONDS),
      Effect.flatMap(({ sandbox }) =>
        waitReady(sandbox.id).pipe(Effect.onError(() => remove(sandbox.id).pipe(Effect.ignore))),
      ),
    )
  }

  const create = (template: string, env: Readonly<Record<string, string>> = {}) =>
    createSandbox({ type: template, env })

  const get = (id: string) =>
    Effect.flatMap(getSandbox(id), (sandbox) =>
      sandbox.state === "cancelled" ? Effect.fail(new SandboxGoneError({ id })) : Effect.succeed({ id: sandbox.id }),
    )

  const remove = (id: string) =>
    request("DELETE", sandboxPath(id), {
      sandboxId: id,
      headers: { "X-Ascii-Confirm-Delete": id },
    }).pipe(
      Effect.asVoid,
      within(REQUEST_TIMEOUT_SECONDS),
      Effect.catchTag("SandboxGoneError", () => Effect.void),
    )

  const stop = (id: string) =>
    request("POST", sandboxPath(id, "/stop"), { sandboxId: id, body: {} }).pipe(
      Effect.asVoid,
      within(REQUEST_TIMEOUT_SECONDS),
    )

  const resume = (id: string, body: { readonly ttlSeconds?: number } = { ttlSeconds: DEFAULT_TTL_SECONDS }) =>
    request("POST", sandboxPath(id, "/resume"), { sandboxId: id, body }).pipe(
      Effect.asVoid,
      within(REQUEST_TIMEOUT_SECONDS),
      Effect.andThen(waitReady(id)),
    )

  const execDetached = (id: string, execInput: ExecInput) =>
    jsonRequest(CommandStartedResponse, "POST /sandboxes/{id}/commands", "POST", sandboxPath(id, "/commands"), {
      sandboxId: id,
      body: {
        command: `${XDG_RUNTIME_DIR_PREAMBLE}; DISPLAY=:0 bash -lc ${shellQuote(execInput.script)}`,
        detached: true,
      },
    }).pipe(
      within(REQUEST_TIMEOUT_SECONDS),
      Effect.flatMap((response) => {
        const pid = response.pid ?? response.processId
        if (pid === undefined)
          return Effect.fail(
            new BoatError({ message: "boat: POST /sandboxes/{id}/commands answered without a process id" }),
          )
        return Effect.succeed({
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
          exitCode: response.success === false ? -1 : 0,
          pid,
          log: response.logPath,
        } satisfies ExecResult)
      }),
    )

  const execSync = (id: string, execInput: ExecInput) => {
    const token = randomUUID()
    const outPath = `/tmp/.hinacode-${token}.out`
    const errPath = `/tmp/.hinacode-${token}.err`
    const reportSizes = reportOutputSizes(outPath, errPath)
    const command = `${XDG_RUNTIME_DIR_PREAMBLE}; DISPLAY=:0 bash -lc ${shellQuote(execInput.script)} >${shellQuote(outPath)} 2>${shellQuote(errPath)}; rc=$?; ${reportSizes}; exit $rc`
    const measureAgain = rawCommand(id, reportSizes, REQUEST_TIMEOUT_SECONDS).pipe(
      Effect.flatMap((result) => {
        const sizes = parseOutputSizes(result.stdout)
        return sizes === undefined
          ? Effect.fail(
              new BoatError({ message: "boat sent an unexpected response from POST /sandboxes/{id}/commands" }),
            )
          : Effect.succeed(sizes)
      }),
    )
    const run = Effect.gen(function* () {
      const result = yield* rawCommand(id, command, execInput.timeoutSeconds)
      const sizes = parseOutputSizes(result.stdout) ?? (yield* measureAgain)
      return { exitCode: result.timedOut ? 124 : result.exitCode, sizes }
    }).pipe(Effect.onError(() => cleanupGuestFiles(id, [outPath, errPath])))
    return Effect.flatMap(run, ({ exitCode, sizes }) =>
      Effect.all([readFileBytes(id, outPath, sizes.out), readFileBytes(id, errPath, sizes.err)], {
        concurrency: "unbounded",
      }).pipe(
        Effect.ensuring(
          cleanupGuestFiles(id, [...(sizes.out > 0 ? [outPath] : []), ...(sizes.err > 0 ? [errPath] : [])]),
        ),
        Effect.map(([stdout, stderr]): ExecResult => ({ stdout, stderr, exitCode })),
      ),
    )
  }

  const exec = (
    id: string,
    execInput: ExecInput,
  ): Effect.Effect<ExecResult, BoatError | SandboxGoneError | BoatSnapshotExpiredError> =>
    execInput.detach ? execDetached(id, execInput) : execSync(id, execInput)

  const putFiles = (id: string, guestPath: string, tar: Uint8Array) =>
    Effect.gen(function* () {
      const resolved = resolveGuestPath(guestPath)
      const tmpPath = `/tmp/.hinacode-${randomUUID()}.tar`
      yield* writeFileBytes(id, tmpPath, tar)
      const command = `mkdir -p ${shellQuote(resolved)} && tar -xf ${shellQuote(tmpPath)} -C ${shellQuote(resolved)}; rc=$?; rm -f ${shellQuote(tmpPath)}; exit $rc`
      const result = yield* rawCommand(id, command)
      if (result.exitCode !== 0)
        return yield* Effect.fail(
          new BoatError({
            message: `boat: failed to extract files in sandbox: ${result.stderr || result.stdout || `exit ${result.exitCode}`}`,
          }),
        )
    })

  const getFiles = (id: string, guestPath: string, maxBytes?: number) =>
    Effect.gen(function* () {
      const resolved = resolveGuestPath(guestPath).replace(/\/+$/, "") || "/"
      const slashIndex = resolved.lastIndexOf("/")
      const parent = slashIndex <= 0 ? "/" : resolved.slice(0, slashIndex)
      const baseName = resolved.slice(slashIndex + 1)
      if (baseName.length === 0)
        return yield* Effect.fail(new BoatError({ message: `boat: cannot download ${guestPath}` }))
      const tmpPath = `/tmp/.hinacode-${randomUUID()}.tar`
      const command = `tar -cf ${shellQuote(tmpPath)} --format=pax -C ${shellQuote(parent)} ${shellQuote(baseName)} && stat -c%s ${shellQuote(tmpPath)}`
      return yield* Effect.gen(function* () {
        const result = yield* rawCommand(id, command)
        if (result.exitCode !== 0)
          return yield* new BoatError({
            message: `boat: failed to archive files in sandbox: ${result.stderr || result.stdout || `exit ${result.exitCode}`}`,
          })
        const sizeText = result.stdout.trim().split(/\s+/).filter(Boolean).pop() ?? ""
        const size = Number(sizeText)
        if (!Number.isFinite(size))
          return yield* new BoatError({
            message: "boat sent an unexpected response from POST /sandboxes/{id}/commands",
          })
        if (maxBytes !== undefined && size > maxBytes)
          return yield* new BoatError({
            message: `the archive is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`,
          })
        return yield* readFileBytes(id, tmpPath, size)
      }).pipe(Effect.ensuring(cleanupGuestFiles(id, [tmpPath])))
    })

  const desktopUrl = (id: string) => {
    const attempt = (
      remaining: number,
    ): Effect.Effect<string, BoatError | SandboxGoneError | BoatSnapshotExpiredError> =>
      jsonRequest(DesktopResponse, "POST /sandboxes/{id}/desktop", "POST", sandboxPath(id, "/desktop"), {
        sandboxId: id,
        body: {},
      }).pipe(
        within(REQUEST_TIMEOUT_SECONDS),
        Effect.flatMap((response) => {
          const candidate = response.desktopUrl ?? ""
          if (response.provisioning !== true && candidate.length > 0) return Effect.succeed(withOverlayZero(candidate))
          if (remaining <= 1)
            return Effect.fail(new BoatError({ message: "boat desktop is still provisioning. Try again in a moment." }))
          return Effect.sleep(`${pollSeconds} seconds`).pipe(Effect.andThen(attempt(remaining - 1)))
        }),
      )
    return attempt(DESKTOP_MAX_ATTEMPTS)
  }

  const hostPort = (
    id: string,
    port: number,
    options: { readonly public?: boolean; readonly localhost?: boolean } = {},
  ) =>
    jsonRequest(HostResponse, "POST /sandboxes/{id}/host", "POST", sandboxPath(id, "/host"), {
      sandboxId: id,
      body: { port, ...options },
    }).pipe(
      within(REQUEST_TIMEOUT_SECONDS),
      Effect.map(({ url }) => url),
    )

  const authorizeSsh = (id: string, publicKey: string) =>
    jsonRequest(SshKeyResponse, "POST /sandboxes/{id}/sshkey", "POST", sandboxPath(id, "/sshkey"), {
      sandboxId: id,
      body: { key: publicKey },
    }).pipe(
      within(REQUEST_TIMEOUT_SECONDS),
      Effect.map(({ sshUser, machineIp, sshEndpoint, hostKey }) => {
        const [host = machineIp, port = "22"] = sshEndpoint?.split(":") ?? []
        return { user: sshUser, host, port: Number(port), hostKey: hostKey.trim() }
      }),
    )

  const limits = () =>
    jsonRequest(LimitsResponse, "GET /limits", "GET", "/limits").pipe(
      within(REQUEST_TIMEOUT_SECONDS),
      Effect.map((response) => ({
        canStart: response.canStart,
        maxSandboxes: response.currentLimits?.activeSandboxes ?? 0,
      })),
    )

  const environments = () =>
    jsonRequest(EnvironmentsResponse, "GET /environments", "GET", "/environments").pipe(
      within(REQUEST_TIMEOUT_SECONDS),
      Effect.map(({ environments: listed }) =>
        listed.map(({ envContents, passSecrets, ...environment }) => ({
          ...environment,
          bringsGitHubToken: passSecrets !== false && GITHUB_TOKEN_LINE.test(envContents ?? ""),
        })),
      ),
    )

  const hasGitHubAccess = () =>
    jsonRequest(GitHubAccessResponse, "GET /me", "GET", "/me?include=githubAccess").pipe(
      within(REQUEST_TIMEOUT_SECONDS),
      Effect.map(({ user }) => user.githubAccess),
    )

  const savedSnapshots = () =>
    jsonRequest(SavedSnapshotsResponse, "GET /saved-snapshots", "GET", "/saved-snapshots").pipe(
      within(REQUEST_TIMEOUT_SECONDS),
      Effect.map((response) => response.snapshots),
    )

  const readySnapshots = () =>
    Effect.map(savedSnapshots(), (snapshots) =>
      snapshots.filter((snapshot) => snapshot.status === "ready").map((snapshot) => snapshot.name),
    )

  const saveSnapshot = (sandboxId: string, name: string) => {
    const poll = (attempt: number): Effect.Effect<void, BoatError | SandboxGoneError | BoatSnapshotExpiredError> =>
      Effect.flatMap(savedSnapshots(), (snapshots) => {
        const status = snapshots.find((snapshot) => snapshot.name === name)?.status
        if (status === "ready") return Effect.void
        if (status === "failed" || status === "error")
          return Effect.fail(new BoatError({ message: `boat could not save the snapshot ${name}.` }))
        if (attempt >= SAVE_SNAPSHOT_MAX_ATTEMPTS)
          return Effect.fail(
            new BoatError({ message: `boat is still saving the snapshot ${name}. It appears once it is ready.` }),
          )
        return Effect.sleep(`${pollSeconds} seconds`).pipe(Effect.andThen(poll(attempt + 1)))
      })
    return request("POST", "/saved-snapshots", { sandboxId, body: { sandboxId, name } }).pipe(
      within(REQUEST_TIMEOUT_SECONDS),
      Effect.andThen(poll(1)),
    )
  }

  const listAll = () =>
    Effect.gen(function* () {
      const all: Array<BoatSandbox> = []
      let cursor: string | undefined
      for (let page = 0; page < 10; page++) {
        const query = cursor === undefined ? "limit=200" : `limit=200&cursor=${encodeURIComponent(cursor)}`
        const response = yield* jsonRequest(ListResponse, "GET /sandboxes", "GET", `/sandboxes?${query}`).pipe(
          within(REQUEST_TIMEOUT_SECONDS),
        )
        all.push(...response.sandboxes.map(toBoatSandbox))
        const next = response.pageInfo?.nextCursor ?? undefined
        if (response.pageInfo?.hasMore !== true || next === undefined || next === "") break
        cursor = next
      }
      return all
    })

  const status = Effect.gen(function* () {
    const lim = yield* limits()
    const all = yield* listAll()
    const sandboxes = all.filter((sandbox) =>
      ["ready", "idle", "running", "provisioning"].includes(sandbox.state),
    ).length
    return { sandboxes, maxSandboxes: lim.maxSandboxes || sandboxes }
  })

  const templates = Effect.succeed(BOAT_SIZES)

  return {
    url: base,
    status,
    create,
    createSandbox,
    templates,
    get,
    remove,
    exec,
    putFiles,
    getFiles,
    stop,
    resume,
    desktopUrl,
    listAll,
    writeFileBytes,
    hostPort,
    authorizeSsh,
    limits,
    environments,
    hasGitHubAccess,
    savedSnapshots,
    readySnapshots,
    saveSnapshot,
    getSandbox,
    waitReady,
    waitForSetupScript,
  }
}

export type BoatClient = ReturnType<typeof boatClient>

interface BoatOptions {
  readonly pollSeconds?: number
}

export class Boat extends Context.Service<
  Boat,
  {
    readonly client: Effect.Effect<BoatClient, BoatNotConfiguredError | BoatError>
    readonly hostSandbox: string | undefined
  }
>()("hinacode/Boat") {}

const make = (env: Readonly<Record<string, string | undefined>>, options: BoatOptions) =>
  Effect.gen(function* () {
    const secrets = yield* Secrets

    const hostSandbox = env["BOAT_ID"] || undefined
    const hostKey = Effect.sync(() => (hostSandbox === undefined ? undefined : sandboxCliToken(env["HOME"])))

    const resolveApiKey: Effect.Effect<string, BoatNotConfiguredError | BoatError> = (() => {
      const fromEnv = env["BOAT_API_KEY"]
      if (fromEnv !== undefined && fromEnv.length > 0) return Effect.succeed(fromEnv)
      return secrets.get(BOAT_API_KEY_SECRET).pipe(
        Effect.mapError((error) => new BoatError({ message: error.message })),
        Effect.flatMap((stored) =>
          Option.isSome(stored) && stored.value.length > 0 ? Effect.succeed(stored.value) : hostKey,
        ),
        Effect.flatMap((key) => (key === undefined ? Effect.fail(new BoatNotConfiguredError()) : Effect.succeed(key))),
      )
    })()

    const baseUrlRaw = env["BOAT_API_BASE"]
    const baseUrl = baseUrlRaw !== undefined && baseUrlRaw.length > 0 ? baseUrlRaw : "https://boat.dev/api/v1"

    const client = Effect.map(resolveApiKey, (apiKey) =>
      boatClient({ baseUrl, apiKey: Redacted.make(apiKey), ...options }),
    )

    return Boat.of({ client, hostSandbox })
  })

const SandboxCliConfig = Schema.fromJsonString(Schema.Struct({ token: Schema.String }))

const sandboxCliToken = (home: string | undefined) => {
  if (home === undefined) return undefined
  try {
    // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- one-time fallback read of local CLI config
    const raw = readFileSync(join(home, ".config", "ascii", "boat", "config.json"), "utf8")
    const token = Option.getOrUndefined(Schema.decodeUnknownOption(SandboxCliConfig)(raw))?.token
    return token === undefined || token.length === 0 ? undefined : token
  } catch {
    return undefined
  }
}

export const layer = (env: Readonly<Record<string, string | undefined>>, options: BoatOptions = {}) =>
  Layer.effect(Boat, make(env, options))

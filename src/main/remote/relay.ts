import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { createInterface } from "node:readline"
import {
  Clock,
  Context,
  Duration,
  Effect,
  Equal,
  Exit,
  Fiber,
  FiberHandle,
  Layer,
  Option,
  Queue,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import {
  PRIVATE_NETWORKS,
  type RelayStatus,
  SelfHostedRelayUrl,
  type Settings as SettingsValue,
} from "../../shared/domain.ts"
import { type PersistenceError, persistence } from "../services/errors.ts"
import { Secrets } from "../services/Secrets.ts"
import { Settings } from "../services/Settings.ts"
import { LOOPBACK, RemoteAccess } from "./access.ts"
import { type CloudflaredAsset, installCloudflared, platformAsset } from "./cloudflared.ts"
import { EXPIRED, type Fetch, type Link, RelayError, type RelayLink, relayService } from "./relayService.ts"
import { type AttachmentState, attachToRelay, relayAddress } from "./selfHostedRelay.ts"

const TUNNEL_KEY = "relay.tunnel"
export const CREDENTIAL_SECRET = "relay.credential"
export const CONNECTOR_TOKEN_SECRET = "relay.connectorToken"
export const SELF_HOSTED_TOKEN_SECRET = "relay.selfHosted.token"
const SELF_HOSTED_IDLE_CONNECTIONS = 2
const SELF_HOSTED_TOKEN_MIN_LENGTH = 32

export const DEFAULT_RELAY_SERVICE_URL = "https://relay.hinacode.app"

const FIRST_RETRY_MS = 1000
const LAST_RETRY_MS = 60_000
const HEALTHY_MS = 60_000
const PUBLISH_EVERY = Duration.minutes(10)
const DEVICES_LISTED_FOR = Duration.seconds(5)
const READY_EVERY = Duration.seconds(30)
const READY_TIMEOUT = Duration.seconds(5)
const NOT_READY_BEFORE_RESTART = 6
const QUIC_FAILURES_BEFORE_HTTP2 = 6
const QUIC_FAILURE_WINDOW_MS = 5 * 60_000
const HTTP2_FOR_MS = 24 * 60 * 60_000

const NO_EDGE = "cloudflared has no connection to Cloudflare."
const RESTARTED = "cloudflared had no connection to Cloudflare for 3 minutes, so it was restarted."
export const QUIC_BLOCKED = "QUIC to Cloudflare keeps failing on this network, so cloudflared was restarted on HTTP/2."

const cloudflaredArgs = (http2: boolean) => [
  "tunnel",
  "--no-autoupdate",
  ...(http2 ? ["--protocol", "http2"] : []),
  "--metrics",
  "127.0.0.1:0",
  "run",
]

const originHost = (bindHost: string) => (bindHost === PRIVATE_NETWORKS ? LOOPBACK : bindHost)

export const relayOrigin = ({ bindHost, port }: Pick<SettingsValue["remote"], "bindHost" | "port">) => {
  const host = originHost(bindHost)
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`
}

const selfHostedRelayOrigin = (input: string) => {
  const url = URL.parse(input.trim())
  const bare = url !== null && url.pathname === "/" && url.search === "" && url.hash === "" && url.username === ""
  return bare && url.password === "" ? Schema.decodeUnknownOption(SelfHostedRelayUrl)(url.origin) : Option.none()
}

const attachmentStatus = (attachment: AttachmentState, hostname: string): RelayStatus =>
  attachment.state === "connected"
    ? { state: "connected", hostname }
    : { state: "connecting", hostname, error: attachment.error }

type CloudflaredLine =
  | { readonly type: "connected"; readonly protocol: string | null }
  | { readonly type: "metrics"; readonly address: string }
  | { readonly type: "error"; readonly message: string; readonly quic: boolean }

const METRICS_LINE = /Starting metrics server on (\S+)\/metrics/
const PROTOCOL = /\bprotocol=(\w+)/
const QUIC_FAILURE = /failed to dial to edge with quic|timeout: no recent network activity/

const parseCloudflaredLine = (line: string): CloudflaredLine | null => {
  if (line.includes("Registered tunnel connection")) {
    return { type: "connected", protocol: PROTOCOL.exec(line)?.[1] ?? null }
  }
  const address = METRICS_LINE.exec(line)?.[1]
  if (address !== undefined) return { type: "metrics", address }
  const at = line.indexOf(" ERR ")
  if (at === -1) return null
  return { type: "error", message: line.slice(at + 5).trim(), quic: QUIC_FAILURE.test(line) }
}

export const RelayTunnel = Schema.Struct({
  hostname: Schema.String,
  origin: Schema.String,
  published: Schema.optionalKey(Schema.String),
  http2Since: Schema.optionalKey(Schema.Number),
})
export type RelayTunnel = typeof RelayTunnel.Type

export interface RelayOptions {
  readonly serviceUrl?: string
  readonly fetch?: Fetch
  readonly cloudflared?: string
  readonly cloudflaredDir?: string
  readonly cloudflaredAsset?: CloudflaredAsset
}

export class Relay extends Context.Service<
  Relay,
  {
    readonly setup: (input: {
      readonly onLink: (link: RelayLink) => Effect.Effect<void>
    }) => Effect.Effect<void, RelayError | PersistenceError>
    readonly remove: Effect.Effect<void, RelayError | PersistenceError>
    readonly useSelfHosted: (input: {
      readonly url: string
      readonly token: string
    }) => Effect.Effect<void, RelayError | PersistenceError>
    readonly stopSelfHosted: Effect.Effect<void, PersistenceError>
    readonly status: Effect.Effect<RelayStatus>
    readonly changes: Stream.Stream<RelayStatus>
    readonly serviceUrl: string
    readonly verifyOwnerSignIn: (input: {
      readonly code: string
      readonly codeVerifier: string
    }) => Effect.Effect<{ readonly name: string | null; readonly email: string | null }, RelayError>
    readonly lists: (deviceKey: string) => Effect.Effect<boolean>
    readonly syncDevices: Effect.Effect<void>
    readonly removeDevice: (deviceKey: string) => Effect.Effect<void, PersistenceError>
  }
>()("hinacode/Relay") {}

const StoredTunnel = Schema.fromJsonString(RelayTunnel)

export const storedTunnel = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const find = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Schema.Struct({ value: StoredTunnel }),
    execute: (key) => sql`SELECT value FROM setting WHERE key = ${key}`,
  })
  return Option.getOrNull(Option.map(yield* find(TUNNEL_KEY), ({ value }) => value))
}).pipe(Effect.mapError(persistence("relay.load")))

type ChildEvent =
  | { readonly type: "line"; readonly line: string }
  | { readonly type: "failed"; readonly error: NodeJS.ErrnoException }
  | { readonly type: "closed"; readonly code: number | null; readonly signal: NodeJS.Signals | null }
  | { readonly type: "ready"; readonly ready: boolean }

type Outcome = { readonly type: "missing" } | { readonly type: "exited"; readonly error: string; readonly upMs: number }

const make = ({
  serviceUrl = DEFAULT_RELAY_SERVICE_URL,
  fetch = globalThis.fetch,
  cloudflared = "cloudflared",
  cloudflaredDir,
  cloudflaredAsset = platformAsset(),
}: RelayOptions) =>
  Effect.gen(function* () {
    const service = relayService(fetch, serviceUrl)
    const sql = yield* SqlClient.SqlClient
    const secrets = yield* Secrets
    const settings = yield* Settings
    const access = yield* RemoteAccess
    const lock = yield* Semaphore.make(1)
    const connector = yield* FiberHandle.make()
    const publisher = yield* FiberHandle.make<void, never>()
    const linking = yield* FiberHandle.make<void, RelayError | PersistenceError>()
    const status = yield* SubscriptionRef.make<RelayStatus>({ state: "off" })

    let tunnel = yield* storedTunnel
    let { remote, selfHostedRelay } = yield* settings.get
    const runFork = Effect.runForkWith(yield* Effect.context<never>())

    const publish = (next: RelayStatus) =>
      Effect.gen(function* () {
        if (Equal.equals(yield* SubscriptionRef.get(status), next)) return
        yield* access.report({ relay: next })
        yield* SubscriptionRef.set(status, next)
      })

    const save = (next: RelayTunnel) =>
      Schema.encodeEffect(StoredTunnel)(next).pipe(
        Effect.flatMap(
          (json) => sql`
            INSERT INTO setting (key, value) VALUES (${TUNNEL_KEY}, ${json})
            ON CONFLICT (key) DO UPDATE SET value = excluded.value
          `,
        ),
        Effect.mapError(persistence("relay.save")),
        Effect.andThen(Effect.sync(() => void (tunnel = next))),
      )

    const requireSecret = (name: string, missing: string) =>
      Effect.flatMap(secrets.get(name), (value) =>
        Option.isSome(value) ? Effect.succeed(value.value) : Effect.fail(new RelayError({ message: missing })),
      )

    const putTunnel = (credential: string) =>
      Effect.gen(function* () {
        const origin = relayOrigin(remote)
        const { hostname, connectorToken } = yield* service.putTunnel(credential, origin)
        yield* secrets.set(CONNECTOR_TOKEN_SECRET, connectorToken)
        yield* save({ ...tunnel, hostname, origin })
      })

    const routed = (current: RelayTunnel) =>
      Effect.gen(function* () {
        if (current.origin === relayOrigin(remote)) return
        yield* putTunnel(
          yield* requireSecret(
            CREDENTIAL_SECRET,
            "This machine's relay sign-in is gone, so the tunnel cannot follow the listener. Link this machine again.",
          ),
        )
      })

    const publishPairing = Effect.gen(function* () {
      if (tunnel === null) return
      const { hosts, port, key } = yield* access.pairing
      const pairing = { hosts, port, key }
      const published = createHash("sha256").update(JSON.stringify(pairing)).digest("hex")
      if (published === tunnel.published) return
      const credential = yield* requireSecret(
        CREDENTIAL_SECRET,
        "This machine's relay sign-in is gone, so its pairing cannot be published. Link this machine again.",
      )
      yield* service.publishPairing(credential, pairing)
      yield* save({ ...tunnel, published })
    }).pipe(Effect.catch((failure) => Effect.logWarning("Cannot publish this machine's pairing", failure.message)))

    const republish = Effect.asVoid(FiberHandle.run(publisher, publishPairing))

    const signedInDevices = Effect.gen(function* () {
      if (tunnel === null || selfHostedRelay !== null) return Option.none()
      const credential = yield* secrets.get(CREDENTIAL_SECRET)
      if (Option.isNone(credential)) return Option.none()
      const devices = yield* service.listDevices(credential.value)
      return Option.some(new Set(devices.map(({ key }) => key)))
    })

    const [listedKeys, forgetListedKeys] = yield* Effect.cachedInvalidateWithTTL(
      signedInDevices.pipe(
        Effect.map(Option.getOrElse(() => new Set<string>())),
        Effect.catch((failure) =>
          Effect.as(Effect.logWarning("Cannot list the relay's signed-in devices", failure.message), new Set<string>()),
        ),
      ),
      DEVICES_LISTED_FOR,
    )

    const lists = (deviceKey: string) =>
      Effect.gen(function* () {
        if ((yield* listedKeys).has(deviceKey)) return true
        yield* forgetListedKeys
        return (yield* listedKeys).has(deviceKey)
      })

    const syncDevices = Effect.gen(function* () {
      yield* forgetListedKeys
      const listed = yield* signedInDevices
      if (Option.isNone(listed)) return
      yield* access.dropUnlisted(listed.value)
    }).pipe(Effect.catch((failure) => Effect.logWarning("Cannot sync the relay's signed-in devices", failure.message)))

    const signOutDevice = (deviceKey: string) =>
      Effect.flatMap(requireSecret(CREDENTIAL_SECRET, "This machine's relay sign-in is gone."), (credential) =>
        service.signOutDeviceKey(credential, deviceKey),
      ).pipe(
        Effect.catch((failure) => Effect.logWarning("Cannot sign the device out of the relay", failure.message)),
        Effect.andThen(forgetListedKeys),
      )

    const removeDevice = (deviceKey: string) =>
      Effect.gen(function* () {
        const { devices } = yield* access.devices
        if (devices.some((device) => device.key === deviceKey && device.source === "relay")) {
          yield* signOutDevice(deviceKey)
        }
        yield* access.remove(deviceKey)
      })

    const transportChosenByUser = process.env.TUNNEL_TRANSPORT_PROTOCOL !== undefined
    let quicFailures: ReadonlyArray<number> = []

    const startsOnHttp2 = Effect.map(
      Clock.currentTimeMillis,
      (now) => !transportChosenByUser && tunnel?.http2Since !== undefined && now - tunnel.http2Since < HTTP2_FOR_MS,
    )

    const rememberHttp2 = Effect.gen(function* () {
      quicFailures = []
      if (tunnel === null) return
      yield* save({ ...tunnel, http2Since: yield* Clock.currentTimeMillis })
    }).pipe(Effect.catch((failure) => Effect.logWarning("Cannot remember the HTTP/2 fallback", failure.message)))

    const quicKeepsFailing = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      quicFailures = [...quicFailures.filter((at) => now - at < QUIC_FAILURE_WINDOW_MS), now]
      return quicFailures.length >= QUIC_FAILURES_BEFORE_HTTP2
    })

    const watchReady = (address: string, events: Queue.Queue<ChildEvent>) =>
      Effect.gen(function* () {
        const url = new URL(`http://${address}/ready`)
        for (;;) {
          yield* Effect.sleep(READY_EVERY)
          const response = yield* Effect.tryPromise((signal) => fetch(url, { signal })).pipe(
            Effect.timeout(READY_TIMEOUT),
            Effect.option,
          )
          if (Option.isNone(response)) continue
          const code = response.value.status
          if (code === 200 || code === 503) yield* Queue.offer(events, { type: "ready", ready: code === 200 })
        }
      })

    const runOnce = (binary: string, hostname: string, token: string) =>
      Effect.gen(function* () {
        const events = yield* Queue.unbounded<ChildEvent>()
        const http2 = yield* startsOnHttp2
        const tryingQuic = !http2 && !transportChosenByUser
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const child = spawn(binary, cloudflaredArgs(http2), {
              env: { ...process.env, TUNNEL_TOKEN: token },
              stdio: ["ignore", "ignore", "pipe"],
            })
            createInterface({ input: child.stderr }).on("line", (line) =>
              Queue.offerUnsafe(events, { type: "line", line }),
            )
            child.once("error", (error) => Queue.offerUnsafe(events, { type: "failed", error }))
            child.once("close", (code, signal) => Queue.offerUnsafe(events, { type: "closed", code, signal }))
            return child
          }),
          (child) => Effect.sync(() => child.kill("SIGTERM")),
        )
        const startedAt = yield* Clock.currentTimeMillis
        const upMs = Effect.map(Clock.currentTimeMillis, (now) => now - startedAt)
        let lastError: string | null = null
        let notReady = 0
        for (;;) {
          const event = yield* Queue.take(events)
          if (event.type === "failed") {
            if (event.error.code === "ENOENT") return { type: "missing" } satisfies Outcome
            return { type: "exited", error: `Cannot start cloudflared: ${event.error.message}`, upMs: 0 } as Outcome
          }
          if (event.type === "closed") {
            const exit = event.code === null ? `stopped by ${event.signal}` : `exited with code ${event.code}`
            return { type: "exited", error: lastError ?? `cloudflared ${exit}`, upMs: yield* upMs } as Outcome
          }
          if (event.type === "ready") {
            notReady = event.ready ? 0 : notReady + 1
            if (notReady >= NOT_READY_BEFORE_RESTART) {
              return { type: "exited", error: lastError ?? RESTARTED, upMs: yield* upMs } as Outcome
            }
            yield* publish(
              event.ready
                ? { state: "connected", hostname }
                : { state: "connecting", hostname, error: lastError ?? NO_EDGE },
            )
            continue
          }
          const parsed = parseCloudflaredLine(event.line)
          if (parsed?.type === "connected") {
            if (tryingQuic && parsed.protocol === "http2") yield* rememberHttp2
            yield* publish({ state: "connected", hostname })
          }
          if (parsed?.type === "metrics") yield* Effect.forkScoped(watchReady(parsed.address, events))
          if (parsed?.type === "error") {
            lastError = parsed.message
            if (tryingQuic && parsed.quic && (yield* quicKeepsFailing)) {
              yield* rememberHttp2
              return { type: "exited", error: QUIC_BLOCKED, upMs: yield* upMs } as Outcome
            }
          }
        }
      }).pipe(Effect.scoped)

    const keepConnected = (stored: RelayTunnel) =>
      Effect.gen(function* () {
        const { hostname } = stored
        let binary = cloudflared
        let retryMs = FIRST_RETRY_MS
        for (;;) {
          const outcome: Outcome = yield* Effect.gen(function* () {
            yield* routed(tunnel ?? stored)
            const token = yield* requireSecret(
              CONNECTOR_TOKEN_SECRET,
              "The tunnel's connector token is gone. Link this machine again.",
            )
            const first = yield* runOnce(binary, hostname, token)
            if (first.type !== "missing" || binary !== cloudflared || cloudflaredDir === undefined) return first
            binary = yield* installCloudflared(cloudflaredDir, cloudflaredAsset, (url) => fetch(url, {})).pipe(
              Effect.mapError(
                (failure) => new RelayError({ message: `Cannot install cloudflared: ${failure.message}.` }),
              ),
            )
            return yield* runOnce(binary, hostname, token)
          }).pipe(
            Effect.catch((failure) => Effect.succeed<Outcome>({ type: "exited", error: failure.message, upMs: 0 })),
          )
          const error = outcome.type === "missing" ? `cloudflared is not installed at ${binary}.` : outcome.error
          yield* Effect.logWarning("cloudflared stopped", error)
          yield* publish({ state: "connecting", hostname, error })
          if (outcome.type === "exited" && outcome.upMs >= HEALTHY_MS) retryMs = FIRST_RETRY_MS
          yield* Effect.sleep(Duration.millis(retryMs))
          retryMs = Math.min(retryMs * 2, LAST_RETRY_MS)
        }
      })

    const attachSelfHosted = (url: string, hostname: string) =>
      Effect.gen(function* () {
        const token = yield* requireSecret(
          SELF_HOSTED_TOKEN_SECRET,
          "The token for your own relay is gone. Enter it again in Settings.",
        )
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            attachToRelay(
              {
                url: new URL(url),
                hostId: access.identity.id,
                token,
                origin: { host: originHost(remote.bindHost), port: remote.port },
                idle: SELF_HOSTED_IDLE_CONNECTIONS,
              },
              (attachment) => void runFork(publish(attachmentStatus(attachment, hostname))),
            ),
          ),
          (attachment) => Effect.sync(attachment.close),
        )
        return yield* Effect.never
      }).pipe(
        Effect.scoped,
        Effect.catch((failure) => publish({ state: "connecting", hostname, error: failure.message })),
      )

    const apply = Effect.gen(function* () {
      yield* FiberHandle.clear(connector)
      if (selfHostedRelay !== null) {
        const hostname = relayAddress({ url: new URL(selfHostedRelay), hostId: access.identity.id })
        if (!remote.enabled) return yield* publish({ state: "paused", hostname })
        yield* publish({ state: "connecting", hostname, error: null })
        return yield* FiberHandle.run(connector, attachSelfHosted(selfHostedRelay, hostname))
      }
      if (tunnel === null) return yield* publish({ state: "off" })
      yield* republish
      if (!remote.enabled) return yield* publish({ state: "paused", hostname: tunnel.hostname })
      yield* publish({ state: "connecting", hostname: tunnel.hostname, error: null })
      yield* FiberHandle.run(connector, keepConnected(tunnel))
    })

    const linked = (credential: string) => putTunnel(credential).pipe(Effect.andThen(apply))

    const claimUntilApproved = (link: typeof Link.Type) =>
      Effect.gen(function* () {
        for (;;) {
          yield* Effect.sleep(Duration.seconds(link.interval))
          if ((yield* Clock.currentTimeMillis) >= link.expiresAt) return yield* new RelayError({ message: EXPIRED })
          const credential = yield* service.claim(link.deviceCode)
          if (Option.isNone(credential)) continue
          yield* secrets.set(CREDENTIAL_SECRET, credential.value)
          return yield* lock.withPermit(linked(credential.value))
        }
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isSuccess(exit) ? Effect.void : tunnel === null ? publish({ state: "off" }) : apply,
        ),
      )

    const setup = ({ onLink }: { readonly onLink: (link: RelayLink) => Effect.Effect<void> }) =>
      Effect.gen(function* () {
        yield* FiberHandle.clear(linking)
        const pending = yield* lock.withPermit(
          Effect.gen(function* () {
            const credential = yield* secrets.get(CREDENTIAL_SECRET)
            if (Option.isSome(credential)) return yield* Effect.as(linked(credential.value), null)
            const link = yield* service.createLink(access.identity.id, access.identity.name)
            yield* publish({ state: "linking", url: link.url, userCode: link.userCode })
            yield* onLink({ url: link.url, userCode: link.userCode })
            return yield* FiberHandle.run(linking, claimUntilApproved(link))
          }),
        )
        if (pending !== null) yield* Fiber.join(pending)
      })

    const remove = lock.withPermit(
      Effect.gen(function* () {
        yield* FiberHandle.clear(linking)
        yield* FiberHandle.clear(connector)
        yield* FiberHandle.clear(publisher)
        const credential = yield* secrets.get(CREDENTIAL_SECRET)
        if (Option.isSome(credential)) yield* service.deleteHost(credential.value).pipe(Effect.tapError(() => apply))
        yield* sql`DELETE FROM setting WHERE key = ${TUNNEL_KEY}`.pipe(Effect.mapError(persistence("relay.remove")))
        yield* secrets.clear(CREDENTIAL_SECRET)
        yield* secrets.clear(CONNECTOR_TOKEN_SECRET)
        tunnel = null
        yield* access.dropUnlisted(new Set())
        yield* apply
      }),
    )

    yield* apply
    yield* (yield* settings.changes).pipe(
      Stream.runForEach((next) => {
        const { enabled, bindHost, port } = next.remote
        const sameRemote = enabled === remote.enabled && bindHost === remote.bindHost && port === remote.port
        if (sameRemote && next.selfHostedRelay === selfHostedRelay) return Effect.void
        remote = next.remote
        selfHostedRelay = next.selfHostedRelay
        return lock.withPermit(apply)
      }),
      Effect.forkScoped,
    )
    yield* access.resets.pipe(
      Stream.runForEach(() => lock.withPermit(republish)),
      Effect.forkScoped,
    )
    yield* Stream.drop(Stream.tick(PUBLISH_EVERY), 1).pipe(
      Stream.runForEach(() => Effect.andThen(lock.withPermit(republish), syncDevices)),
      Effect.forkScoped,
    )

    const switchSelfHosted = (url: string | null) =>
      lock.withPermit(
        Effect.gen(function* () {
          selfHostedRelay = url
          yield* settings.set({ selfHostedRelay: url })
          yield* apply
        }),
      )

    const useSelfHosted = ({ url, token }: { readonly url: string; readonly token: string }) =>
      Effect.gen(function* () {
        const origin = selfHostedRelayOrigin(url)
        if (Option.isNone(origin)) {
          return yield* new RelayError({ message: "Enter the relay as https://host or https://host:port." })
        }
        if (token.trim().length < SELF_HOSTED_TOKEN_MIN_LENGTH) {
          return yield* new RelayError({
            message: `The relay token has at least ${SELF_HOSTED_TOKEN_MIN_LENGTH} characters.`,
          })
        }
        yield* secrets.set(SELF_HOSTED_TOKEN_SECRET, token.trim())
        yield* switchSelfHosted(origin.value)
      })

    const stopSelfHosted = Effect.gen(function* () {
      yield* switchSelfHosted(null)
      yield* secrets.clear(SELF_HOSTED_TOKEN_SECRET)
    })

    return Relay.of({
      setup,
      remove,
      useSelfHosted,
      stopSelfHosted,
      status: SubscriptionRef.get(status),
      changes: SubscriptionRef.changes(status),
      serviceUrl,
      verifyOwnerSignIn: ({ code, codeVerifier }) =>
        Effect.flatMap(requireSecret(CREDENTIAL_SECRET, "This machine is not linked to the relay."), (credential) =>
          service.verifyOwnerSignIn(credential, code, codeVerifier),
        ).pipe(
          Effect.mapError((error) =>
            error instanceof RelayError ? error : new RelayError({ message: error.message }),
          ),
        ),
      lists,
      syncDevices,
      removeDevice,
    })
  })

export const layer = (options: RelayOptions = {}) => Layer.effect(Relay, make(options))

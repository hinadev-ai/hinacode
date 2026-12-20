import { Duration, Effect, Option, Predicate, Schema } from "effect"
import { type ArtifactSnapshot, ShareLink } from "../../shared/artifactShare.ts"
import { RelayHostList, RelayMachineList } from "../../shared/relayMachines.ts"

export const EXPIRED = "The sign-in link expired. Link this machine again."
const SIGN_IN_USED = "The sign-in expired or was already used. Sign in again."
const DENIED = "The link was denied in the browser."

const CALL_TIMEOUT = Duration.seconds(30)

export class RelayError extends Schema.TaggedError<RelayError>()("RelayError", { message: Schema.String }) {}

export type Fetch = (input: URL, init: RequestInit) => Promise<Response>

export interface RelayLink {
  readonly url: string
  readonly userCode: string
}

export const Link = Schema.Struct({
  deviceCode: Schema.String,
  userCode: Schema.String,
  url: Schema.String,
  interval: Schema.Number,
  expiresAt: Schema.Number,
})
const Claimed = Schema.Struct({ credential: Schema.String })
const Profile = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  imageUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
const SignedInOwner = Schema.Struct({ name: Schema.NullOr(Schema.String), email: Schema.NullOr(Schema.String) })
const Tunnel = Schema.Struct({ hostname: Schema.String, connectorToken: Schema.String })
const ServiceFailure = Schema.Struct({ error: Schema.String })
const DeviceList = Schema.Struct({ devices: Schema.Array(Schema.Struct({ key: Schema.String, name: Schema.String })) })

const forgotten = () => new RelayError({ message: "The relay service no longer knows this machine. Link it again." })

const refusedDevice = () =>
  new RelayError({
    message: "The relay no longer accepts this device. Log out and sign in again.",
  })

const describe = (cause: unknown) =>
  Predicate.hasProperty(cause, "message") && typeof cause.message === "string" ? cause.message : String(cause)

const failed = (action: string, { status, body }: { status: number; body: unknown }) => {
  const reason = Option.match(Schema.decodeUnknownOption(ServiceFailure)(body), {
    onNone: () => `HTTP ${status}`,
    onSome: ({ error }) => error,
  })
  return new RelayError({ message: `The relay service could not ${action}: ${reason}` })
}

const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
  action: string,
  schema: S,
  answer: { status: number; body: unknown },
) =>
  answer.status >= 200 && answer.status < 300
    ? Schema.decodeUnknownEffect(schema)(answer.body).pipe(
        Effect.mapError(
          () =>
            new RelayError({ message: `The relay service answered in an unexpected shape when asked to ${action}.` }),
        ),
      )
    : Effect.fail(failed(action, answer))

const succeeded = (action: string) => (answer: { status: number; body: unknown }) =>
  answer.status < 300 ? Effect.void : Effect.fail(failed(action, answer))

const linkPath = (userCode: string) => `/v1/links/${encodeURIComponent(userCode)}`

const sharePath = (artifactId: string) => `/v1/shares/${encodeURIComponent(artifactId)}`

export const relayService = (fetch: Fetch, serviceUrl: string) => {
  const call = (action: string, method: string, path: string, options: { body?: unknown; credential?: string }) =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetch(new URL(path, serviceUrl), {
            method,
            headers: {
              "Content-Type": "application/json",
              ...(options.credential !== undefined && { Authorization: `Bearer ${options.credential}` }),
            },
            ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
            signal,
          }),
        catch: (cause) =>
          new RelayError({ message: `Cannot reach the relay service at ${serviceUrl}: ${describe(cause)}.` }),
      })
      const body: unknown = yield* Effect.promise(() => response.json().catch(() => null))
      return { status: response.status, body }
    }).pipe(
      Effect.timeoutOrElse({
        duration: CALL_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new RelayError({
              message: `The relay service at ${serviceUrl} did not answer within ${Duration.toSeconds(CALL_TIMEOUT)} seconds.`,
            }),
          ),
      }),
    )

  const asAccount = (action: string, method: string, path: string, credential: string, body?: unknown) =>
    call(action, method, path, { credential: credential, body }).pipe(
      Effect.flatMap((answer) => (answer.status === 401 ? Effect.fail(refusedDevice()) : Effect.succeed(answer))),
    )

  return {
    createLink: (environmentId: string, name: string) =>
      call("start linking", "POST", "/v1/links", { body: { environmentId, name } }).pipe(
        Effect.flatMap((answer) => decode("start linking", Link, answer)),
      ),
    exchangeSignInCode: (code: string, codeVerifier: string) =>
      call("finish signing in", "POST", "/v1/sign-in-codes/exchange", { body: { code, codeVerifier } }).pipe(
        Effect.flatMap((answer) =>
          answer.status === 410
            ? Effect.fail(new RelayError({ message: SIGN_IN_USED }))
            : decode("finish signing in", Claimed, answer),
        ),
        Effect.map(({ credential }) => credential),
      ),
    profile: (credential: string) =>
      asAccount("read your account", "GET", "/v1/account", credential).pipe(
        Effect.flatMap((answer) => decode("read your account", Profile, answer)),
        Effect.map((profile) => ({ ...profile, imageUrl: profile.imageUrl ?? null })),
      ),
    signOutDevice: (credential: string) =>
      call("sign out this device", "DELETE", "/v1/device", { credential }).pipe(
        Effect.flatMap((answer) => (answer.status === 401 ? Effect.void : succeeded("sign out this device")(answer))),
      ),
    registerDeviceKey: (credential: string, key: string) =>
      asAccount("register this device's key", "PUT", "/v1/device/key", credential, { key }).pipe(
        Effect.flatMap(succeeded("register this device's key")),
      ),
    listDevices: (credential: string) =>
      call("list your signed-in devices", "GET", "/v1/host/devices", { credential }).pipe(
        Effect.flatMap((answer) =>
          answer.status === 401 ? Effect.fail(forgotten()) : decode("list your signed-in devices", DeviceList, answer),
        ),
        Effect.map(({ devices }) => devices),
      ),
    signOutDeviceKey: (credential: string, key: string) =>
      call("sign the device out", "DELETE", `/v1/host/devices/${encodeURIComponent(key)}`, { credential }).pipe(
        Effect.flatMap((answer) => {
          if (answer.status === 401) return Effect.fail(forgotten())
          return answer.status === 404 ? Effect.void : succeeded("sign the device out")(answer)
        }),
      ),
    claim: (deviceCode: string) =>
      call("finish linking", "POST", "/v1/links/claim", { body: { deviceCode } }).pipe(
        Effect.flatMap((answer) => {
          if (answer.status === 202) return Effect.succeedNone
          if (answer.status === 410) return Effect.fail(new RelayError({ message: EXPIRED }))
          if (answer.status === 403) return Effect.fail(new RelayError({ message: DENIED }))
          return Effect.map(decode("finish linking", Claimed, answer), ({ credential }) => Option.some(credential))
        }),
      ),
    verifyOwnerSignIn: (credential: string, code: string, codeVerifier: string) =>
      call("check who signed in", "POST", "/v1/host/sign-in-codes/verify", {
        body: { code, codeVerifier },
        credential,
      }).pipe(
        Effect.flatMap((answer) => {
          if (answer.status === 401) return Effect.fail(forgotten())
          if (answer.status === 410) return Effect.fail(new RelayError({ message: SIGN_IN_USED }))
          return decode("check who signed in", SignedInOwner, answer)
        }),
      ),
    putTunnel: (credential: string, origin: string) =>
      call("route the tunnel", "PUT", "/v1/tunnel", { body: { origin }, credential }).pipe(
        Effect.flatMap((answer) =>
          answer.status === 401 ? Effect.fail(forgotten()) : decode("route the tunnel", Tunnel, answer),
        ),
      ),
    publishPairing: (credential: string, pairing: { hosts: ReadonlyArray<string>; port: number; key: string }) =>
      call("publish this machine's pairing", "PUT", "/v1/host/pairing", { body: pairing, credential }).pipe(
        Effect.flatMap((answer) => {
          if (answer.status === 401) return Effect.fail(forgotten())
          if (answer.status >= 300) return Effect.fail(failed("publish this machine's pairing", answer))
          return Effect.void
        }),
      ),
    machines: (credential: string) =>
      asAccount("list your machines", "GET", "/v1/machines", credential).pipe(
        Effect.flatMap((answer) => decode("list your machines", RelayMachineList, answer)),
      ),
    hosts: (credential: string) =>
      asAccount("list your machines", "GET", "/v1/hosts", credential).pipe(
        Effect.flatMap((answer) => decode("list your machines", RelayHostList, answer)),
        Effect.map(({ hosts }) => hosts),
      ),
    setShown: (credential: string, id: string, enabled: boolean) =>
      asAccount("change the machine", "PATCH", `/v1/hosts/${encodeURIComponent(id)}`, credential, { enabled }).pipe(
        Effect.flatMap(succeeded("change the machine")),
      ),
    removeHost: (credential: string, id: string) =>
      asAccount("remove the machine", "DELETE", `/v1/hosts/${encodeURIComponent(id)}`, credential).pipe(
        Effect.flatMap(succeeded("remove the machine")),
      ),
    shareLink: (credential: string, artifactId: string) =>
      asAccount("read the public link", "GET", sharePath(artifactId), credential).pipe(
        Effect.flatMap((answer) =>
          answer.status === 404 ? Effect.succeed(null) : decode("read the public link", ShareLink, answer),
        ),
      ),
    publishShare: (credential: string, artifactId: string, snapshot: ArtifactSnapshot) =>
      asAccount("publish the link", "PUT", sharePath(artifactId), credential, snapshot).pipe(
        Effect.flatMap((answer) => decode("publish the link", ShareLink, answer)),
      ),
    stopSharing: (credential: string, artifactId: string) =>
      asAccount("stop sharing", "DELETE", sharePath(artifactId), credential).pipe(
        Effect.flatMap(succeeded("stop sharing")),
      ),
    approveLink: (credential: string, userCode: string) =>
      asAccount("approve the link", "POST", linkPath(userCode), credential).pipe(
        Effect.flatMap(succeeded("approve the link")),
      ),
    deleteHost: (credential: string) =>
      call("unlink this machine", "DELETE", "/v1/host", { credential }).pipe(
        Effect.flatMap((answer) =>
          answer.status < 300 || answer.status === 401 || answer.status === 404
            ? Effect.void
            : Effect.fail(failed("unlink this machine", answer)),
        ),
      ),
  }
}

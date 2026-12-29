import { createHash, randomBytes, randomUUID } from "node:crypto"
import {
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  refreshAuthorization,
  registerClient,
  selectClientAuthMethod,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js"
import { OAuthError } from "@modelcontextprotocol/sdk/server/auth/errors.js"
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js"
import { checkResourceAllowed, resourceUrlFromServerUrl } from "@modelcontextprotocol/sdk/shared/auth-utils.js"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import { Duration, Effect, Option, Schema } from "effect"
import type { RemoteServiceProblem } from "../../../shared/domain.ts"
import { checkReachable } from "./guardedFetch.ts"
import { failWith, RemoteServiceError } from "./problem.ts"
import { listenForRedirect, type Redirected } from "./redirectListener.ts"
import { signedInPage } from "./signedInPage.ts"

const REQUEST_TIMEOUT_MS = 20_000
const SIGN_IN_TIMEOUT = Duration.minutes(10)
const CLIENT_NAME = "HinaCode"

export const Authorization = Schema.Struct({
  issuer: Schema.String,
  tokenEndpoint: Schema.String,
  revocationEndpoint: Schema.NullOr(Schema.String),
  authMethods: Schema.Array(Schema.String),
  clientAuthMethod: Schema.NullOr(Schema.String),
  resource: Schema.NullOr(Schema.String),
  clientId: Schema.String,
  clientSecret: Schema.NullOr(Schema.String),
  accessToken: Schema.NullOr(Schema.String),
  refreshToken: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.Number),
  refused: Schema.Boolean,
})
export type Authorization = typeof Authorization.Type

const withTimeout =
  (fetch: FetchLike): FetchLike =>
  (url, init) =>
    fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })

const attempt = <A>(run: () => Promise<A>, problemOf: (error: unknown) => RemoteServiceProblem) =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      error instanceof RemoteServiceError ? error : new RemoteServiceError({ problem: problemOf(error) }),
  })

const REFUSED_CLIENT = new Set(["invalid_client", "unauthorized_client", "invalid_client_metadata"])

const oauthCode = (error: unknown) => (error instanceof OAuthError ? error.errorCode : null)

const isRefusedClient = (code: string | null) => code !== null && REFUSED_CLIENT.has(code)

const sameIssuer = (a: string, b: string) => a.replace(/\/$/, "") === b.replace(/\/$/, "")

const readResourceMetadata = async (service: URL, address: URL | undefined, fetch: FetchLike) => {
  try {
    return await discoverOAuthProtectedResourceMetadata(
      service,
      address === undefined ? {} : { resourceMetadataUrl: address },
      fetch,
    )
  } catch (error) {
    if (address !== undefined || error instanceof RemoteServiceError) throw error
    return undefined
  }
}

const discover = async (service: URL, challenge: Response, fetch: FetchLike) => {
  const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(challenge)
  const resourceMetadata = await readResourceMetadata(service, resourceMetadataUrl, fetch)
  if (
    resourceMetadata !== undefined &&
    !checkResourceAllowed({
      requestedResource: resourceUrlFromServerUrl(service),
      configuredResource: resourceMetadata.resource,
    })
  ) {
    return failWith("untrusted")
  }
  const issuer = resourceMetadata?.authorization_servers?.[0] ?? new URL("/", service).href
  const metadata = await discoverAuthorizationServerMetadata(issuer, { fetchFn: fetch })
  if (metadata === undefined || !metadata.code_challenge_methods_supported?.includes("S256")) {
    return failWith("unsupported")
  }
  if (!sameIssuer(metadata.issuer, issuer)) return failWith("untrusted")
  await checkReachable(service, metadata.authorization_endpoint)
  return {
    metadata,
    resource: resourceMetadata?.resource,
    scope: scope ?? resourceMetadata?.scopes_supported?.join(" "),
  }
}

type SignInOutcome = { readonly code: string } | { readonly problem: RemoteServiceProblem }

const advertised = (metadata: AuthorizationServerMetadata, field: string): unknown => Reflect.get(metadata, field)

const acceptRedirect =
  (state: string, metadata: AuthorizationServerMetadata) =>
  (params: URLSearchParams, language: string | undefined): Redirected<SignInOutcome> | null => {
    if (params.get("state") !== state) return null
    const issuer = params.get("iss")
    const mustNameIssuer = advertised(metadata, "authorization_response_iss_parameter_supported") === true
    const trusted = issuer === null ? !mustNameIssuer : issuer === metadata.issuer
    const refusal = params.get("error")
    const code = params.get("code")
    const problem: RemoteServiceProblem | null = !trusted
      ? "untrusted"
      : refusal === "access_denied"
        ? "denied"
        : isRefusedClient(refusal)
          ? "rejected"
          : refusal !== null || !code
            ? "signInFailed"
            : null
    return problem === null && code
      ? { value: { code }, answer: signedInPage("done", language) }
      : { value: { problem: problem ?? "signInFailed" }, answer: signedInPage("failed", language) }
  }

const withTokens = (authorization: Authorization, tokens: OAuthTokens): Authorization => ({
  ...authorization,
  accessToken: tokens.access_token,
  refreshToken: tokens.refresh_token ?? null,
  // FIXME: the SDK reads "expires_in": null as 0
  expiresAt: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : null,
  refused: false,
})

const IdentityClaims = Schema.fromJsonString(
  Schema.Struct({
    iss: Schema.String,
    sub: Schema.NonEmptyString,
    aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  }),
)

const accountOf = ({ id_token: idToken = "" }: OAuthTokens, issuer: string, clientId: string) => {
  const payload = Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString()
  return Schema.decodeUnknownOption(IdentityClaims)(payload).pipe(
    Option.filter(({ iss, aud }) => iss === issuer && [aud].flat().includes(clientId)),
    Option.match({
      onNone: () => randomUUID(),
      onSome: ({ iss, sub }) =>
        createHash("sha256")
          .update(JSON.stringify([iss, sub]))
          .digest("hex"),
    }),
  )
}

export const signIn = ({
  service,
  challenge,
  guardedFetch,
  openUrl,
}: {
  readonly service: URL
  readonly challenge: Response
  readonly guardedFetch: FetchLike
  readonly openUrl: (url: string) => Effect.Effect<void>
}) =>
  Effect.gen(function* () {
    const fetchFn = withTimeout(guardedFetch)
    const { metadata, resource, scope } = yield* attempt(
      () => discover(service, challenge, fetchFn),
      () => "unsupported",
    )
    if (metadata.registration_endpoint === undefined) return yield* new RemoteServiceError({ problem: "rejected" })
    const state = randomBytes(32).toString("base64url")
    const listener = yield* listenForRedirect(acceptRedirect(state, metadata)).pipe(
      Effect.mapError(() => new RemoteServiceError({ problem: "signInFailed" })),
    )
    const client: OAuthClientInformationMixed = yield* attempt(
      () =>
        registerClient(metadata.issuer, {
          metadata,
          clientMetadata: {
            client_name: CLIENT_NAME,
            redirect_uris: [listener.redirectUri],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          },
          ...(scope !== undefined && { scope }),
          fetchFn,
        }),
      () => "rejected",
    )
    const { authorizationUrl, codeVerifier } = yield* attempt(
      () =>
        startAuthorization(metadata.issuer, {
          metadata,
          clientInformation: client,
          redirectUrl: listener.redirectUri,
          state,
          ...(scope !== undefined && { scope }),
          ...(resource !== undefined && { resource }),
        }),
      () => "unsupported",
    )
    yield* openUrl(authorizationUrl.href)
    const redirected = yield* listener.received.pipe(
      Effect.timeoutOrElse({
        duration: SIGN_IN_TIMEOUT,
        orElse: () => Effect.fail(new RemoteServiceError({ problem: "timedOut" })),
      }),
    )
    if ("problem" in redirected) return yield* new RemoteServiceError({ problem: redirected.problem })
    const tokens = yield* attempt(
      () =>
        exchangeAuthorization(metadata.issuer, {
          metadata,
          clientInformation: client,
          authorizationCode: redirected.code,
          codeVerifier,
          redirectUri: listener.redirectUri,
          ...(resource !== undefined && { resource }),
          fetchFn,
        }),
      (error) => (isRefusedClient(oauthCode(error)) ? "rejected" : "signInFailed"),
    )
    const revocationEndpoint = advertised(metadata, "revocation_endpoint")
    const authorization = withTokens(
      {
        issuer: metadata.issuer,
        tokenEndpoint: metadata.token_endpoint,
        revocationEndpoint: typeof revocationEndpoint === "string" ? revocationEndpoint : null,
        authMethods: metadata.token_endpoint_auth_methods_supported ?? [],
        clientAuthMethod: "token_endpoint_auth_method" in client ? (client.token_endpoint_auth_method ?? null) : null,
        resource: resource ?? null,
        clientId: client.client_id,
        clientSecret: client.client_secret ?? null,
        accessToken: null,
        refreshToken: null,
        expiresAt: null,
        refused: false,
      },
      tokens,
    )
    return { authorization, account: accountOf(tokens, metadata.issuer, client.client_id) }
  }).pipe(Effect.scoped)

const clientOf = ({
  clientId,
  clientSecret,
  clientAuthMethod,
}: Authorization): OAuthClientInformationMixed & { readonly token_endpoint_auth_method?: string } => ({
  client_id: clientId,
  ...(clientSecret !== null && { client_secret: clientSecret }),
  ...(clientAuthMethod !== null && { token_endpoint_auth_method: clientAuthMethod }),
})

const SIGNED_OUT = new Set(["invalid_grant", "invalid_client", "unauthorized_client"])

export const refresh = (authorization: Authorization, refreshToken: string, guardedFetch: FetchLike) =>
  attempt(
    () =>
      refreshAuthorization(authorization.issuer, {
        metadata: {
          issuer: authorization.issuer,
          authorization_endpoint: authorization.tokenEndpoint,
          token_endpoint: authorization.tokenEndpoint,
          response_types_supported: ["code"],
          token_endpoint_auth_methods_supported: [...authorization.authMethods],
        },
        clientInformation: clientOf(authorization),
        refreshToken,
        ...(authorization.resource !== null && { resource: authorization.resource }),
        fetchFn: withTimeout(guardedFetch),
      }),
    (error) => (SIGNED_OUT.has(oauthCode(error) ?? "") ? "needsSignIn" : "unreachable"),
  ).pipe(Effect.map((tokens) => withTokens(authorization, tokens)))

export const revoke = (authorization: Authorization, guardedFetch: FetchLike) =>
  Effect.gen(function* () {
    const { revocationEndpoint, clientId, clientSecret, authMethods } = authorization
    const token = authorization.refreshToken ?? authorization.accessToken
    if (revocationEndpoint === null || token === null) return
    const usesBasic = selectClientAuthMethod(clientOf(authorization), [...authMethods]) === "client_secret_basic"
    const basic = Buffer.from(`${clientId}:${clientSecret ?? ""}`, "latin1")
    const body = new URLSearchParams({ token })
    if (!usesBasic) body.set("client_id", clientId)
    if (!usesBasic && clientSecret !== null) body.set("client_secret", clientSecret)
    const response = yield* attempt(
      () =>
        withTimeout(guardedFetch)(revocationEndpoint, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            ...(usesBasic && { authorization: `Basic ${basic.toString("base64")}` }),
          },
          body: body.toString(),
        }),
      () => "unreachable",
    )
    yield* Effect.promise(async () => response.body?.cancel())
    if (!response.ok) yield* Effect.logWarning("a remote service refused to revoke its token", response.status)
  }).pipe(Effect.catch((error) => Effect.logWarning("could not revoke a remote service's token", error.problem)))

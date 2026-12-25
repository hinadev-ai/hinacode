import { Option, Predicate, Schema } from "effect"
import { Hono, type Context } from "hono"
import { cors } from "hono/cors"
import { CloudflareError, makeCloudflare, type Fetch } from "./cloudflare"
import { linkPage, signedInPage, signInPage } from "./page"
import { withLinkPreview } from "./share-page"
import { type Host, type Link, runStore, type Share } from "./store"

export type { Fetch } from "./cloudflare"

interface Deps {
  verifySession(request: Request, env: Env): Promise<string | null>
  accountProfile(
    userId: string,
    env: Env,
  ): Promise<{ name: string | null; email: string | null; imageUrl: string | null }>
  cloudflare: Fetch
  now(): number
  random(bytes: number): Uint8Array
}

type App = { Bindings: Env }

const LINK_TTL_MS = 10 * 60 * 1000
const SIGN_IN_CODE_TTL_MS = 2 * 60 * 1000
const POLL_INTERVAL_S = 5
const MAX_HOSTS = 5
const DEVICE_LINK_NEEDS_SESSION = "Approve this sign-in on the relay page in your browser."
const SIGN_IN_CODE_GONE = "The sign-in expired or was already used. Sign in again."
const tooManyMachines = (name: string) => `Your account already has ${MAX_HOSTS} machines. Remove one to link ${name}.`
const ALREADY_DECIDED = "This request was already approved or denied."
const SEND_PAIRING =
  "Send hosts (1 to 16 addresses without spaces, slashes, brackets or @), port (1 to 65535) and key (the machine's 32-byte public key as 43 base64url characters)."
const PAIRING_WITH_TOKEN = `Update HinaCode on this machine. The relay no longer stores a token. ${SEND_PAIRING}`

const Label = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64))
const NewLink = Schema.Struct({
  environmentId: Label.check(Schema.isPattern(/^[A-Za-z0-9-]+$/)),
  name: Label,
})
const NewSignIn = Schema.Struct({ name: Label })
const Claim = Schema.Struct({ deviceCode: Schema.String.check(Schema.isMaxLength(128)) })
const NewSignInCode = Schema.Struct({
  redirectUri: Schema.String.check(Schema.isMaxLength(2048)),
  codeChallenge: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)),
  name: Label,
})
const SignInCodeExchange = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(128)),
  codeVerifier: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._~-]{43,128}$/)),
})
const Tunnel = Schema.Struct({ origin: Schema.String.check(Schema.isPattern(/^http:\/\/[^/?#\s]+:\d{1,5}$/)) })
const PublicKey = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/))
const Pairing = Schema.Struct({
  hosts: Schema.NonEmptyArray(
    Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(255), Schema.isPattern(/^[^\s/?#@[\]\\]+$/)),
  ).check(Schema.isMaxLength(16)),
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  key: PublicKey,
})
const DeviceKey = Schema.Struct({ key: PublicKey })
const StoredPairing = Schema.fromJsonString(Pairing)
const HostChange = Schema.Struct({ enabled: Schema.Boolean })

const ARTIFACT_ID = /^[A-Za-z0-9_-]{1,64}$/
const MAX_SHARE_BYTES = 25 * 1024 * 1024
const BASE64_GROWTH = 4 / 3
const MAX_SHARE_BODY_BYTES = Math.ceil(MAX_SHARE_BYTES * BASE64_GROWTH) + 1024 * 1024
const SEND_SNAPSHOT =
  "Send title (1 to 200 characters), entry (one of the file paths) and files (1 to 200 of { path, type, base64 }). Each path is relative, unique, at most 512 characters, with no backslash and no empty, . or .. segment."
const SHARE_TOO_LARGE = "The artifact is larger than 25 MiB. Remove some files and share it again."
const Snapshot = Schema.Struct({
  title: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(200)),
  entry: Schema.String,
  files: Schema.NonEmptyArray(
    Schema.Struct({
      path: Schema.String.check(Schema.isMaxLength(512)),
      type: Schema.String.check(Schema.isMaxLength(200), Schema.isPattern(/^[\w.+-]+\/[\w.+-]+(;[ -~]*)?$/)),
      base64: Schema.String,
    }),
  ).check(Schema.isMaxLength(200)),
  cover: Schema.optionalKey(Schema.String),
})
const MAX_COVER_BYTES = 512 * 1024
const COVER_TYPE = "image/jpeg"
const STATIC_COVER = { url: "https://hinacode.app/og.png", alt: "HinaCode" }
const SHARED_FILE_HEADERS = {
  "Content-Security-Policy": "sandbox allow-scripts",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "no-cache",
}

const isSharePath = (path: string) =>
  !path.includes("\\") && path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")

const decodeBase64 = (base64: string) => {
  try {
    return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
  } catch {
    return null
  }
}

const decodeCover = (base64: string) => {
  const bytes = decodeBase64(base64)
  const isJpeg = bytes?.[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  return bytes && isJpeg && bytes.length <= MAX_COVER_BYTES ? bytes : null
}

const decodeFiles = (snapshot: typeof Snapshot.Type) => {
  const paths = snapshot.files.map((file) => file.path)
  if (!paths.every(isSharePath) || new Set(paths).size !== paths.length || !paths.includes(snapshot.entry)) return null
  const files = []
  for (const { path, type, base64 } of snapshot.files) {
    const bytes = decodeBase64(base64)
    if (!bytes) return null
    files.push({ path, type, bytes })
  }
  return files
}

const decodePath = (segments: string[]) => {
  try {
    return segments.map(decodeURIComponent).join("/")
  } catch {
    return null
  }
}

const deleteObjects = async (bucket: R2Bucket, prefix: string) => {
  for (;;) {
    const listed = await bucket.list({ prefix })
    if (listed.objects.length > 0) await bucket.delete(listed.objects.map((object) => object.key))
    if (!listed.truncated) return
  }
}

export const bearer = (request: Request) => /^Bearer (\S+)$/.exec(request.headers.get("Authorization") ?? "")?.[1]

const toHex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")

const digest = async (value: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))

export const sha256 = async (value: string) => toHex(await digest(value))

const s256Challenge = async (verifier: string) => toBase64Url(await digest(verifier))

const APP_APPROVAL_PATH = "/oauth/signed-in"

const appRedirect = (redirectUri: string) => {
  if (!URL.canParse(redirectUri)) return null
  const url = new URL(redirectUri)
  if (url.search || url.hash) return null
  const loopback = url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port !== ""
  return url.protocol === "hinacode:" || loopback ? url : null
}

const page = (c: Context, html: string) => {
  c.header("Content-Security-Policy", "frame-ancestors 'none'")
  c.header("X-Frame-Options", "DENY")
  return c.html(html)
}

const hostnameOf = (env: Env, host: Pick<Host, "id">) => `${host.id}.${env.TUNNEL_ZONE_NAME}`

const fail = (c: Context, status: 400 | 401 | 403 | 404 | 409 | 410 | 413, error: string) => c.json({ error }, status)

const body = async <A>(c: Context, schema: Schema.Decoder<A>) =>
  Schema.decodeUnknownOption(schema)(await c.req.json().catch(() => undefined))

export const makeApp = (deps: Deps) => {
  const app = new Hono<App>()

  const cloudflare = (env: Env) =>
    makeCloudflare(deps.cloudflare, {
      apiToken: env.CLOUDFLARE_API_TOKEN,
      accountId: env.CLOUDFLARE_ACCOUNT_ID,
      zoneId: env.TUNNEL_ZONE_ID,
    })

  const userOfDevice = async (c: Context<App>) => {
    const credential = bearer(c.req.raw)
    if (!credential) return null
    const credentialHash = await sha256(credential)
    const device = await runStore(c.env.DB, (store) => store.deviceByCredential(credentialHash))
    return Option.getOrNull(device)?.userId ?? null
  }

  const verifyUser = async (c: Context<App>) => (await userOfDevice(c)) ?? deps.verifySession(c.req.raw, c.env)

  const refusesDeviceLink = async (c: Context<App>, link: Link) =>
    link.kind === "device" && !(await deps.verifySession(c.req.raw, c.env))

  const machine = async (c: Context<App>) => {
    const credential = bearer(c.req.raw)
    if (!credential) return Option.none()
    const credentialHash = await sha256(credential)
    return runStore(c.env.DB, (store) => store.hostByCredential(credentialHash))
  }

  const pendingLink = (env: Env, userCode: string) =>
    runStore(env.DB, (store) => store.unexpiredLink({ userCode: userCode, now: deps.now() }))

  const removeHost = async (env: Env, host: Host) => {
    const api = cloudflare(env)
    if (host.dnsRecordId) {
      await api.deleteRecord(host.dnsRecordId)
      await runStore(env.DB, (store) => store.setDnsRecord(host.id, null))
    }
    if (host.tunnelId) await api.deleteTunnel(host.tunnelId)
    await runStore(env.DB, (store) => store.deleteHost(host.id))
  }

  app.use("*", async (c, next) => {
    const url = new URL(c.req.url)
    const onShareHost = url.origin === c.env.SHARE_ORIGIN
    if (onShareHost !== url.pathname.startsWith("/s/")) return c.text("Not found", 404)
    await next()
  })

  app.use("/v1/*", (c, next) =>
    cors({
      origin: c.env.WEB_ORIGINS.split(","),
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
      maxAge: 600,
    })(c, next),
  )

  app.onError((error, c) => {
    if (error instanceof CloudflareError) return c.json({ error: error.message }, 502)
    console.error("relay request failed", error)
    return c.json({ error: "The relay failed. Try again." }, 500)
  })

  const signInDevice = async (c: Context<App>, userId: string, name: string) => {
    const credential = toBase64Url(deps.random(32))
    const device = {
      id: toHex(deps.random(8)),
      userId,
      name,
      credentialHash: await sha256(credential),
      createdAt: deps.now(),
    }
    await runStore(c.env.DB, (store) => store.addDevice(device))
    return c.json({ credential })
  }

  const startLink = async (c: Context<App>, link: Pick<Link, "kind" | "environmentId" | "name">) => {
    const now = deps.now()
    const deviceCode = toBase64Url(deps.random(32))
    const userCode = toBase64Url(deps.random(16))
    const expiresAt = now + LINK_TTL_MS
    const deviceCodeHash = await sha256(deviceCode)
    await runStore(c.env.DB, (store) => store.createLink({ deviceCodeHash, userCode, ...link, expiresAt }, now))
    const url = new URL("/link", c.req.url)
    url.searchParams.set("code", userCode)
    return c.json({ deviceCode, userCode, url: url.href, interval: POLL_INTERVAL_S, expiresAt })
  }

  app.post("/v1/links", async (c) => {
    const input = await body(c, NewLink)
    if (Option.isNone(input)) {
      return fail(c, 400, "Send environmentId (letters, digits and dashes) and name, each 1 to 64 characters.")
    }
    return startLink(c, { kind: "machine", ...input.value })
  })

  app.post("/v1/sign-ins", async (c) => {
    const input = await body(c, NewSignIn)
    if (Option.isNone(input)) return fail(c, 400, "Send name, 1 to 64 characters.")
    return startLink(c, { kind: "device", environmentId: "", name: input.value.name })
  })

  app.get("/link", (c) => page(c, linkPage(c.env.CLERK_PUBLISHABLE_KEY)))

  app.post("/v1/links/claim", async (c) => {
    const input = await body(c, Claim)
    if (Option.isNone(input)) return fail(c, 400, "Send the deviceCode from POST /v1/links.")
    const deviceCodeHash = await sha256(input.value.deviceCode)
    const found = await runStore(c.env.DB, (store) => store.linkByDeviceCode(deviceCodeHash))
    const now = deps.now()
    if (Option.isNone(found) || found.value.expiresAt <= now) {
      await runStore(c.env.DB, (store) => store.deleteLink(deviceCodeHash))
      return fail(c, 410, "The link expired. Start linking again.")
    }
    const { userId, environmentId, name, kind, denied } = found.value
    if (denied) {
      await runStore(c.env.DB, (store) => store.deleteLink(deviceCodeHash))
      return fail(c, 403, "The request was denied in the browser.")
    }
    if (!userId) return c.json({ pending: true }, 202)

    const taken = await runStore(c.env.DB, (store) => store.deleteLink(deviceCodeHash))
    if (!taken) return fail(c, 410, "The link was already used. Start linking again.")

    if (kind === "device") return signInDevice(c, userId, name)
    const credential = toBase64Url(deps.random(32))
    const host = {
      id: toHex(deps.random(8)),
      userId,
      environmentId,
      name,
      credentialHash: await sha256(credential),
      createdAt: now,
    }
    const linked = await runStore(c.env.DB, (store) => store.linkHost(host, MAX_HOSTS))
    if (!linked) return fail(c, 409, tooManyMachines(name))
    return c.json({ credential })
  })

  app.get("/sign-in", (c) => page(c, signInPage(c.env.CLERK_PUBLISHABLE_KEY)))

  app.get("/signed-in", (c) => page(c, signedInPage()))

  const ownMachineRedirect = async (env: Env, userId: string, redirectUri: string) => {
    if (!URL.canParse(redirectUri)) return null
    const url = new URL(redirectUri)
    if (url.protocol !== "https:" || url.port || url.search || url.hash || url.pathname !== APP_APPROVAL_PATH)
      return null
    const hosts = await runStore(env.DB, (store) => store.hostsOfUser(userId))
    const host = hosts.find((candidate) => hostnameOf(env, candidate) === url.hostname)
    return host === undefined ? null : { url, hostId: host.id }
  }

  app.post("/v1/sign-in-codes", async (c) => {
    const userId = await deps.verifySession(c.req.raw, c.env)
    if (!userId) return fail(c, 401, "Sign in first.")
    const input = await body(c, NewSignInCode)
    if (Option.isNone(input)) {
      return fail(c, 400, "Send redirectUri, codeChallenge (43 base64url characters) and name (1 to 64 characters).")
    }
    const appUrl = appRedirect(input.value.redirectUri)
    const target = appUrl
      ? { url: appUrl, hostId: null }
      : await ownMachineRedirect(c.env, userId, input.value.redirectUri)
    if (!target) {
      return fail(
        c,
        400,
        `Send redirectUri as http://127.0.0.1:<port>/<path>, hinacode://<path> or https://<one of your machines>${APP_APPROVAL_PATH}, with no query or fragment.`,
      )
    }
    const redirectUrl = target.url
    const now = deps.now()
    const code = toBase64Url(deps.random(32))
    const signInCode = {
      codeHash: await sha256(code),
      codeChallenge: input.value.codeChallenge,
      userId,
      name: input.value.name,
      expiresAt: now + SIGN_IN_CODE_TTL_MS,
      hostId: target.hostId,
    }
    await runStore(c.env.DB, (store) => store.createSignInCode(signInCode, now))
    redirectUrl.searchParams.set("code", code)
    return c.json({ redirectUrl: redirectUrl.href })
  })

  const takeSignInCode = async (c: Context<App>, input: typeof SignInCodeExchange.Type) => {
    const codeHash = await sha256(input.code)
    const taken = await runStore(c.env.DB, (store) => store.takeSignInCode(codeHash))
    if (Option.isNone(taken) || taken.value.expiresAt <= deps.now()) return null
    return (await s256Challenge(input.codeVerifier)) === taken.value.codeChallenge ? taken.value : null
  }

  app.post("/v1/sign-in-codes/exchange", async (c) => {
    const input = await body(c, SignInCodeExchange)
    if (Option.isNone(input)) return fail(c, 400, "Send code and codeVerifier (43 to 128 characters).")
    const taken = await takeSignInCode(c, input.value)
    if (taken === null || taken.hostId !== null) return fail(c, 410, SIGN_IN_CODE_GONE)
    return signInDevice(c, taken.userId, taken.name)
  })

  app.post("/v1/host/sign-in-codes/verify", async (c) => {
    const host = await machine(c)
    if (Option.isNone(host)) return fail(c, 401, "This machine is not linked.")
    const input = await body(c, SignInCodeExchange)
    if (Option.isNone(input)) return fail(c, 400, "Send code and codeVerifier (43 to 128 characters).")
    const taken = await takeSignInCode(c, input.value)
    if (taken === null || taken.hostId !== host.value.id || taken.userId !== host.value.userId) {
      return fail(c, 410, SIGN_IN_CODE_GONE)
    }
    const { name, email } = await deps.accountProfile(taken.userId, c.env)
    return c.json({ name, email })
  })

  app.get("/v1/links/:userCode", async (c) => {
    if (!(await verifyUser(c))) return fail(c, 401, "Sign in first.")
    const link = await pendingLink(c.env, c.req.param("userCode"))
    if (Option.isNone(link)) {
      return fail(c, 404, "This link expired or does not exist. Start linking again in HinaCode.")
    }
    if (await refusesDeviceLink(c, link.value)) return fail(c, 403, DEVICE_LINK_NEEDS_SESSION)
    return c.json({ kind: link.value.kind, name: link.value.name, environmentId: link.value.environmentId })
  })

  app.post("/v1/links/:userCode", async (c) => {
    const userId = await verifyUser(c)
    if (!userId) return fail(c, 401, "Sign in first.")
    const found = await pendingLink(c.env, c.req.param("userCode"))
    if (Option.isNone(found)) {
      return fail(c, 404, "This link expired or does not exist. Start linking again in HinaCode.")
    }
    const link = found.value
    if (link.userId && link.userId !== userId) return fail(c, 409, "Another account already approved this machine.")
    if (await refusesDeviceLink(c, link)) return fail(c, 403, DEVICE_LINK_NEEDS_SESSION)
    if (link.kind === "machine") {
      const others = await runStore(c.env.DB, (store) => store.countOtherHosts(userId, link.environmentId))
      if (others >= MAX_HOSTS) {
        return fail(c, 409, tooManyMachines(link.name))
      }
    }
    const approved = await runStore(c.env.DB, (store) => store.approveLink(link.deviceCodeHash, userId))
    if (!approved) return fail(c, 409, ALREADY_DECIDED)
    return c.body(null, 204)
  })

  app.delete("/v1/links/:userCode", async (c) => {
    const userId = await verifyUser(c)
    if (!userId) return fail(c, 401, "Sign in first.")
    const found = await pendingLink(c.env, c.req.param("userCode"))
    if (Option.isNone(found)) {
      return fail(c, 404, "This link expired or does not exist. Start linking again in HinaCode.")
    }
    const link = found.value
    if (await refusesDeviceLink(c, link)) return fail(c, 403, DEVICE_LINK_NEEDS_SESSION)
    const denied = await runStore(c.env.DB, (store) => store.denyLink(link.deviceCodeHash))
    return denied ? c.body(null, 204) : fail(c, 409, ALREADY_DECIDED)
  })

  app.put("/v1/tunnel", async (c) => {
    const found = await machine(c)
    if (Option.isNone(found)) return fail(c, 401, "This machine is not linked. Link it again.")
    const host = found.value
    const input = await body(c, Tunnel)
    if (Option.isNone(input)) return fail(c, 400, "Send origin as http://<address>:<port>, with no path.")

    const api = cloudflare(c.env)
    const hostname = hostnameOf(c.env, host)
    const tunnelName = `hinacode-${host.id}`

    const tunnelId = (await api.findTunnel(tunnelName)) ?? (await api.createTunnel(tunnelName))
    if (tunnelId !== host.tunnelId) await runStore(c.env.DB, (store) => store.setTunnel(host.id, tunnelId))
    await api.putIngress(tunnelId, hostname, input.value.origin)

    const target = `${tunnelId}.cfargotunnel.com`
    const record = await api.findCname(hostname)
    const recordId = record?.id ?? (await api.createCname(hostname, target))
    if (record && record.content !== target) await api.updateCname(record.id, hostname, target)
    if (recordId !== host.dnsRecordId) await runStore(c.env.DB, (store) => store.setDnsRecord(host.id, recordId))

    return c.json({ hostname, connectorToken: await api.tunnelToken(tunnelId) })
  })

  app.delete("/v1/host", async (c) => {
    const host = await machine(c)
    if (Option.isNone(host)) return fail(c, 401, "This machine is not linked.")
    await removeHost(c.env, host.value)
    return c.body(null, 204)
  })

  app.put("/v1/host/pairing", async (c) => {
    const host = await machine(c)
    if (Option.isNone(host)) return fail(c, 401, "This machine is not linked. Link it again.")
    const sent = await c.req.json().catch(() => undefined)
    if (Predicate.hasProperty(sent, "token")) return fail(c, 400, PAIRING_WITH_TOKEN)
    const input = Schema.decodeUnknownOption(Pairing)(sent)
    if (Option.isNone(input)) return fail(c, 400, SEND_PAIRING)
    await runStore(c.env.DB, (store) => store.setPairing(host.value.id, JSON.stringify(input.value)))
    return c.body(null, 204)
  })

  app.get("/v1/host/devices", async (c) => {
    const host = await machine(c)
    if (Option.isNone(host)) return fail(c, 401, "This machine is not linked. Link it again.")
    const devices = await runStore(c.env.DB, (store) => store.keyedDevicesOfUser(host.value.userId))
    c.header("Cache-Control", "no-store")
    return c.json({ devices })
  })

  app.delete("/v1/host/devices/:key", async (c) => {
    const host = await machine(c)
    if (Option.isNone(host)) return fail(c, 401, "This machine is not linked. Link it again.")
    const key = c.req.param("key")
    const deleted = await runStore(c.env.DB, (store) => store.deleteDeviceOfUser(host.value.userId, key))
    return deleted ? c.body(null, 204) : fail(c, 404, "No device with this key is signed in to your account.")
  })

  app.get("/v1/machines", async (c) => {
    const userId = await verifyUser(c)
    if (!userId) return fail(c, 401, "Sign in first.")
    const hosts = await runStore(c.env.DB, (store) => store.shownHostsOfUser(userId))
    const machines = hosts.flatMap((host) =>
      Option.match(Schema.decodeUnknownOption(StoredPairing)(host.pairing), {
        onNone: () => [],
        onSome: (pairing) => [
          {
            environmentId: host.environmentId,
            name: host.name,
            pairing: { ...pairing, relay: hostnameOf(c.env, host) },
          },
        ],
      }),
    )
    c.header("Cache-Control", "no-store")
    return c.json({ machines })
  })

  app.get("/v1/hosts", async (c) => {
    const userId = await verifyUser(c)
    if (!userId) return fail(c, 401, "Sign in first.")
    const hosts = await runStore(c.env.DB, (store) => store.hostsOfUser(userId))
    return c.json({
      hosts: hosts.map((host) => ({
        id: host.id,
        environmentId: host.environmentId,
        name: host.name,
        hostname: hostnameOf(c.env, host),
        createdAt: host.createdAt,
        enabled: host.enabled,
        published: host.pairing !== null,
      })),
    })
  })

  app.patch("/v1/hosts/:id", async (c) => {
    const userId = await verifyUser(c)
    if (!userId) return fail(c, 401, "Sign in first.")
    const input = await body(c, HostChange)
    if (Option.isNone(input)) return fail(c, 400, "Send enabled as true or false.")
    const host = { id: c.req.param("id"), userId }
    const changed = await runStore(c.env.DB, (store) => store.setShown(host, input.value.enabled))
    if (!changed) return fail(c, 404, "No machine with this id is linked to your account.")
    return c.body(null, 204)
  })

  app.delete("/v1/hosts/:id", async (c) => {
    const userId = await verifyUser(c)
    if (!userId) return fail(c, 401, "Sign in first.")
    const host = await runStore(c.env.DB, (store) => store.hostOfUser({ id: c.req.param("id"), userId }))
    if (Option.isNone(host)) return fail(c, 404, "No machine with this id is linked to your account.")
    await removeHost(c.env, host.value)
    return c.body(null, 204)
  })

  app.get("/v1/account", async (c) => {
    const userId = await verifyUser(c)
    if (!userId) return fail(c, 401, "Sign in first.")
    return c.json(await deps.accountProfile(userId, c.env))
  })

  app.delete("/v1/device", async (c) => {
    const credential = bearer(c.req.raw)
    if (!credential) return fail(c, 401, "Sign in first.")
    const credentialHash = await sha256(credential)
    const deleted = await runStore(c.env.DB, (store) => store.deleteDeviceByCredential(credentialHash))
    return deleted ? c.body(null, 204) : fail(c, 401, "Sign in first.")
  })

  app.put("/v1/device/key", async (c) => {
    const credential = bearer(c.req.raw)
    if (!credential) return fail(c, 401, "Sign in first.")
    const input = await body(c, DeviceKey)
    if (Option.isNone(input))
      return fail(c, 400, "Send key, the device's 32-byte public key as 43 base64url characters.")
    const credentialHash = await sha256(credential)
    const set = await runStore(c.env.DB, (store) => store.setDeviceKey(credentialHash, input.value.key))
    return set ? c.body(null, 204) : fail(c, 401, "Sign in first.")
  })

  const shareLink = (c: Context<App>, share: Pick<Share, "id" | "updatedAt">) => ({
    url: new URL(`/s/${share.id}/`, c.env.SHARE_ORIGIN).href,
    updatedAt: new Date(share.updatedAt).toISOString(),
  })

  const sharedArtifact = async (c: Context<App>) => {
    const userId = await verifyUser(c)
    if (!userId) return fail(c, 401, "Sign in first.")
    const artifactId = c.req.param("artifactId") ?? ""
    if (!ARTIFACT_ID.test(artifactId)) return fail(c, 400, "Send an artifact id of 1 to 64 letters, digits, _ or -.")
    return { userId, artifactId }
  }

  app.get("/v1/shares/:artifactId", async (c) => {
    const artifact = await sharedArtifact(c)
    if (artifact instanceof Response) return artifact
    const share = await runStore(c.env.DB, (store) => store.shareOfArtifact(artifact))
    if (Option.isNone(share)) return fail(c, 404, "This artifact is not shared.")
    return c.json(shareLink(c, share.value))
  })

  app.put("/v1/shares/:artifactId", async (c) => {
    const artifact = await sharedArtifact(c)
    if (artifact instanceof Response) return artifact
    if (Number(c.req.header("Content-Length") ?? 0) > MAX_SHARE_BODY_BYTES) return fail(c, 413, SHARE_TOO_LARGE)
    const input = await body(c, Snapshot)
    if (Option.isNone(input)) return fail(c, 400, SEND_SNAPSHOT)
    const files = decodeFiles(input.value)
    if (!files) return fail(c, 400, SEND_SNAPSHOT)
    if (files.reduce((total, file) => total + file.bytes.length, 0) > MAX_SHARE_BYTES) {
      return fail(c, 413, SHARE_TOO_LARGE)
    }

    const existing = Option.getOrNull(await runStore(c.env.DB, (store) => store.shareOfArtifact(artifact)))
    const now = deps.now()
    const share = {
      id: existing?.id ?? toBase64Url(deps.random(16)),
      title: input.value.title,
      entry: input.value.entry,
      revision: deps.random(6).reduce((value, byte) => value * 256 + byte, 0),
      updatedAt: now,
    }
    const prefix = `${share.id}/${share.revision}/`
    const coverBytes = input.value.cover === undefined ? null : decodeCover(input.value.cover)
    const cover = coverBytes && { path: `cover-${share.revision}.jpg`, type: COVER_TYPE, bytes: coverBytes }
    try {
      await Promise.all(
        [...files, ...(cover ? [cover] : [])].map((file) =>
          c.env.SHARES.put(prefix + file.path, file.bytes, {
            httpMetadata: { contentType: file.type },
            ...(cover && file.path === share.entry && { customMetadata: { cover: cover.path } }),
          }),
        ),
      )
    } catch (error) {
      await deleteObjects(c.env.SHARES, prefix)
      throw error
    }
    const stored = await runStore(c.env.DB, (store) =>
      existing
        ? store.replaceShare(share, existing.revision)
        : store.createShare({ ...share, ...artifact, createdAt: now }),
    )
    if (!stored) {
      await deleteObjects(c.env.SHARES, prefix)
      return fail(c, 409, "The share changed while this upload ran. Share the artifact again.")
    }
    if (existing) await deleteObjects(c.env.SHARES, `${share.id}/${existing.revision}/`)
    return c.json(shareLink(c, share))
  })

  app.delete("/v1/shares/:artifactId", async (c) => {
    const artifact = await sharedArtifact(c)
    if (artifact instanceof Response) return artifact
    const deleted = await runStore(c.env.DB, (store) => store.deleteShare(artifact))
    if (Option.isSome(deleted)) await deleteObjects(c.env.SHARES, `${deleted.value.id}/`)
    return c.body(null, 204)
  })

  app.get("/s/:id", (c) => c.redirect(`${new URL(c.req.url).pathname}/`, 308))

  app.get("/s/:id/*", async (c) => {
    const [, , id = "", ...segments] = new URL(c.req.url).pathname.split("/")
    const path = decodePath(segments)
    const share = Option.getOrNull(await runStore(c.env.DB, (store) => store.shareById(id)))
    if (!share || path === null) return c.text("Not found", 404)
    const isEntry = path === "" || path === share.entry
    const key = `${share.id}/${share.revision}/${isEntry ? share.entry : path}`
    if (isEntry) {
      const entry = await c.env.SHARES.get(key)
      if (!entry) return c.text("Not found", 404)
      const contentType = entry.httpMetadata?.contentType ?? "application/octet-stream"
      const etag = `"${share.revision}"`
      const headers = { ...SHARED_FILE_HEADERS, "Content-Type": contentType, ETag: etag }
      if (c.req.header("If-None-Match")?.includes(etag)) return new Response(null, { status: 304, headers })
      if (!contentType.startsWith("text/html")) return new Response(entry.body, { headers })
      const { url } = shareLink(c, share)
      const cover = entry.customMetadata?.cover
      const preview = await withLinkPreview(entry.body, {
        title: share.title,
        url,
        cover: cover ? { url: new URL(cover, url).href, alt: share.title } : STATIC_COVER,
      })
      return new Response(preview, { headers })
    }
    const object = await c.env.SHARES.get(key, { onlyIf: c.req.raw.headers })
    if (!object) return c.text("Not found", 404)
    const headers = {
      ...SHARED_FILE_HEADERS,
      "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
      ETag: object.httpEtag,
    }
    return "body" in object ? new Response(object.body, { headers }) : new Response(null, { status: 304, headers })
  })

  app.get("/v1/config", (c) => c.json({ clerkPublishableKey: c.env.CLERK_PUBLISHABLE_KEY }))

  app.post("/v1/devices", async (c) => {
    const userId = await deps.verifySession(c.req.raw, c.env)
    if (!userId) return fail(c, 401, "Sign in first.")
    const input = await body(c, NewSignIn)
    if (Option.isNone(input)) return fail(c, 400, "Send name, 1 to 64 characters.")
    return signInDevice(c, userId, input.value.name)
  })

  app.delete("/v1/devices", async (c) => {
    const userId = await deps.verifySession(c.req.raw, c.env)
    if (!userId) return fail(c, 401, "Sign in first.")
    await runStore(c.env.DB, (store) => store.deleteDevicesOfUser(userId))
    return c.body(null, 204)
  })

  return app
}

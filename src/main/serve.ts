import { copyFile, rename, rm, stat, truncate } from "node:fs/promises"
import { Effect, Schema } from "effect"
import { BindHost } from "../shared/domain.ts"
import { RemoteAccess } from "./remote/access.ts"
import { Relay } from "./remote/relay.ts"
import { EXPIRED, type RelayError, type RelayLink } from "./remote/relayService.ts"
import type { PersistenceError } from "./services/errors.ts"
import { Settings } from "./services/Settings.ts"

export interface ServeConfig {
  readonly bindHost?: string
  readonly port?: number
  readonly resetPairing: boolean
  readonly relay?: "on" | "off"
  readonly selfHostedRelay?: { readonly url: string; readonly token: string }
}

const envFlag = (env: NodeJS.ProcessEnv, name: string): boolean => {
  const value = env[name]
  if (value === undefined || value === "0" || value === "false") return false
  if (value === "1" || value === "true") return true
  throw new Error(`${name} must be 1 or 0`)
}

const portOf = (raw: string, source: string): number => {
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`serve port from ${source} must be an integer between 1 and 65535`)
  }
  return port
}

export const restartCommand = (process: {
  readonly execPath: string
  readonly execArgv: ReadonlyArray<string>
  readonly argv: ReadonlyArray<string>
  readonly env: NodeJS.ProcessEnv
}) => {
  const { HINACODE_SERVE_RESET_PAIRING: _reset, ...env } = process.env
  return {
    file: process.execPath,
    args: [process.execPath, ...process.execArgv, ...process.argv.slice(1).filter((arg) => arg !== "--reset-pairing")],
    env,
  }
}

export const SERVE_LOG_MAX_BYTES = 10 * 1024 * 1024

export const boundServeLog = async (path: string, maxBytes = SERVE_LOG_MAX_BYTES) => {
  const size = await stat(path).then(
    (stats) => stats.size,
    () => 0,
  )
  if (size <= maxBytes) return
  const pending = `${path}.1.tmp`
  await copyFile(path, pending)
    .then(() => rename(pending, `${path}.1`))
    .catch(() => rm(pending, { force: true }))
  await truncate(path, 0)
}

export const autoUpdate = (env: NodeJS.ProcessEnv): boolean =>
  env["HINACODE_SERVE_AUTO_UPDATE"] === undefined || envFlag(env, "HINACODE_SERVE_AUTO_UPDATE")

export interface ServeFlags {
  readonly port?: number | undefined
  readonly host?: string | undefined
  readonly relay?: "on" | "off" | undefined
  readonly resetPairing: boolean
}

const selfHostedRelayFromEnv = (env: NodeJS.ProcessEnv) => {
  const url = env["HINACODE_SERVE_SELF_HOSTED_RELAY"]
  const token = env["HINACODE_SERVE_SELF_HOSTED_RELAY_TOKEN"]
  if (url === undefined && token === undefined) return undefined
  if (url === undefined || token === undefined) {
    throw new Error("HINACODE_SERVE_SELF_HOSTED_RELAY and HINACODE_SERVE_SELF_HOSTED_RELAY_TOKEN go together")
  }
  return { url, token }
}

const relayFromEnv = (env: NodeJS.ProcessEnv) => {
  const relay = env["HINACODE_SERVE_RELAY"]
  if (relay === undefined || relay === "on" || relay === "off") return relay
  throw new Error("HINACODE_SERVE_RELAY must be on or off")
}

export const serveConfig = (flags: ServeFlags, env: NodeJS.ProcessEnv): ServeConfig => {
  const envPort = env["HINACODE_SERVE_PORT"]
  const port =
    flags.port !== undefined
      ? portOf(String(flags.port), "--port")
      : envPort !== undefined
        ? portOf(envPort, "HINACODE_SERVE_PORT")
        : undefined
  const bindHost = flags.host ?? env["HINACODE_SERVE_HOST"]
  if (bindHost !== undefined && bindHost.trim() === "") throw new Error("serve host must not be empty")
  if (bindHost !== undefined && !Schema.is(BindHost)(bindHost)) {
    throw new Error(
      `--host ${bindHost} would listen on every network this machine joins. Pass one address, or private.`,
    )
  }
  const relay = flags.relay ?? relayFromEnv(env)
  const selfHostedRelay = selfHostedRelayFromEnv(env)

  return {
    ...(bindHost !== undefined && { bindHost }),
    ...(port !== undefined && { port }),
    ...(relay !== undefined && { relay }),
    ...(selfHostedRelay !== undefined && { selfHostedRelay }),
    resetPairing: flags.resetPairing || envFlag(env, "HINACODE_SERVE_RESET_PAIRING"),
  }
}

export const applyServeConfig = (config: ServeConfig): Effect.Effect<void, PersistenceError, Settings | RemoteAccess> =>
  Effect.gen(function* () {
    const settings = yield* Settings
    const current = (yield* settings.get).remote
    const bindHost = config.bindHost ?? current.bindHost
    const next = { enabled: true as const, bindHost, port: config.port ?? current.port }
    if (next.enabled !== current.enabled || next.bindHost !== current.bindHost || next.port !== current.port) {
      yield* settings.set({ remote: next })
    }
    if (config.resetPairing) yield* RemoteAccess.use((remote) => remote.resetPairing)
  })

export const applyServeRelay = (
  relay: ServeConfig["relay"],
  onLink: (link: RelayLink) => Effect.Effect<void>,
): Effect.Effect<void, RelayError | PersistenceError, Relay> =>
  Effect.gen(function* () {
    if (relay === undefined) return
    const service = yield* Relay
    if (relay === "off") return yield* service.remove
    if ("hostname" in (yield* service.status)) return
    yield* service.setup({ onLink }).pipe(Effect.retry({ while: (error) => error.message === EXPIRED }))
  })

export const applyServeSelfHostedRelay = (
  selfHostedRelay: ServeConfig["selfHostedRelay"],
): Effect.Effect<void, RelayError | PersistenceError, Relay> =>
  selfHostedRelay === undefined ? Effect.void : Relay.use((relay) => relay.useSelfHosted(selfHostedRelay))

export const browserCommand = (
  url: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): { readonly file: string; readonly args: ReadonlyArray<string> } | null => {
  const parsed = URL.parse(url)
  if (parsed === null || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) return null
  if (env["SSH_CONNECTION"] !== undefined || env["SSH_TTY"] !== undefined) return null
  if (platform === "darwin") return { file: "open", args: [parsed.href] }
  if (platform === "win32") return { file: "rundll32", args: ["url.dll,FileProtocolHandler", parsed.href] }
  return env["DISPLAY"] || env["WAYLAND_DISPLAY"] ? { file: "xdg-open", args: [parsed.href] } : null
}

export const linkInstructions = (url: string) =>
  [
    "Link this machine to your HinaCode account.",
    "Routines with a webhook secret can then be reached from the internet by signed requests.",
    "Open this URL in any browser, on this machine or another:",
    "",
    `  ${url}`,
    "",
    "Waiting for you to approve it…",
    "",
  ].join("\n")

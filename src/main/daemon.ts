import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { isSea } from "node:sea"
import { fileURLToPath } from "node:url"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, Layer, ManagedRuntime, References, Schema } from "effect"
import QRCode from "qrcode"
import packageJson from "../../package.json" with { type: "json" }
import { type RemotePairing, ThreadExport } from "../shared/domain.ts"
import { isAddressNotUpYet, isPortInUse, pairingUrl } from "../shared/remote.ts"
import { makeAppLayer, threadStore } from "./app.ts"
import * as CloudUpdater from "./cloudUpdater.ts"
import { chromiumDir, desktopPid, isAlive } from "./dataDir.ts"
import * as Db from "./db/client.ts"
import { stopLeftovers } from "./leftovers.ts"
import { layer as RemoteAccessLayer, RemoteAccess } from "./remote/access.ts"
import { storedTunnel } from "./remote/relay.ts"
import {
  applyServeRelay,
  applyServeSelfHostedRelay,
  autoUpdate,
  boundServeLog,
  browserCommand,
  linkInstructions,
  restartCommand,
  serveConfig,
  type ServeFlags,
} from "./serve.ts"
import { makeEventsLayer } from "./services/Events.ts"
import { layer as FaviconsLayer } from "./services/Favicons.ts"
import { layer as GitLayer } from "./services/Git.ts"
import { layer as GitHubLayer } from "./services/GitHub.ts"
import { layer as PullRequestsLayer } from "./services/PullRequests.ts"
import { layer as SecretsLayer, noKeyring } from "./services/Secrets.ts"
import { layer as SettingsLayer, Settings } from "./services/Settings.ts"
import { layer as SourceControlLayer } from "./services/SourceControl.ts"
import { layer as ThreadTransferLayer, ThreadTransfer } from "./services/ThreadTransfer.ts"
import { hydratePath } from "./shellPath.ts"

const QUIT_TIMEOUT_MS = 5000
const SERVE_LOG_CHECK_MS = 10 * 60_000
const LISTEN_TIMEOUT_MS = 5000
const WAITING_DEVICE = "A device is waiting for approval. Run hinacode devices approve <code> with the code it shows.\n"

const { version } = packageJson
const packageRoot = isSea() ? undefined : fileURLToPath(new URL("../..", import.meta.url))

const appData = () =>
  process.platform === "darwin"
    ? join(homedir(), "Library", "Application Support")
    : process.platform === "win32"
      ? (process.env["APPDATA"] ?? join(homedir(), "AppData", "Roaming"))
      : (process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"))

const lockDataDir = (dir: string) => {
  const desktop = desktopPid(chromiumDir(dir))
  if (desktop !== undefined) throw new Error(`the HinaCode app (pid ${desktop}) uses ${dir}`)

  const path = join(dir, "daemon.pid")
  for (;;) {
    try {
      writeFileSync(path, String(process.pid), { flag: "wx" })
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      const pid = Number(readFileSync(path, "utf8"))
      // FIXME: `process.execve` keeps the pid, so an updated release already holds the lock
      if (pid === process.pid) break
      if (isAlive(pid)) throw new Error(`another hinacode serve (pid ${pid}) uses ${dir}`, { cause: error })
      rmSync(path, { force: true })
    }
  }
  process.on("exit", () => rmSync(path, { force: true }))
}

const pairingText = async (userData: string, pairing: RemotePairing) => {
  const phoneUrl = pairingUrl(pairing)
  const qr = await QRCode.toString(phoneUrl, { type: "terminal", small: true })
  return [
    `HinaCode cloud ${version}`,
    `data: ${userData}`,
    "",
    "Pair a phone: scan this code in the HinaCode app, or paste the URL.",
    `  ${phoneUrl}`,
    qr,
    ...(pairing.relay === null ? [] : [`Reachable from any network through ${pairing.relay}.`, ""]),
    "Pair a desktop: Settings > Connections > Add environment, with one of:",
    ...pairing.hosts.map((host) => `  ${pairingUrl({ ...pairing, hosts: [host] })}`),
    "The secret in these URLs pairs one device, then the cloud replaces it. Run `hinacode pair` to print a fresh one.",
    "Run `hinacode devices` to see the paired devices, and `hinacode devices remove` to unpair one.",
    "",
  ].join("\n")
}

const openInBrowser = (url: string) => {
  const command = process.stdout.isTTY ? browserCommand(url, process.platform, process.env) : null
  if (command === null) return
  try {
    const browser = spawn(command.file, [...command.args], { detached: true, stdio: "ignore" })
    browser.on("error", () => {})
    browser.unref()
  } catch (cause) {
    console.warn("could not open a browser", cause)
  }
}

const listening = async (runtime: ManagedRuntime.ManagedRuntime<RemoteAccess | Settings, unknown>) => {
  const deadline = Date.now() + LISTEN_TIMEOUT_MS
  for (;;) {
    const status = await runtime.runPromise(RemoteAccess.use((remote) => remote.status))
    if (status.listening) break
    if (status.listenError !== null && isAddressNotUpYet(status.listenError)) break
    if (status.listenError !== null && isPortInUse(status.listenError)) {
      const { port } = (await runtime.runPromise(Settings.use((settings) => settings.get))).remote
      throw new Error(
        `port ${port} is in use, perhaps by the HinaCode desktop's Remote or another cloud. Pick another with --port <n>.`,
      )
    }
    if (status.listenError !== null) throw new Error(`remote listener failed: ${status.listenError}`)
    if (Date.now() > deadline) throw new Error("remote listener did not start in time")
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

const keepServeLogBounded = (path: string) => {
  const check = () => boundServeLog(path).catch((error: unknown) => console.error("serve log rotation failed", error))
  void check()
  setInterval(check, SERVE_LOG_CHECK_MS).unref()
}

const plaintextSecretsWarning = (database: string) =>
  [
    `Warning: secrets are stored as plaintext in ${database}.`,
    "hinacode serve has no OS keyring. Anyone who can read this user's files can read them, including the agents it runs.",
    "",
    "",
  ].join("\n")

export const serve = async (flags: ServeFlags, userData: string) => {
  const config = serveConfig(flags, process.env)
  mkdirSync(userData, { recursive: true, mode: 0o700 })
  lockDataDir(userData)
  process.stdout.write(plaintextSecretsWarning(join(userData, "hinacode.sqlite")))
  const serveLog = process.env["HINACODE_SERVE_LOG"]
  if (serveLog) keepServeLogBounded(serveLog)
  await hydratePath(process.env).ready

  const runtime = ManagedRuntime.make(
    makeAppLayer({
      userData,
      sbxConfigPath: join(appData(), "sbx", "config.json"),
      keyring: noKeyring,
      updates: CloudUpdater.layer({
        current: version,
        packageRoot,
        registry: process.env["npm_config_registry"] || "https://registry.npmjs.org",
        autoInstall: autoUpdate(process.env),
        restart: () =>
          stop(() => {
            const { file, args, env } = restartCommand(process)
            process.execve!(file, args, env)
          }),
      }),
      toWindows: (event) => {
        if (event.type === "remote.devices.changed" && event.reason === "waiting") process.stdout.write(WAITING_DEVICE)
      },
      serve: config,
    }),
  )
  let stopping = false
  const stop = (then: () => void) => {
    if (stopping) return
    stopping = true
    const disposal = runtime.dispose().catch((cause: unknown) => console.error("runtime dispose failed", cause))
    const timeout = new Promise((resolve) => setTimeout(resolve, QUIT_TIMEOUT_MS))
    void Promise.race([disposal, timeout]).then(then)
  }
  const quit = () =>
    stop(() => {
      void stopLeftovers(userData)
        .catch((cause: unknown) => console.error("could not stop what the agents left running", cause))
        .then(() => process.exit(0))
    })
  process.on("SIGINT", quit)
  process.on("SIGTERM", quit)
  await runtime.runPromise(Effect.void)
  await listening(runtime)
  try {
    let linking = false
    await runtime.runPromise(
      applyServeRelay(config.relay, ({ url }) =>
        Effect.sync(() => {
          linking = true
          process.stdout.write(linkInstructions(url))
          openInBrowser(url)
        }),
      ),
    )
    if (linking) process.stdout.write("Linked.\n")
    await runtime.runPromise(applyServeSelfHostedRelay(config.selfHostedRelay))
  } catch (error) {
    await runtime.dispose()
    throw error
  }
  const pairing = await runtime.runPromise(RemoteAccess.use((remote) => remote.pairing))
  process.stdout.write(await pairingText(userData, pairing))
}

export const pair = async (userData: string) => {
  const database = join(userData, "hinacode.sqlite")
  const noCloud = () => {
    process.stderr.write(`No cloud in ${userData} yet. Start one with \`hinacode serve\`.\n`)
    process.exitCode = 1
  }
  if (!existsSync(database)) return noCloud()
  const runtime = ManagedRuntime.make(
    RemoteAccessLayer.pipe(
      Layer.provideMerge(Layer.mergeAll(SettingsLayer(userData), SecretsLayer)),
      Layer.provideMerge(
        Layer.mergeAll(
          Db.layer(database),
          noKeyring,
          makeEventsLayer(() => {}),
        ),
      ),
      Layer.provide(Layer.succeed(References.MinimumLogLevel, "Warn")),
    ),
  )
  try {
    const { remote } = await runtime.runPromise(Settings.use((settings) => settings.get))
    if (!remote.enabled) return noCloud()
    const pairing = await runtime.runPromise(RemoteAccess.use((access) => access.pairing))
    const tunnel = await runtime.runPromise(storedTunnel)
    process.stdout.write(await pairingText(userData, { ...pairing, relay: tunnel?.hostname ?? null }))
  } finally {
    await runtime.dispose()
  }
}

export const exportThreads = async (userData: string) => {
  const database = join(userData, "hinacode.sqlite")
  if (!existsSync(database)) throw new Error(`there is no cloud in ${userData}`)
  lockDataDir(userData)
  const runtime = ManagedRuntime.make(
    ThreadTransferLayer.pipe(
      Layer.provideMerge(PullRequestsLayer),
      Layer.provideMerge(threadStore(userData, SettingsLayer(userData))),
      Layer.provideMerge(SourceControlLayer),
      Layer.provideMerge(Layer.mergeAll(GitLayer, GitHubLayer, FaviconsLayer, Db.layer(database), noKeyring)),
      Layer.provideMerge(makeEventsLayer(() => {})),
      Layer.provide(NodeServices.layer),
      Layer.provide(Layer.succeed(References.MinimumLogLevel, "Error")),
    ),
  )
  try {
    const threads = await runtime.runPromise(ThreadTransfer.use((transfer) => transfer.exportAll))
    const json = JSON.stringify(Schema.encodeSync(Schema.Array(ThreadExport))(threads))
    await new Promise<void>((resolve, reject) =>
      process.stdout.write(json, (error) => (error ? reject(error) : resolve())),
    )
  } finally {
    await runtime.dispose()
  }
}

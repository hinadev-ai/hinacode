import { type ChildProcess, execFile, execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { type AddressInfo, createServer as createTcpServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { DatabaseSync } from "node:sqlite"
import { promisify } from "node:util"
import { preview } from "vite"
import { remoteClient } from "../../../../src/main/remote/testing.ts"
import { encodeKey, generateKeyPair } from "../../../../src/shared/noise.ts"
import type { RelayMachine } from "../../../../src/shared/relayMachines.ts"
import { type PairingTarget, parsePairingUrl } from "../../../../src/shared/remote.ts"

export const repoRoot = resolve(import.meta.dirname, "../../../..")
export const webBuildDir = join(repoRoot, "out/web")

const execFileAsync = promisify(execFile)

export const freePort = () =>
  new Promise<number>((done, fail) => {
    const server = createTcpServer()
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo
      server.close(() => done(port))
    })
    server.once("error", fail)
  })

export interface Machine {
  readonly name: string
  readonly userData: string
  readonly environmentId: string
  readonly pairing: PairingTarget
  readonly start: () => Promise<void>
  readonly stop: () => Promise<void>
}

const serveEnv = (userData: string) => ({
  ...process.env,
  HINACODE_USER_DATA: userData,
  HINACODE_SERVE_RELAY: undefined,
  HINACODE_SERVE_HOST: undefined,
  HINACODE_SERVE_AUTO_UPDATE: "0",
  HINACODE_SKIP_AGENT_UPDATES: "1",
  HINACODE_MOCK_AGENTS: "markdown",
})

const spawnServe = async (userData: string, port: number) => {
  const child = spawn(process.execPath, ["bin/hinacode.mjs", "serve", "--port", String(port), "--host", "127.0.0.1"], {
    cwd: repoRoot,
    env: serveEnv(userData),
    stdio: ["ignore", "pipe", "pipe"],
  })
  const output: Array<string> = []
  const booted = new Promise<void>((done, fail) => {
    const read = (line: string) => {
      output.push(line)
      if (line.includes("hinacode pair")) done()
    }
    if (child.stdout) createInterface({ input: child.stdout }).on("line", read)
    if (child.stderr) createInterface({ input: child.stderr }).on("line", read)
    child.once("exit", (code) => fail(new Error(`hinacode serve exited with ${code}:\n${output.join("\n")}`)))
  })
  await booted
  return { child, pairing: await readPairing(userData) }
}

const readPairing = async (userData: string) => {
  const { stdout } = await execFileAsync(process.execPath, ["bin/hinacode.mjs", "pair"], {
    cwd: repoRoot,
    env: serveEnv(userData),
  })
  const target = stdout
    .split("\n")
    .map(parsePairingUrl)
    .find((line) => line !== null)
  if (target === undefined) throw new Error(`hinacode pair printed no pairing URL:\n${stdout}`)
  return target
}

const stopServe = async (child: ChildProcess) => {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, "exit")
  child.kill("SIGTERM")
  await exited
}

const readEnvironmentId = (userData: string) => {
  const db = new DatabaseSync(join(userData, "hinacode.sqlite"), { readOnly: true })
  try {
    const row = db.prepare("SELECT value FROM setting WHERE key = 'environment.id'").get()
    if (typeof row?.["value"] !== "string") throw new Error("the machine has no environment id")
    return row["value"]
  } finally {
    db.close()
  }
}

export const startMachine = async (name: string): Promise<Machine> => {
  const userData = mkdtempSync(join(tmpdir(), "hinacode-web-e2e-"))
  const routines = { bindHost: "127.0.0.1", port: await freePort() }
  writeFileSync(join(userData, "settings.json"), JSON.stringify({ routines }))
  const port = await freePort()
  let current = await spawnServe(userData, port)
  const running = () => current.child.exitCode === null && current.child.signalCode === null
  return {
    name,
    userData,
    environmentId: readEnvironmentId(userData),
    pairing: current.pairing,
    start: async () => {
      if (!running()) current = await spawnServe(userData, port)
    },
    stop: () => stopServe(current.child),
  }
}

export interface TrustedBrowser {
  readonly deviceKey: string
  readonly hostKeys: Readonly<Record<string, string>>
}

export const enrollBrowser = async (machine: Machine): Promise<TrustedBrowser> => {
  const { port, key, secret } = machine.pairing
  if (secret === null) throw new Error("hinacode serve printed a pairing URL without a secret")
  const device = generateKeyPair()
  const client = remoteClient(port, key, { device })
  await client.hello({ name: "Web E2E browser", secret })
  await client.ready()
  client.socket.close()
  return { deviceKey: encodeKey(device.secretKey), hostKeys: { [machine.environmentId]: key } }
}

export const approveDevice = (machine: Machine, code: string) =>
  execFileSync(process.execPath, ["bin/hinacode.mjs", "devices", "approve", code], {
    cwd: repoRoot,
    env: serveEnv(machine.userData),
  })

export const closeMachine = async (machine: Machine) => {
  await machine.stop()
  rmSync(machine.userData, { recursive: true, force: true })
}

export const createRepo = (path: string) => {
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, "README.md"), "# web e2e\n")
  execFileSync("git", ["init", "-q", "-b", "main", path])
  execFileSync("git", ["-C", path, "add", "README.md"])
  execFileSync("git", [
    "-C",
    path,
    "-c",
    "user.email=e2e@hinacode",
    "-c",
    "user.name=e2e",
    "commit",
    "-q",
    "-m",
    "init",
  ])
  return path
}

export interface Relay {
  readonly url: string
  readonly deviceName: (credential: string) => string | undefined
  readonly signOutEveryDevice: () => void
  readonly close: () => Promise<void>
}

export const CLERK_HOST = "clerk.web-e2e.test"
export const CLERK_SESSION_TOKEN = "web-e2e-clerk-session"
const CLERK_PUBLISHABLE_KEY = `pk_live_${Buffer.from(`${CLERK_HOST}$`).toString("base64")}`

const json = (response: ServerResponse, status: number, body?: unknown) => {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(body === undefined ? undefined : JSON.stringify(body))
}

const readJson = async (request: IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Array<Buffer> = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return JSON.parse(Buffer.concat(chunks).toString() || "{}") as Record<string, unknown>
}

const bearer = (request: IncomingMessage) => /^Bearer (\S+)$/.exec(request.headers.authorization ?? "")?.[1]

export const startRelay = async (machines: ReadonlyArray<RelayMachine>): Promise<Relay> => {
  const devices = new Map<string, string>()
  const signedIn = (request: IncomingMessage) => devices.has(bearer(request) ?? "")

  const server = createServer(async (request, response) => {
    response.setHeader("access-control-allow-origin", request.headers.origin ?? "*")
    response.setHeader("access-control-allow-headers", "authorization, content-type")
    response.setHeader("access-control-allow-methods", "GET, POST, PATCH, DELETE")
    response.setHeader("vary", "origin")
    if (request.method === "OPTIONS") return void response.writeHead(204).end()
    const url = new URL(request.url ?? "/", "http://relay")
    const route = `${request.method} ${url.pathname}`

    if (route === "GET /v1/config") return json(response, 200, { clerkPublishableKey: CLERK_PUBLISHABLE_KEY })
    if (route === "POST /v1/devices") {
      if (bearer(request) !== CLERK_SESSION_TOKEN) return json(response, 401, { error: "Sign in first." })
      const { name } = await readJson(request)
      const credential = randomBytes(16).toString("hex")
      devices.set(credential, String(name))
      return json(response, 200, { credential })
    }
    if (!signedIn(request)) return json(response, 401, { error: "Sign in first." })
    if (route === "GET /v1/machines") return json(response, 200, { machines })
    if (route === "GET /v1/account") return json(response, 200, { name: "Web E2E", email: "web-e2e@hinacode.test" })
    if (route === "DELETE /v1/device") {
      devices.delete(bearer(request) ?? "")
      return void response.writeHead(204).end()
    }
    json(response, 404, { error: "not found" })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    deviceName: (credential) => devices.get(credential),
    signOutEveryDevice: () => devices.clear(),
    close: () => new Promise((done) => server.close(() => done())),
  }
}

export const relayListing = (machine: Machine): RelayMachine => ({
  environmentId: machine.environmentId,
  name: machine.name,
  pairing: { ...machine.pairing, relay: "web-e2e.relay.invalid" },
})

export const serveWebApp = async () => {
  const server = await preview({
    configFile: join(repoRoot, "apps/web/vite.config.ts"),
    logLevel: "warn",
    build: { outDir: webBuildDir },
    preview: { host: "127.0.0.1", port: await freePort(), strictPort: true },
  })
  const url = server.resolvedUrls?.local[0]
  if (url === undefined) throw new Error("the web app preview server has no URL")
  return { url, close: () => server.close() }
}

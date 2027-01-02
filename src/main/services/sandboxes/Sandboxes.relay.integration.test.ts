import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { Duration, Effect, Fiber, Layer, ManagedRuntime, Schedule, Stream } from "effect"
import { afterEach, describe, expect, it, vi } from "vitest"
import { unlistedModel } from "../../../shared/agent.ts"
import type { BoatMachineCreate } from "../../../shared/domain.ts"
import { encodeKey, generateKeyPair } from "../../../shared/noise.ts"
import { pairingUrl, parsePairingUrl } from "../../../shared/remote.ts"
import { ClaudeProvider } from "../../agents/claude/index.ts"
import { CodexProvider } from "../../agents/codex/index.ts"
import { AntigravityProvider } from "../../agents/antigravity/index.ts"
import { MagpieProvider } from "../../agents/magpie/index.ts"
import { MuseProvider } from "../../agents/muse/index.ts"
import { OpencodeProvider } from "../../agents/opencode/index.ts"
import { PiProvider } from "../../agents/pi/index.ts"
import { SakanaProvider } from "../../agents/sakana/index.ts"
import { GrokProvider } from "../../agents/grok/index.ts"
import type { AgentProvider } from "../../agents/provider.ts"
import * as Db from "../../db/client.ts"
import * as RemoteAccess from "../../remote/access.ts"
import { remoteClient, unusedLoopbackPort } from "../../remote/testing.ts"
import { applyServeConfig, applyServeRelay } from "../../serve.ts"
import { makeTestAppLayer } from "../../testing.ts"
import * as Environments from "../Environments.ts"
import { makeEventsLayer } from "../Events.ts"
import * as RelayAccount from "../RelayAccount.ts"
import * as Secrets from "../Secrets.ts"
import * as Settings from "../Settings.ts"
import { layer as boatLayer } from "../boat/Boat.ts"
import { API_KEY, withFake } from "../boat/testing.ts"
import { Projects } from "../Projects.ts"
import { GitHub } from "../GitHub.ts"
import { SourceControl } from "../SourceControl.ts"
import { ThreadTransfer } from "../ThreadTransfer.ts"
import { layer as recordsLayer } from "./records.ts"
import { layer as keeperLayer } from "./SandboxKeeper.ts"
import { Sandboxes, layer as sandboxesLayer } from "./Sandboxes.ts"

vi.mock("electron", () => ({
  Notification: EventTarget,
  app: { getPath: () => "", focus: () => {} },
  ipcMain: { handle: () => {} },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: { showItemInFolder: () => undefined },
  safeStorage: { isEncryptionAvailable: () => false },
}))

const provider = (id: AgentProvider["id"]): AgentProvider => ({
  id,
  listModels: Effect.succeed([unlistedModel(`${id}-model`, id)]),
  account: () => Effect.succeed({ type: "signedOut" }),
  planLimits: () => Effect.succeed(null),
  usage: () => Effect.succeed(null),
  listCommands: () => Effect.succeed([]),
  runTurn: () => Stream.empty,
  steer: () => Effect.succeed(true),
  interrupt: () => Effect.void,
  respondApproval: () => Effect.succeed(false),
  respondQuestion: () => Effect.succeed(true),
  setAccessMode: () => Effect.void,
})

const providers = Layer.mergeAll(
  Layer.succeed(ClaudeProvider, provider("claude")),
  Layer.succeed(CodexProvider, provider("codex")),
  Layer.succeed(MuseProvider, provider("muse")),
  Layer.succeed(OpencodeProvider, provider("opencode")),
  Layer.succeed(MagpieProvider, provider("magpie")),
  Layer.succeed(PiProvider, provider("pi")),
  Layer.succeed(AntigravityProvider, provider("antigravity")),
  Layer.succeed(SakanaProvider, provider("sakana")),
  Layer.succeed(GrokProvider, provider("grok")),
)

const createSpec: BoatMachineCreate = {
  name: "boat-api",
  type: "small",
  from: "",
  environment: "base",
  autoStopHours: 2,
  noEnv: false,
  snapshots: true,
  monitoring: true,
  setupScript: "",
}

const readJson = (request: IncomingMessage) =>
  new Promise<Record<string, unknown>>((resolve, reject) => {
    const chunks: Array<Buffer> = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8")
      resolve(raw === "" ? {} : (JSON.parse(raw) as Record<string, unknown>))
    })
    request.on("error", reject)
  })

const startRelayServer = async () => {
  const deviceCredential = "device-alice"
  const deviceKeys = new Map<string, string>()
  const pairingPublished = Promise.withResolvers<void>()
  const links = new Map<
    string,
    { deviceCode: string; userCode: string; environmentId: string; name: string; approved: boolean }
  >()
  const hosts = new Map<
    string,
    {
      id: string
      environmentId: string
      name: string
      credential: string
      hostname: string
      pairing: { hosts: ReadonlyArray<string>; port: number; key: string } | null
    }
  >()
  let seq = 0

  const server: Server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1")
    const auth = request.headers.authorization?.replace(/^Bearer /, "")
    const send = (status: number, payload?: unknown) => {
      response.writeHead(status, payload === undefined ? undefined : { "Content-Type": "application/json" })
      response.end(payload === undefined ? undefined : JSON.stringify(payload))
    }

    if (request.method === "POST" && url.pathname === "/v1/links") {
      const body = await readJson(request)
      const id = ++seq
      const deviceCode = `dev-code-${id}`
      const userCode = `user-code-${id}`
      links.set(deviceCode, {
        deviceCode,
        userCode,
        environmentId: String(body["environmentId"]),
        name: String(body["name"]),
        approved: false,
      })
      return send(200, {
        deviceCode,
        userCode,
        url: `${baseUrl}/link?code=${userCode}`,
        interval: 0.1,
        expiresAt: Date.UTC(2099, 0, 1),
      })
    }

    if (request.method === "POST" && url.pathname === "/v1/links/claim") {
      const body = await readJson(request)
      const link = links.get(String(body["deviceCode"]))
      if (link === undefined) return send(410, { error: "expired" })
      if (!link.approved) return send(202, { pending: true })
      links.delete(link.deviceCode)
      const hostId = `host${++seq}`
      const credential = `host-cred-${seq}`
      hosts.set(credential, {
        id: hostId,
        environmentId: link.environmentId,
        name: link.name,
        credential,
        hostname: `${hostId}.relay.test`,
        pairing: null,
      })
      return send(200, { credential })
    }

    const approveMatch = url.pathname.match(/^\/v1\/links\/([^/]+)$/)
    if (request.method === "POST" && approveMatch !== null) {
      if (auth !== deviceCredential) return send(401, { error: "unauthorized" })
      const userCode = decodeURIComponent(approveMatch[1]!)
      const link = [...links.values()].find((candidate) => candidate.userCode === userCode)
      if (link === undefined) return send(404, { error: "not found" })
      link.approved = true
      return send(204)
    }

    if (request.method === "PUT" && url.pathname === "/v1/tunnel") {
      const host = auth === undefined ? undefined : hosts.get(auth)
      if (host === undefined) return send(401, { error: "unauthorized" })
      return send(200, { hostname: host.hostname, connectorToken: `connector-${host.id}` })
    }

    if (request.method === "PUT" && url.pathname === "/v1/host/pairing") {
      const host = auth === undefined ? undefined : hosts.get(auth)
      if (host === undefined) return send(401, { error: "unauthorized" })
      const body = await readJson(request)
      host.pairing = {
        hosts: body["hosts"] as ReadonlyArray<string>,
        port: Number(body["port"]),
        key: String(body["key"]),
      }
      pairingPublished.resolve()
      return send(204)
    }

    if (request.method === "PUT" && url.pathname === "/v1/device/key") {
      if (auth !== deviceCredential) return send(401, { error: "unauthorized" })
      const body = await readJson(request)
      deviceKeys.set(String(body["key"]), "device")
      return send(204)
    }

    if (request.method === "GET" && url.pathname === "/v1/host/devices") {
      const host = auth === undefined ? undefined : hosts.get(auth)
      if (host === undefined) return send(401, { error: "unauthorized" })
      return send(200, {
        devices: [...deviceKeys.entries()].map(([key, name]) => ({ key, name })),
      })
    }

    if (request.method === "GET" && url.pathname === "/v1/machines") {
      if (auth !== deviceCredential) return send(401, { error: "unauthorized" })
      return send(200, {
        machines: [...hosts.values()]
          .filter((host) => host.pairing !== null)
          .map((host) => ({
            environmentId: host.environmentId,
            name: host.name,
            pairing: { ...host.pairing!, relay: host.hostname },
          })),
      })
    }

    if (request.method === "GET" && url.pathname === "/v1/account") {
      if (auth !== deviceCredential) return send(401, { error: "unauthorized" })
      return send(200, { name: "Alice", email: "alice@example.com", imageUrl: null })
    }

    send(404, { error: "not found" })
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`
  return {
    baseUrl,
    deviceCredential,
    pairingPublished: pairingPublished.promise,
    registerDeviceKey: (key: string, name: string) => void deviceKeys.set(key, name),
    machines: async () => {
      const answer = await fetch(`${baseUrl}/v1/machines`, {
        headers: { Authorization: `Bearer ${deviceCredential}` },
      })
      return (await answer.json()) as {
        machines: Array<{
          environmentId: string
          name: string
          pairing: { hosts: Array<string>; port: number; key: string; relay: string }
        }>
      }
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

const makeFakeCloudflared = (dir: string) => {
  const binary = join(dir, "fake-cloudflared")
  writeFileSync(
    binary,
    `#!/bin/sh
echo "INF Registered tunnel connection connIndex=0 protocol=http2" >&2
trap 'exit 0' TERM INT
while true; do sleep 1; done
`,
  )
  chmodSync(binary, 0o755)
  return binary
}

const dirs: Array<string> = []
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("Sandboxes relay integration", () => {
  it("links a boat sandbox to the relay so mobile and another machine discover and connect to it without a code", async () => {
    const relayServer = await startRelayServer()
    const sandboxDir = tempDir("hinacode-boat-sandbox-")
    const desktopDir = tempDir("hinacode-boat-desktop-")
    const sandboxPort = await unusedLoopbackPort()
    const fakeCloudflared = makeFakeCloudflared(sandboxDir)
    const previousMachineName = process.env["HINACODE_MACHINE_NAME"]
    process.env["HINACODE_MACHINE_NAME"] = "boat-api"

    const sandboxRuntime = ManagedRuntime.make(
      makeTestAppLayer(join(sandboxDir, "hinacode.sqlite"), {
        providers,
        events: makeEventsLayer(() => {}),
        relay: { serviceUrl: relayServer.baseUrl, cloudflared: fakeCloudflared },
      }),
    )

    try {
      await sandboxRuntime.runPromise(
        applyServeConfig({ bindHost: "127.0.0.1", port: sandboxPort, resetPairing: false }),
      )
      await sandboxRuntime.runPromise(
        RemoteAccess.RemoteAccess.use((access) => access.status).pipe(
          Effect.repeat({
            schedule: Schedule.spaced(Duration.millis(25)),
            until: (status) => status.listening,
          }),
          Effect.timeout(Duration.seconds(5)),
        ),
      )

      const sandboxIdentity = await sandboxRuntime.runPromise(
        RemoteAccess.RemoteAccess.use((access) => Effect.succeed(access.identity)),
      )
      const sandboxPairing = await sandboxRuntime.runPromise(RemoteAccess.RemoteAccess.use((access) => access.pairing))
      const relayFiber = await sandboxRuntime.runPromise(Effect.forkDetach(applyServeRelay("on", () => Effect.void)))

      const desktopCore = Environments.layer.pipe(
        Layer.provideMerge(RemoteAccess.layer),
        Layer.provideMerge(Secrets.layer),
        Layer.provideMerge(Settings.layer(desktopDir)),
        Layer.provideMerge(makeEventsLayer(() => {})),
        Layer.provideMerge(Db.layer(join(desktopDir, "hinacode.sqlite"))),
        Layer.provide(Layer.mergeAll(NodeServices.layer, Secrets.noKeyring)),
      )
      const desktopBase = RelayAccount.layer({ serviceUrl: relayServer.baseUrl }).pipe(Layer.provideMerge(desktopCore))

      await withFake(async (fake) => {
        fake.setMachineOutput({
          stdout: `  ${pairingUrl(sandboxPairing)}\n`,
          stderr: "",
          exitCode: 0,
        })

        const rewrittenEnvironments = Layer.effect(
          Environments.Environments,
          Effect.map(Environments.Environments, (real) =>
            Environments.Environments.of({
              ...real,
              add: (input) => {
                const parsed = parsePairingUrl(input.pairingUrl)!
                return real.add({
                  name: input.name,
                  pairingUrl: pairingUrl({
                    hosts: ["127.0.0.1"],
                    port: sandboxPort,
                    relay: null,
                    key: parsed.key,
                    secret: parsed.secret,
                  }),
                })
              },
            }),
          ),
        )

        const desktopLayer = sandboxesLayer({}).pipe(
          Layer.provide(keeperLayer),
          Layer.provide(recordsLayer),
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(SourceControl, {}),
              Layer.mock(GitHub, {}),
              Layer.mock(ThreadTransfer, {}),
              boatLayer({ BOAT_API_KEY: API_KEY, BOAT_API_BASE: fake.baseUrl }),
              rewrittenEnvironments,
              Layer.succeed(Projects, {} as typeof Projects.Service),
            ),
          ),
          Layer.provideMerge(desktopBase),
        )

        const desktopRuntime = ManagedRuntime.make(desktopLayer)
        try {
          await desktopRuntime.runPromise(
            Secrets.Secrets.use((secrets) => secrets.set("relay.deviceCredential", relayServer.deviceCredential)),
          )
          const added = await desktopRuntime.runPromise(
            Sandboxes.use((sandboxes) => sandboxes.connect({ create: { provider: "boat", ...createSpec } })),
          )
          expect(added.id).toBe(sandboxIdentity.id)

          const script = fake.commands.find((command) => command.includes("hinacode pair")) ?? ""
          expect(script).toContain("--relay")
          expect(script).toContain(`HINACODE_RELAY_URL=${relayServer.baseUrl}`)
        } finally {
          await desktopRuntime.dispose()
        }
      })

      await sandboxRuntime.runPromise(Fiber.join(relayFiber))
      await relayServer.pairingPublished

      const { machines: listed } = await relayServer.machines()
      expect(listed).toHaveLength(1)
      expect(listed[0]).toMatchObject({
        environmentId: sandboxIdentity.id,
        name: "boat-api",
        pairing: {
          hosts: ["127.0.0.1"],
          port: sandboxPort,
          key: sandboxPairing.key,
          relay: expect.stringMatching(/^host\d+\.relay\.test$/),
        },
      })

      const mobileDevice = generateKeyPair()
      relayServer.registerDeviceKey(encodeKey(mobileDevice.publicKey), "Alice iPhone")
      const mobile = remoteClient(sandboxPort, listed[0]!.pairing.key, { device: mobileDevice })
      try {
        await mobile.hello({ name: "Alice iPhone" })
        const ready = await mobile.ready()
        expect(ready.environment).toEqual({ id: sandboxIdentity.id, name: "boat-api" })
        expect(ready.relay).toBe(listed[0]!.pairing.relay)
      } finally {
        mobile.socket.close()
      }
    } finally {
      if (previousMachineName === undefined) delete process.env["HINACODE_MACHINE_NAME"]
      else process.env["HINACODE_MACHINE_NAME"] = previousMachineName
      await sandboxRuntime.dispose()
      await relayServer.close()
    }
  })
})

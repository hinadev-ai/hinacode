import { execFileSync } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { Deferred, Effect, Layer, ManagedRuntime, Schema, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import { type AgentEvent, sharedFileIn, sharedFileResult, tooLargeToShare, unlistedModel } from "../../shared/agent.ts"
import { isThreadBusy, threadAuthor, type ExperimentalSettings } from "../../shared/domain.ts"
import { RPC_CHANNEL } from "../../shared/channels.ts"
import {
  PushEvent,
  type RpcEnvelope,
  type RpcMethod,
  type RpcRequestEncoded,
  type RpcResponseEncoded,
} from "../../shared/contract.ts"
import { MAX_SHARED_FILE_BYTES } from "../../shared/fileTransfer.ts"
import { isProjectMessageId } from "../../shared/projectMessage.ts"
import { pairingUrl } from "../../shared/remote.ts"
import { ClaudeProvider } from "../agents/claude/index.ts"
import { CodexProvider } from "../agents/codex/index.ts"
import { MuseProvider } from "../agents/muse/index.ts"
import { OpencodeProvider } from "../agents/opencode/index.ts"
import { PiProvider } from "../agents/pi/index.ts"
import { AntigravityProvider } from "../agents/antigravity/index.ts"
import { SakanaProvider } from "../agents/sakana/index.ts"
import { GrokProvider } from "../agents/grok/index.ts"
import { Attachments } from "../services/Attachments.ts"
import { MagpieProvider } from "../agents/magpie/index.ts"
import type { AgentProvider } from "../agents/provider.ts"
import { registerIpc } from "../ipc.ts"
import { RemoteAccess } from "../remote/access.ts"
import { remoteClient, unusedLoopbackPort } from "../remote/testing.ts"
import { Peers } from "../remote/peers.ts"
import { Environments } from "../services/Environments.ts"
import { AgentRunner } from "../services/AgentRunner.ts"
import { Events, PushBroadcast, WindowPush } from "../services/Events.ts"
import { Messages } from "../services/Messages.ts"
import { Settings } from "../services/Settings.ts"
import { seedThread } from "../db/testing.ts"
import { Projects } from "../services/Projects.ts"
import { Threads } from "../services/Threads.ts"
import { CHUNK_BYTES } from "../services/Files.ts"
import { SHARED_CHUNK_BYTES } from "../services/SharedFiles.ts"
import { makeTestAppLayer } from "../testing.ts"
import { AppConnections } from "../apps/AppConnections.ts"
import { McpCredentials } from "./credentials.ts"

type IpcHandler = (event: { sender: object; senderFrame: Frame }, raw: unknown) => Promise<unknown>
interface Frame {
  readonly url: string
  readonly parent: Frame | null
}

const electron = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  userData: "",
  drags: [] as Array<{ file: string }>,
}))

vi.mock("electron", () => ({
  Notification: EventTarget,
  app: { getPath: () => electron.userData, focus: () => {}, getFileIcon: async () => ({}) },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => electron.handlers.set(channel, handler),
    on: (channel: string, handler: IpcHandler) => electron.handlers.set(channel, handler),
  },
  BrowserWindow: {
    getAllWindows: () => [],
    fromWebContents: () => ({ webContents: { startDrag: (item: { file: string }) => electron.drags.push(item) } }),
  },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: { showItemInFolder: () => undefined },
  safeStorage: { isEncryptionAvailable: () => false },
}))

const appUrl = "file:///opt/hinacode/out/renderer/index.html"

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

const makeCloudEvents = () => {
  const sinks = new Set<(event: typeof PushEvent.Encoded) => void>()
  const encode = Schema.encodeSync(PushEvent)
  return Layer.mergeAll(
    Layer.succeed(
      Events,
      Events.of({
        publish: (event) =>
          Effect.sync(() => {
            for (const sink of sinks) sink(encode(event))
          }),
      }),
    ),
    Layer.succeed(WindowPush, WindowPush.of({ send: () => Effect.void })),
    Layer.succeed(
      PushBroadcast,
      PushBroadcast.of({
        subscribe: (sink) =>
          Effect.acquireRelease(
            Effect.sync(() => void sinks.add(sink)),
            () => Effect.sync(() => void sinks.delete(sink)),
          ),
      }),
    ),
  )
}

const answers: Array<unknown> = []
const requestOf = (threadId: string, prompt: string): AgentEvent | undefined => {
  const base = { threadId, provider: "claude" as const }
  if (prompt.includes("Ask where")) {
    const question = { id: "q", header: "Deploy", question: "Which target?", multiSelect: false, allowsText: true }
    const options = [{ label: "Staging", description: "" }]
    return {
      type: "question_requested",
      request: { ...base, id: "target", questions: [{ ...question, secret: false, options }] },
    }
  }
  return prompt.includes("Ask to build")
    ? {
        type: "approval_requested",
        request: { ...base, id: "build", kind: "command", title: "Build", detail: "make" },
      }
    : undefined
}

const turns = new Map<string, Deferred.Deferred<void>>()
const askingProvider: AgentProvider = {
  ...provider("claude"),
  runTurn: ({ threadId, prompt }) => {
    const request = requestOf(threadId, prompt)
    if (request === undefined && prompt !== "Keep working")
      return Stream.make<ReadonlyArray<AgentEvent>>({ type: "turn_completed" })
    const stopped = Deferred.makeUnsafe<void>()
    turns.set(threadId, stopped)
    return Stream.concat(
      Stream.fromIterable(request === undefined ? [] : [request]),
      Stream.drain(Stream.fromEffect(Deferred.await(stopped))),
    )
  },
  interrupt: (threadId) =>
    Effect.suspend(() => {
      const turn = turns.get(threadId)
      return turn === undefined ? Effect.void : Effect.asVoid(Deferred.succeed(turn, undefined))
    }),
  respondApproval: (id, decision) => Effect.sync(() => answers.push({ id, decision }) > 0),
  respondQuestion: (id, given) => Effect.sync(() => answers.push({ id, given }) > 0),
}

const makeCloud = (dbPath: string) =>
  makeTestAppLayer(dbPath, {
    providers: Layer.merge(providers, Layer.succeed(ClaudeProvider, askingProvider)),
    events: makeCloudEvents(),
  })
const makeDesktop = (dbPath: string) => makeTestAppLayer(dbPath, { providers })
type Runtime = ManagedRuntime.ManagedRuntime<Layer.Success<ReturnType<typeof makeDesktop>>, unknown>

let dir = ""
let cloud: Runtime
let desktop: Runtime

const invoke = <M extends RpcMethod>(method: M, payload: RpcRequestEncoded<M>, environment?: string) =>
  electron.handlers.get(RPC_CHANNEL)!(
    { sender: {}, senderFrame: { url: appUrl, parent: null } },
    { method, payload, environment },
  ) as Promise<RpcEnvelope<RpcResponseEncoded<M>>>

const result = <A>(envelope: RpcEnvelope<A>): A => {
  if ("error" in envelope) throw new Error(`${envelope.error.tag}: ${envelope.error.message}`)
  return envelope.result
}

const gitRepo = (path: string, origin: string) => {
  execFileSync("git", ["init", "-q", "-b", "main", path])
  execFileSync("git", [
    "-C",
    path,
    "-c",
    "user.email=t@t",
    "-c",
    "user.name=t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  ])
  execFileSync("git", ["-C", path, "remote", "add", "origin", origin])
}

const callAs = async (runtime: Runtime, threadId: string, name: string, args: Record<string, unknown> = {}) => {
  const { url, headers } = await runtime.runPromise(
    McpCredentials.use((credentials) => credentials.connectionFor(threadId)),
  )
  const client = new Client({ name: "test", version: "0" })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }))
  try {
    const called = await client.callTool({ name, arguments: args })
    const content = called.content as Array<{ text?: string }>
    return { text: content.map((part) => part.text ?? "").join(""), isError: called.isError === true }
  } finally {
    await client.close()
  }
}

const seedMessage = (runtime: Runtime, threadId: string, text: string) =>
  runtime.runPromise(
    Messages.use((messages) =>
      messages.insert({
        id: `${threadId}-m1`,
        threadId,
        role: "user",
        parts: [{ type: "text", text }],
        createdAt: "2026-10-26T00:00:00.000Z",
        completedAt: "2026-10-26T00:00:00.000Z",
        usage: null,
        forkPoint: null,
      }),
    ),
  )

const onMachine = (machine: { id: string; name: string }) =>
  `machine: ${machine.name} (${machine.id}), not this one, so its paths are not here`

let cloudId = ""
let desktopMachine = { id: "", name: "" }
let desktopThread = ""
let cloudThread = ""
let otherRepoThread = ""
let noOriginThread = ""
let desktopProject = ""
let cloudProject = ""
let desktopRepo = ""
let cloudRepo = ""

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "kk-cross-machine-test-"))
  electron.userData = dir
  desktopRepo = join(dir, "desktop-repo")
  const otherRepo = join(dir, "other-repo")
  cloudRepo = join(dir, "cloud-repo")
  const desktopScratch = join(dir, "desktop-scratch")
  const cloudScratch = join(dir, "cloud-scratch")
  gitRepo(desktopRepo, "git@github.com:Acme/Web.git")
  gitRepo(otherRepo, "git@github.com:Acme/Other.git")
  gitRepo(cloudRepo, "git@github.com:Acme/Web.git")
  for (const scratch of [desktopScratch, cloudScratch]) execFileSync("git", ["init", "-q", scratch])
  mkdirSync(join(dir, "cloud"))
  mkdirSync(join(dir, "desktop"))

  const cloudPort = await unusedLoopbackPort()
  cloud = ManagedRuntime.make(makeCloud(join(dir, "cloud", "hinacode.sqlite")))
  await cloud.runPromise(
    Settings.use((settings) => settings.set({ remote: { enabled: true, bindHost: "127.0.0.1", port: cloudPort } })),
  )
  await vi.waitFor(async () =>
    expect((await cloud.runPromise(RemoteAccess.use((remote) => remote.status))).listening).toBe(true),
  )
  desktop = ManagedRuntime.make(makeDesktop(join(dir, "desktop", "hinacode.sqlite")))
  registerIpc(desktop, appUrl, {
    openPullRequest: () => {},
    openThread: () => {},
    closeThread: () => {},
    threadIds: () => [],
  })
  desktopMachine = await desktop.runPromise(RemoteAccess.use((remote) => Effect.succeed(remote.identity)))

  const pairing = await cloud.runPromise(RemoteAccess.use((remote) => remote.pairing))
  const url = pairingUrl({ ...pairing, hosts: ["127.0.0.1"], relay: null })
  cloudId = result(await invoke("environments.add", { name: "cloud", pairingUrl: url })).id
  await vi.waitFor(async () =>
    expect(result(await invoke("environments.list", undefined)).clouds).toMatchObject([{ status: "connected" }]),
  )

  const web = result(await invoke("projects.create", { name: "web", rootPath: desktopRepo, setupScript: null }))
  const other = result(await invoke("projects.create", { name: "other", rootPath: otherRepo, setupScript: null }))
  const cloudWeb = result(
    await invoke("projects.create", { name: "web", rootPath: cloudRepo, setupScript: null }, cloudId),
  )
  desktopProject = web.id
  cloudProject = cloudWeb.id
  desktopThread = result(await invoke("threads.create", { projectId: web.id })).id
  otherRepoThread = result(await invoke("threads.create", { projectId: other.id })).id
  const scratch = result(
    await invoke("projects.create", { name: "scratch", rootPath: desktopScratch, setupScript: null }),
  )
  result(await invoke("projects.create", { name: "scratch", rootPath: cloudScratch, setupScript: null }, cloudId))
  noOriginThread = result(await invoke("threads.create", { projectId: scratch.id })).id
  cloudThread = result(await invoke("threads.create", { projectId: cloudWeb.id })).id
  await seedMessage(desktop, desktopThread, "hello from the desktop")
  await seedMessage(cloud, cloudThread, "hello from the cloud")

  await vi.waitFor(
    async () => {
      const threads = await cloud.runPromise(Peers.use((peers) => peers.ask("threads.list", undefined)))
      expect(threads.map((thread) => thread.id)).toContain(desktopThread)
    },
    { timeout: 10_000 },
  )
}, 60_000)

afterAll(async () => {
  await desktop.dispose()
  await cloud.dispose()
  rmSync(dir, { recursive: true, force: true })
})

const setExperimental = (runtime: Runtime, patch: Partial<ExperimentalSettings>) =>
  runtime.runPromise(
    Settings.use((settings) =>
      Effect.flatMap(settings.get, ({ experimental }) => settings.set({ experimental: { ...experimental, ...patch } })),
    ),
  )

const heldDevices = (runtime: Runtime, threadId: string) =>
  runtime.runPromise(
    SqlClient.SqlClient.use(
      (sql) =>
        sql`SELECT device_id, client_id, client_name FROM thread_device WHERE thread_id = ${threadId} ORDER BY rowid`,
    ),
  )

describe("devices on another machine", () => {
  test("a desktop thread attaches devices on the machine chosen to run them, held in the desktop's name", async () => {
    await setExperimental(cloud, { devices: true })
    await setExperimental(desktop, { devices: true, devicesOn: cloudId })
    await vi.waitFor(async () => {
      await invoke("device.attach", { threadId: desktopThread, deviceId: "android:Hub_Pixel" })
      expect(await heldDevices(cloud, desktopThread)).toEqual([
        { deviceId: "android:Hub_Pixel", clientId: desktopMachine.id, clientName: desktopMachine.name },
      ])
    })
    expect(await heldDevices(desktop, desktopThread)).toEqual([])

    await setExperimental(desktop, { devicesOn: null })
    await vi.waitFor(async () => {
      await invoke("device.attach", { threadId: desktopThread, deviceId: "android:Local_Pixel" })
      expect(await heldDevices(desktop, desktopThread)).toEqual([
        { deviceId: "android:Local_Pixel", clientId: null, clientName: null },
      ])
    })
  })

  test("a device call that reaches the desktop over its remote server, as the web app's do, runs on the hub", async () => {
    await setExperimental(cloud, { devices: true })
    await setExperimental(desktop, { devices: true, devicesOn: cloudId })
    const desktopPort = await unusedLoopbackPort()
    await desktop.runPromise(
      Settings.use((settings) => settings.set({ remote: { enabled: true, bindHost: "127.0.0.1", port: desktopPort } })),
    )
    await vi.waitFor(async () =>
      expect((await desktop.runPromise(RemoteAccess.use((remote) => remote.status))).listening).toBe(true),
    )
    const pairing = await desktop.runPromise(RemoteAccess.use((remote) => remote.pairing))
    const url = pairingUrl({ ...pairing, hosts: ["127.0.0.1"], relay: null })
    const viewer = await cloud.runPromise(
      Environments.use((environments) => environments.add({ name: "desktop", pairingUrl: url })),
    )
    try {
      const attached = await cloud.runPromise(
        Environments.use((environments) =>
          environments.forward(viewer.id, {
            method: "device.attach",
            payload: { threadId: desktopThread, deviceId: "android:Web_Pixel" },
          }),
        ),
      )
      expect(attached).not.toHaveProperty("error")
      expect((await heldDevices(desktop, desktopThread)).map((row) => row.deviceId)).not.toContain("android:Web_Pixel")
      expect(await heldDevices(cloud, desktopThread)).toContainEqual({
        deviceId: "android:Web_Pixel",
        clientId: desktopMachine.id,
        clientName: desktopMachine.name,
      })
    } finally {
      await cloud.runPromise(Environments.use((environments) => environments.remove(viewer.id)))
      await desktop.runPromise(
        Settings.use((settings) =>
          settings.set({ remote: { enabled: false, bindHost: "127.0.0.1", port: desktopPort } }),
        ),
      )
      await setExperimental(desktop, { devicesOn: null })
    }
  }, 30_000)

  test("the desktop points a cloud's devices at a machine the cloud paired, and runs them there", async () => {
    await setExperimental(desktop, { devices: true })
    const desktopPort = await unusedLoopbackPort()
    await desktop.runPromise(
      Settings.use((settings) => settings.set({ remote: { enabled: true, bindHost: "127.0.0.1", port: desktopPort } })),
    )
    await vi.waitFor(async () =>
      expect((await desktop.runPromise(RemoteAccess.use((remote) => remote.status))).listening).toBe(true),
    )
    const pairing = await desktop.runPromise(RemoteAccess.use((remote) => remote.pairing))
    const url = pairingUrl({ ...pairing, hosts: ["127.0.0.1"], relay: null })
    const hub = await cloud.runPromise(
      Environments.use((environments) => environments.add({ name: "desktop", pairingUrl: url })),
    )
    const cloudMachine = await cloud.runPromise(RemoteAccess.use((remote) => Effect.succeed(remote.identity)))
    try {
      await vi.waitFor(async () =>
        expect(result(await invoke("devices.hubs", undefined, cloudId))).toEqual([
          { id: hub.id, name: "desktop", status: "connected" },
        ]),
      )
      expect(result(await invoke("devices.hubs", undefined))).toEqual([
        { id: cloudId, name: "cloud", status: "connected" },
      ])
      expect(result(await invoke("devices.checks", { hub: hub.id }, cloudId))).toEqual(
        result(await invoke("devices.checks", {})),
      )

      result(await invoke("settings.set", { experimental: { devices: true, devicesOn: hub.id } }, cloudId))
      await vi.waitFor(async () => {
        await invoke("device.attach", { threadId: cloudThread, deviceId: "android:Remote_Pixel" })
        expect(await heldDevices(desktop, cloudThread)).toEqual([
          { deviceId: "android:Remote_Pixel", clientId: cloudMachine.id, clientName: cloudMachine.name },
        ])
      })
      expect(await heldDevices(cloud, cloudThread)).toEqual([])
    } finally {
      await setExperimental(cloud, { devicesOn: null })
      await cloud.runPromise(Environments.use((environments) => environments.remove(hub.id)))
      await desktop.runPromise(
        Settings.use((settings) =>
          settings.set({ remote: { enabled: false, bindHost: "127.0.0.1", port: desktopPort } }),
        ),
      )
    }
  }, 30_000)

  test("device_install hands a path missing on the thread's machine to the machine that runs the devices", async () => {
    await setExperimental(cloud, { devices: true })
    await setExperimental(desktop, { devices: true, devicesOn: cloudId })
    try {
      const path = join(dir, "built-on-the-hub", "App.app")
      const installed = await callAs(desktop, desktopThread, "device_install", { path })
      expect(installed).toStrictEqual({
        isError: true,
        text: `${path} is not on this machine, and the machine that runs the devices says: ${path} is not an existing .app directory or .apk file.`,
      })
    } finally {
      await setExperimental(desktop, { devicesOn: null })
    }
  })

  test("the hub serves a client's device calls itself even when it runs its own devices elsewhere", async () => {
    await setExperimental(cloud, { devices: true, devicesOn: "a-machine-the-hub-uses" })
    await setExperimental(desktop, { devices: true, devicesOn: cloudId })
    try {
      await vi.waitFor(async () => {
        await invoke("device.attach", { threadId: desktopThread, deviceId: "android:Hub_Watch" })
        expect((await heldDevices(cloud, desktopThread)).map((row) => row.deviceId)).toContain("android:Hub_Watch")
      })
    } finally {
      await setExperimental(cloud, { devicesOn: null })
      await setExperimental(desktop, { devicesOn: null })
    }
  })
})

describe("devices held on another machine", () => {
  test("the hub learns the thread's title, and releases its devices once the thread is archived", async () => {
    await setExperimental(cloud, { devices: true })
    await setExperimental(desktop, { devices: true, devicesOn: cloudId })
    const thread = result(await invoke("threads.create", { projectId: desktopProject })).id
    await invoke("threads.update", { id: thread, title: "Fix login screen" })
    await vi.waitFor(async () => {
      await invoke("device.attach", { threadId: thread, deviceId: "android:Hub_Tablet" })
      expect(await heldDevices(cloud, thread)).toHaveLength(1)
    })
    await vi.waitFor(
      async () =>
        expect(
          await cloud.runPromise(
            SqlClient.SqlClient.use((sql) => sql`SELECT thread_title FROM thread_device WHERE thread_id = ${thread}`),
          ),
        ).toEqual([{ threadTitle: "Fix login screen" }]),
      { timeout: 12_000 },
    )

    result(await invoke("threads.archive", { threadId: thread }))
    await vi.waitFor(async () => expect(await heldDevices(cloud, thread)).toEqual([]), { timeout: 12_000 })
  }, 30_000)

  test("the hub releases a thread's devices when the thread is settled", async () => {
    await setExperimental(cloud, { devices: true })
    await setExperimental(desktop, { devices: true, devicesOn: cloudId })
    const thread = result(await invoke("threads.create", { projectId: desktopProject })).id
    try {
      await vi.waitFor(async () => {
        await invoke("device.attach", { threadId: thread, deviceId: "android:Hub_Settled" })
        expect(await heldDevices(cloud, thread)).toHaveLength(1)
      })

      result(await invoke("threads.settle", { threadId: thread }))
      await vi.waitFor(async () => expect(await heldDevices(cloud, thread)).toEqual([]), { timeout: 5_000 })
    } finally {
      await invoke("threads.delete", { id: thread })
      await setExperimental(desktop, { devicesOn: null })
    }
  }, 30_000)

  test("an agent hears at once that the machine chosen to run devices is gone", async () => {
    await setExperimental(desktop, { devices: true, devicesOn: "a-machine-that-was-removed" })
    expect(await callAs(desktop, desktopThread, "device_screenshot")).toStrictEqual({
      isError: true,
      text: "The machine chosen to run devices is no longer paired. Pick another in Settings > Experimental > Run devices on.",
    })
    await setExperimental(desktop, { devicesOn: null })
  })

  test("switching back to this machine releases what the desktop held on the hub", async () => {
    await setExperimental(desktop, { devices: true, devicesOn: cloudId })
    await vi.waitFor(async () => {
      await invoke("device.attach", { threadId: desktopThread, deviceId: "android:Hub_Phone" })
      expect((await heldDevices(cloud, desktopThread)).map((row) => row.deviceId)).toContain("android:Hub_Phone")
    })

    await setExperimental(desktop, { devicesOn: null })
    await vi.waitFor(async () => expect(await heldDevices(cloud, desktopThread)).toEqual([]), { timeout: 12_000 })
  }, 30_000)
})

describe("dragging a file out of the window", () => {
  test("hands the OS a file of a desktop project where it lies", async () => {
    mkdirSync(join(desktopRepo, "art"), { recursive: true })
    writeFileSync(join(desktopRepo, "art", "header.png"), "desktop pixels")
    electron.drags.length = 0
    result(await invoke("shell.dragFile", { root: desktopRepo, path: "art/header.png" }))
    expect(electron.drags.map((drag) => drag.file)).toEqual([realpathSync(join(desktopRepo, "art", "header.png"))])
  })

  test("copies a file of a cloud project to this machine under its own name first", async () => {
    mkdirSync(join(cloudRepo, "art"), { recursive: true })
    writeFileSync(join(cloudRepo, "art", "header.png"), "cloud pixels")
    electron.drags.length = 0
    result(await invoke("shell.dragFile", { root: cloudRepo, path: "art/header.png" }))
    const [drag] = electron.drags
    expect(drag?.file).toBe(join(tmpdir(), "hinacode-drag", "header.png"))
    expect(readFileSync(drag!.file, "utf8")).toBe("cloud pixels")
  })
})

describe("downloading a file of a cloud project", () => {
  test("saves it whole in Downloads, beside an earlier copy instead of over it", async () => {
    const bytes = randomBytes(CHUNK_BYTES * 2 + 123)
    writeFileSync(join(cloudRepo, "build.zip"), bytes)
    const first = result(await invoke("shell.download", { root: cloudRepo, path: "build.zip" }))
    const second = result(await invoke("shell.download", { root: cloudRepo, path: "build.zip" }))
    expect([first.path, second.path]).toEqual([join(dir, "build.zip"), join(dir, "build (1).zip")])
    expect(readFileSync(second.path).equals(bytes)).toBe(true)
  })

  test("leaves nothing behind when the file is gone", async () => {
    const download = await invoke("shell.download", { root: cloudRepo, path: "missing.zip" })
    expect("error" in download && download.error.tag).toBe("FsAccessError")
    expect(existsSync(join(dir, "missing.zip"))).toBe(false)
  })
})

describe("share_file", () => {
  const source = (name: string, contents: string | Buffer) => {
    const path = join(dir, name)
    writeFileSync(path, contents)
    return path
  }

  const reply = async (runtime: Runtime, threadId: string, name: string, output: string) => {
    const messageId = randomUUID()
    await runtime.runPromise(
      Messages.use((messages) =>
        messages.insert({
          id: messageId,
          threadId,
          role: "assistant",
          parts: [{ type: "tool_call", callId: "share-1", name, input: {}, output, status: "done" }],
          createdAt: "2026-10-27T00:00:00.000Z",
          completedAt: "2026-10-27T00:00:00.000Z",
          usage: null,
          forkPoint: null,
        }),
      ),
    )
    return { threadId, messageId, callId: "share-1" }
  }

  const share = async (runtime: Runtime, threadId: string, path: string) => {
    const { text, isError } = await callAs(runtime, threadId, "share_file", { path, name: "Readable name" })
    expect(isError, text).toBe(false)
    const file = sharedFileIn(text)!
    return { file, ref: await reply(runtime, threadId, "mcp__hinacode__share_file", text) }
  }

  test.each(["desktop", "cloud"] as const)(
    "a file shared on the %s downloads whole after the original is gone",
    async (where) => {
      const [runtime, threadId] = where === "desktop" ? [desktop, desktopThread] : [cloud, cloudThread]
      const bytes = randomBytes(SHARED_CHUNK_BYTES * 2 + 77)
      const path = source(`${where} 報告.zip`, bytes)
      const { file, ref } = await share(runtime, threadId, path)
      rmSync(path)
      expect(result(await invoke("sharedFiles.find", ref))).toEqual({ name: `${where} 報告.zip`, bytes: bytes.length })
      const saved = result(await invoke("shell.downloadShared", ref))
      expect(saved.path).toBe(join(dir, `${where} 報告.zip`))
      expect(readFileSync(saved.path).equals(bytes)).toBe(true)

      rmSync(file.path)
      expect(result(await invoke("sharedFiles.find", ref))).toBe(null)
      expect(await invoke("shell.downloadShared", ref)).toMatchObject({ error: { tag: "SharedFileGoneError" } })
      expect(existsSync(join(dir, `${where} 報告 (1).zip`))).toBe(false)
    },
  )

  test("shares an empty file, and the file a link points to", async () => {
    const empty = await share(desktop, desktopThread, source("empty.txt", ""))
    rmSync(join(dir, "empty.txt"))
    const saved = result(await invoke("shell.downloadShared", empty.ref))
    expect(readFileSync(saved.path, "utf8")).toBe("")
    const link = join(dir, "latest.zip")
    symlinkSync(source("build-7.zip", "seven"), link)
    const { file } = await share(desktop, desktopThread, link)
    expect(file.name).toBe("latest.zip")
    expect(readFileSync(file.path, "utf8")).toBe("seven")
  })

  test("refuses folders, devices, missing, oversized and private files", async () => {
    const other = join(dir, "desktop", "scratch", "20260101-000000-peer-00000000-0000-4000-8000-000000000001")
    const own = join(dir, "desktop", "scratch", `20260101-000000-own-${desktopThread}`)
    for (const folder of [other, join(own, "secrets")]) mkdirSync(folder, { recursive: true })
    writeFileSync(join(other, "note.txt"), "private")
    writeFileSync(join(own, "secrets", "key.txt"), "private")
    writeFileSync(join(own, "result.txt"), "fine")
    const detour = join(dir, "detour.txt")
    symlinkSync(join(other, "note.txt"), detour)
    const huge = source("huge.zip", "")
    truncateSync(huge, MAX_SHARED_FILE_BYTES + 1)
    for (const [path, reason] of [
      ["relative.zip", "is not an absolute path"],
      [dir, "is a folder"],
      ["/dev/null", "is not a regular file"],
      [join(dir, "nowhere.zip"), "does not exist"],
      [huge, tooLargeToShare(huge, "200 MB")],
      [join(other, "note.txt"), "is private to HinaCode"],
      [detour, "is private to HinaCode"],
      [join(own, "secrets", "key.txt"), "is private to HinaCode"],
    ] as const) {
      const refused = await callAs(desktop, desktopThread, "share_file", { path })
      expect(refused.isError, path).toBe(true)
      expect(refused.text).toContain(reason)
    }
    await share(desktop, desktopThread, join(own, "result.txt"))
  })

  test("a script cannot share, because no card would show", async () => {
    const code = `return await tools.share_file({ path: ${JSON.stringify(source("scripted.zip", "x"))} })`
    const refused = await callAs(desktop, desktopThread, "run_script", { code })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain("Call share_file directly")
  })

  test("a client reads only the stored copy a call names", async () => {
    const outside = source("outside-secret.txt", "secret")
    const forged = await reply(
      cloud,
      cloudThread,
      "mcp__hinacode__share_file",
      sharedFileResult({ name: "x", bytes: 6, path: outside }),
    )
    const staged = await cloud.runPromise(
      Attachments.use((attachments) => attachments.stage(cloudThread, { path: source("private-note.txt", "private") })),
    )
    const unshared = await reply(cloud, cloudThread, "mcp__hinacode__share_file", sharedFileResult(staged))
    const { file: real } = await share(cloud, cloudThread, source("real.txt", "shared"))
    const quoted = await reply(cloud, cloudThread, "Bash", sharedFileResult(real))
    const { file, ref } = await share(cloud, cloudThread, source("swapped.txt", "shared"))
    const { file: replaced, ref: replacedRef } = await share(cloud, cloudThread, source("replaced.txt", "shared"))
    writeFileSync(replaced.path, "other contents")
    rmSync(file.path)
    symlinkSync(outside, file.path)
    for (const each of [forged, unshared, quoted, replacedRef, ref]) {
      expect(result(await invoke("sharedFiles.find", each))).toBe(null)
      expect(await invoke("sharedFiles.readChunk", { ...each, offset: 0 })).toMatchObject({
        error: { tag: "SharedFileGoneError" },
      })
    }
    const unknown = await invoke("sharedFiles.readChunk", { ...ref, callId: "never", offset: 0 })
    expect(unknown).toMatchObject({ error: { tag: "NotFoundError" } })
  })

  test.each(["desktop", "cloud"] as const)("files of one name from the %s download side by side", async (where) => {
    const [runtime, threadId] = where === "desktop" ? [desktop, desktopThread] : [cloud, cloudThread]
    const contents = ["one", "two", "three"]
    const refs: Array<Awaited<ReturnType<typeof share>>["ref"]> = []
    for (const content of contents)
      refs.push((await share(runtime, threadId, source(`${where}-same.zip`, content))).ref)
    rmSync(join(dir, `${where}-same.zip`))
    const saved = await Promise.all(refs.map(async (ref) => result(await invoke("shell.downloadShared", ref)).path))
    expect(new Set(saved).size).toBe(3)
    expect(saved.map((path) => readFileSync(path, "utf8"))).toEqual(contents)
  })

  test("a download wakes a sleeping machine, and looking at the card does not", async () => {
    const { ref } = await share(cloud, cloudThread, source("asleep.zip", "zipped"))
    rmSync(join(dir, "asleep.zip"))
    const woken: Array<string> = []
    const slept = await desktop.runPromise(
      Effect.gen(function* () {
        const environments = yield* Environments
        yield* environments.hook({
          pushed: () => Effect.void,
          answered: () => Effect.void,
          offlineMutation: (id, method) =>
            Effect.sync(() => void woken.push(method)).pipe(Effect.andThen(environments.reconnect(id))),
        })
        return yield* environments.sleep(cloudId, [{ method: "threads.list", payload: undefined }], () => true)
      }),
    )
    expect(slept).toBe(true)
    expect(await invoke("sharedFiles.find", ref)).toMatchObject({ error: { tag: "EnvironmentOffline" } })
    expect(woken).toEqual([])
    const saved = result(await invoke("shell.downloadShared", ref))
    expect(woken).toEqual(["sharedFiles.open"])
    expect(readFileSync(saved.path, "utf8")).toBe("zipped")
  })
})

const callAsApp = async (runtime: Runtime, name: string, args: Record<string, unknown> = {}) => {
  const { port, token } = await runtime.runPromise(
    Effect.gen(function* () {
      yield* RemoteAccess.use((access) =>
        access.report({ relay: { state: "connected", hostname: "desk.relay.example" } }),
      )
      const connections = yield* AppConnections
      const { token } = yield* connections.connect("Chat app")
      return { port: connections.port(), token }
    }),
  )
  const client = new Client({ name: "test", version: "0" })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  )
  try {
    const called = await client.callTool({ name, arguments: args })
    const content = called.content as Array<{ text?: string }>
    return { text: content.map((part) => part.text ?? "").join(""), isError: called.isError === true }
  } finally {
    await client.close()
  }
}

describe("sending files to another machine", () => {
  const inbox = (machine: "cloud" | "desktop") => join(dir, machine, "Downloads", "HinaCode")
  const sourceFile = (name: string, content: string | Buffer) => {
    const folder = join(dir, "to-send")
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, name), content)
    return join(folder, name)
  }
  const settled = (id: string) =>
    vi.waitFor(
      async () => {
        const transfer = result(await invoke("fileTransfers.list", undefined)).find((each) => each.id === id)!
        expect(transfer.state.status).not.toBe("sending")
        return transfer
      },
      { timeout: 10_000 },
    )

  test("the window sends several files, byte for byte", async () => {
    const big = randomBytes(3 * 1024 * 1024 + 11)
    const sources = [
      { path: sourceFile("big.bin", big) },
      { path: sourceFile("empty.txt", "") },
      { path: sourceFile("\u5199\u771f.txt", "photo") },
    ]
    const { id } = result(await invoke("fileTransfers.start", { sources, machine: cloudId }))
    const transfer = await settled(id)
    expect(transfer.state).toEqual({ status: "done" })
    expect(transfer.files.map(({ path }) => path)).toEqual(
      ["big.bin", "empty.txt", "\u5199\u771f.txt"].map((name) => join(inbox("cloud"), name)),
    )
    expect(readFileSync(join(inbox("cloud"), "big.bin")).equals(big)).toBe(true)
  })

  test("a file of a cloud project comes to this machine", async () => {
    const content = randomBytes(CHUNK_BYTES + 5)
    writeFileSync(join(cloudRepo, "build.bin"), content)
    const { id } = result(
      await invoke("fileTransfers.start", {
        sources: [{ root: cloudRepo, path: "build.bin" }],
        machine: desktopMachine.id,
      }),
    )
    expect((await settled(id)).state).toEqual({ status: "done" })
    expect(readFileSync(join(inbox("desktop"), "build.bin")).equals(content)).toBe(true)
  })

  test("a failed transfer says why, and a retry sends only what is left", async () => {
    const first = sourceFile("first.txt", "1")
    const second = join(dir, "to-send", "second.txt")
    const { id } = result(
      await invoke("fileTransfers.start", { sources: [{ path: first }, { path: second }], machine: cloudId }),
    )
    expect((await settled(id)).state).toEqual({
      status: "failed",
      message: `${second} does not exist or cannot be read.`,
    })
    sourceFile("second.txt", "2")
    result(await invoke("fileTransfers.retry", { id }))
    expect((await settled(id)).state).toEqual({ status: "done" })
    expect(readFileSync(join(inbox("cloud"), "second.txt"), "utf8")).toBe("2")
    expect(existsSync(join(inbox("cloud"), "first (1).txt"))).toBe(false)
  })

  test("cancelling leaves nothing on the other machine", async () => {
    const path = sourceFile("cancelled.bin", randomBytes(60 * 1024 * 1024))
    const { id } = result(await invoke("fileTransfers.start", { sources: [{ path }], machine: cloudId }))
    await vi.waitFor(() => expect(readdirSync(inbox("cloud")).some((name) => name.endsWith(".part"))).toBe(true), {
      interval: 5,
    })
    result(await invoke("fileTransfers.cancel", { id }))
    expect((await settled(id)).state).toEqual({ status: "cancelled" })
    expect(readdirSync(inbox("cloud")).filter((name) => /part$|cancelled/.test(name))).toEqual([])
  })

  test("send_files answers with the final path, also from a cloud through the desktop", async () => {
    const path = sourceFile("agent.txt", "from an agent")
    expect(await callAs(desktop, desktopThread, "send_files", { paths: [path], machine: cloudId })).toStrictEqual({
      isError: false,
      text: `Sent to cloud:\n${join(inbox("cloud"), "agent.txt")}`,
    })
    const back = await callAs(cloud, cloudThread, "send_files", {
      paths: [path],
      machine: desktopMachine.id,
      folder: desktopRepo,
    })
    expect(back).toStrictEqual({
      isError: false,
      text: `Sent to ${desktopMachine.name}:\n${join(realpathSync(desktopRepo), "agent.txt")}`,
    })
    expect(readFileSync(join(desktopRepo, "agent.txt"), "utf8")).toBe("from an agent")
  })

  test("the target refuses a folder outside its workspaces, whoever asks", async () => {
    const path = sourceFile("outside.txt", "x")
    const refused = `${dir} is not inside a project or thread workspace on the receiving machine.`
    expect(
      await callAs(desktop, desktopThread, "send_files", { paths: [path], machine: cloudId, folder: dir }),
    ).toStrictEqual({ isError: true, text: refused })
    const forged = await desktop.runPromise(
      Environments.use((environments) =>
        environments.forward(cloudId, {
          method: "files.receive.begin",
          payload: { name: "../../x", size: 1, folder: dir },
        }),
      ),
    )
    expect(forged).toMatchObject({ error: { message: refused } })
  })

  test("send_files refuses symlinks, folders and another thread's private files", async () => {
    const link = join(dir, "to-send", "link.txt")
    symlinkSync(sourceFile("real.txt", "x"), link)
    const secrets = join(dir, "desktop", "scratch", "20260101-000000-other-00000000-0000-4000-8000-000000000000")
    mkdirSync(secrets, { recursive: true })
    writeFileSync(join(secrets, "note.txt"), "private")
    writeFileSync(join(secrets, ".env"), "private")
    const detour = join(dir, "to-send", "detour")
    symlinkSync(secrets, detour)
    for (const [path, reason] of [
      [link, "is a symbolic link"],
      [join(dir, "to-send"), "is a folder"],
      [join(secrets, "note.txt"), "is private to HinaCode"],
      [join(secrets, ".env"), "is private to HinaCode"],
      [join(detour, "note.txt"), "is private to HinaCode"],
    ] as const) {
      const refused = await callAs(desktop, desktopThread, "send_files", { paths: [path], machine: cloudId })
      expect(refused.isError, path).toBe(true)
      expect(refused.text).toContain(reason)
    }
  })

  test("the connected phone or machine cannot start transfers here", async () => {
    const answer = await desktop.runPromise(
      Environments.use((environments) =>
        environments.forward(cloudId, {
          method: "fileTransfers.start",
          payload: { sources: [{ path: "/etc/hostname" }], machine: cloudId },
        }),
      ),
    )
    expect(answer).toMatchObject({ error: { tag: "DesktopOnly" } })
  })
})

const threadsWithProject = (text: string) => {
  const { projects, threads } = JSON.parse(text) as {
    projects: Record<string, { id: string; machine?: unknown }>
    threads: Array<{ id: string; project?: string; self?: true }>
  }
  return threads.map((thread) => ({
    ...thread,
    project: thread.project === undefined ? undefined : projects[thread.project],
  }))
}

describe("a bot with threads on another machine", () => {
  let bot = ""
  let secondBot = ""

  beforeAll(async () => {
    const first = result(
      await invoke("projects.createBot", { name: "Conductor", purpose: "", folderIds: [desktopProject] }),
    )
    const second = result(
      await invoke("projects.createBot", { name: "Other", purpose: "", folderIds: [cloudProject] }, cloudId),
    )
    bot = result(await invoke("threads.draft", { projectId: first.id })).id
    secondBot = result(await invoke("threads.draft", { projectId: second.id })).id
  })

  const listedBy = async (args: Record<string, unknown>) =>
    threadsWithProject((await callAs(desktop, bot, "list_threads", args)).text)

  test("lists them for every project and for the project of the same repository", async () => {
    const project = expect.objectContaining({ id: cloudProject, name: "web", machine: { id: cloudId, name: "cloud" } })
    expect(await listedBy({ scope: "all" })).toContainEqual(expect.objectContaining({ id: cloudThread, project }))
    expect(await listedBy({ project: desktopProject })).toContainEqual(
      expect.objectContaining({ id: cloudThread, project }),
    )
    expect((await listedBy({})).map(({ id }) => id)).not.toContain(cloudThread)
  })

  test("reads, waits for, sends to, queues on, stops, settles and reopens one", async () => {
    expect((await callAs(desktop, bot, "read_thread", { threadId: cloudThread })).text).toContain(
      "hello from the cloud",
    )
    expect((await callAs(desktop, bot, "wait_for_thread", { threadId: cloudThread })).isError).toBe(false)
    const target = { threadId: cloudThread }
    for (const [name, args] of [
      ["send_to_thread", { ...target, prompt: "from the bot" }],
      ["stop_thread", target],
      ["send_to_thread", { ...target, prompt: "later", mode: "queue" }],
      ["stop_thread", target],
    ] as const)
      expect(await callAs(desktop, bot, name, args)).toMatchObject({ isError: false })
    const forwarded = (await cloud.runPromise(Messages.use((store) => store.list(cloudThread)))).filter(({ id }) =>
      isProjectMessageId(id),
    )
    expect(forwarded.flatMap(({ parts }) => parts)).toContainEqual({ type: "text", text: "from the bot" })

    const settledAt = async () => (await cloud.runPromise(Threads.use((threads) => threads.get(cloudThread)))).settledAt
    await vi.waitFor(async () =>
      expect(await callAs(desktop, bot, "manage_thread", { ...target, action: "settle" })).toMatchObject({
        isError: false,
      }),
    )
    expect(await settledAt()).not.toBeNull()
    expect(await callAs(desktop, bot, "manage_thread", { ...target, action: "reopen" })).toMatchObject({
      isError: false,
    })
    expect(await settledAt()).toBeNull()
  })

  test("answers its approval and question, queues behind its turn, and archives it", async () => {
    const worker = result(await invoke("threads.create", { projectId: cloudProject, accessMode: "supervised" })).id
    const target = { threadId: worker }
    const succeeds = async (name: string, args: Record<string, unknown>) => {
      const answer = await callAs(desktop, bot, name, { ...target, ...args })
      if (answer.isError) throw new Error(answer.text)
    }
    const there = () => cloud.runPromise(Threads.use((threads) => threads.get(worker)))
    const reads = (text: string) =>
      vi.waitFor(async () => expect((await callAs(desktop, bot, "read_thread", target)).text).toContain(text))

    await succeeds("send_to_thread", { prompt: "Ask to build" })
    await reads("request_id: build")
    await succeeds("respond_to_thread", { kind: "approval", requestId: "build", decision: "allow" })
    await succeeds("stop_thread", {})
    await vi.waitFor(async () => expect(isThreadBusy((await there()).status)).toBe(false))
    await succeeds("send_to_thread", { prompt: "Ask where" })
    await reads("request_id: target")
    await succeeds("respond_to_thread", { kind: "question", requestId: "target", answers: { q: ["Staging"] } })
    expect(answers).toMatchObject([
      { id: "build", decision: "allow" },
      { id: "target", given: { q: ["Staging"] } },
    ])

    await succeeds("send_to_thread", { prompt: "Then this", mode: "queue" })
    expect((await there()).queue).toMatchObject([{ text: "Then this" }])
    await succeeds("stop_thread", {})
    await vi.waitFor(async () => {
      await callAs(desktop, bot, "manage_thread", { ...target, action: "archive" })
      expect((await there()).status).toBe("archived")
    })
    await cloud.runPromise(Threads.use((threads) => threads.remove(worker)))
  })

  test("wakes the desktop coordinator when a worker it started on another machine ends its turn", async () => {
    const { projectId: ownerProjectId } = await desktop.runPromise(Threads.use((threads) => threads.get(bot)))
    const worker = result(
      await invoke("threads.create", {
        projectId: cloudProject,
        title: "Remote wakeup",
        createdBy: threadAuthor(bot),
        ownerProjectId,
      }),
    ).id
    try {
      const sent = await callAs(desktop, bot, "send_to_thread", {
        threadId: worker,
        prompt: "Finish the task",
      })
      expect(sent.isError).toBe(false)

      await vi.waitFor(async () => {
        const messages = await desktop.runPromise(Messages.use((store) => store.list(bot)))
        const texts = messages
          .filter((message) => message.role === "user")
          .map((message) => message.parts.map((part) => (part.type === "text" ? part.text : "")).join(""))
        expect(
          texts.some((text) => text.includes(`@thread:${worker} "Remote wakeup" (on cloud) ended its turn.`)),
        ).toBe(true)
      })
    } finally {
      await cloud.runPromise(Threads.use((threads) => threads.remove(worker)))
    }
  })

  test("on a cloud renames a desktop thread through the hub, but cannot change its access", async () => {
    const worker = result(await invoke("threads.create", { projectId: desktopProject, accessMode: "supervised" })).id
    const there = () => desktop.runPromise(Threads.use((threads) => threads.get(worker)))
    const manage = (args: Record<string, unknown>) =>
      callAs(cloud, secondBot, "manage_thread", { threadId: worker, ...args })

    expect(await manage({ action: "rename", title: "Renamed" })).toMatchObject({ isError: false })
    expect(await manage({ action: "switch_model", accessMode: "full" })).toEqual({
      isError: true,
      text: "Only a machine paired with that thread's machine can change its access. Try it from the desktop.",
    })
    expect(await there()).toMatchObject({ title: "Renamed", accessMode: "supervised" })
    await desktop.runPromise(Threads.use((threads) => threads.remove(worker)))
  })

  test("cannot reach another machine's bot", async () => {
    expect((await callAs(desktop, bot, "send_to_thread", { threadId: secondBot, prompt: "x" })).isError).toBe(true)
  })
})

describe("an app connected to one machine", () => {
  test("lists the projects and threads of the other machines, named by machine", async () => {
    const projects = JSON.parse((await callAsApp(desktop, "list_projects")).text) as Array<{
      id: string
      machine?: string
    }>
    expect(projects.find((project) => project.id === desktopProject)).not.toHaveProperty("machine")
    expect(projects.find((project) => project.id === cloudProject)).toMatchObject({ machine: "cloud" })

    const threads = JSON.parse((await callAsApp(desktop, "list_threads")).text) as Array<{
      id: string
      projectId: string
      machine?: string
    }>
    expect(threads.find((thread) => thread.id === otherRepoThread)).not.toHaveProperty("machine")
    expect(threads.find((thread) => thread.id === cloudThread)).toMatchObject({
      projectId: cloudProject,
      machine: "cloud",
    })
    const inCloudProject = JSON.parse(
      (await callAsApp(desktop, "list_threads", { projectId: cloudProject })).text,
    ) as Array<{ id: string }>
    expect(inCloudProject.map((thread) => thread.id)).toEqual([cloudThread])
  })

  test("reads a thread on another machine", async () => {
    const read = await callAsApp(desktop, "read_thread", { threadId: cloudThread })
    expect(read.isError).toBe(false)
    expect(read.text).toContain(onMachine({ id: cloudId, name: "cloud" }))
    expect(read.text).toContain("hello from the cloud")
  })

  test("reads a desktop thread when connected to a cloud, through the hub", async () => {
    const read = await callAsApp(cloud, "read_thread", { threadId: otherRepoThread })
    expect(read.isError).toBe(false)
    expect(read.text).toContain(onMachine(desktopMachine))
  })

  test("starts a thread in a project on another machine, then steers and stops it", async () => {
    const projects = JSON.parse((await callAsApp(desktop, "list_projects")).text) as Array<{
      id: string
      name: string
      machine?: string
    }>
    const cloudScratch = projects.find((project) => project.name === "scratch" && project.machine === "cloud")!
    const created = await callAsApp(desktop, "create_thread", {
      projectId: cloudScratch.id,
      title: "From the chat app",
      prompt: "start over there",
    })
    expect(created.text).toMatch(/^Created thread \S+ "From the chat app" on cloud and sent it the prompt\.$/)
    const threadId = /^Created thread (\S+)/.exec(created.text)![1]!
    const thread = await cloud.runPromise(Threads.use((threads) => threads.get(threadId)))
    expect(thread).toMatchObject({ projectId: cloudScratch.id, createdBy: expect.stringMatching(/^app:/) })

    expect((await callAsApp(desktop, "send_to_thread", { threadId, prompt: "and more" })).isError).toBe(false)
    expect(await callAsApp(desktop, "stop_thread", { threadId })).toEqual({
      isError: false,
      text: `Interrupted thread ${threadId}.`,
    })
  })

  test("refuses a project no machine has", async () => {
    expect(await callAsApp(desktop, "create_thread", { projectId: "missing", title: "x", prompt: "y" })).toEqual({
      isError: true,
      text: "No project has id missing. Call list_projects for the ids.",
    })
  })
})

describe("artifacts on another machine", () => {
  let cloudPoll = ""

  const idIn = (text: string) => /^Published \w+ ([a-z0-9-]+) version/.exec(text)?.[1] ?? ""

  beforeAll(async () => {
    const published = await callAs(cloud, cloudThread, "publish_artifact", {
      title: "Poll",
      files: [{ path: "index.html", content: "<h1>Poll</h1>" }],
    })
    cloudPoll = idIn(published.text)
    for (const [collection, choice] of [
      ["votes", "b"],
      ["drafts", "a"],
    ]) {
      const value = { choice }
      await callAs(cloud, cloudThread, "write_artifact_data", { id: cloudPoll, collection, key: "developer", value })
    }
    await callAs(cloud, cloudThread, "comment_on_artifact", { id: cloudPoll, body: "Is this the final wording?" })
  })

  test("a desktop thread reads the page, comments and data of a cloud thread it can read", async () => {
    const manifest = await callAs(desktop, desktopThread, "read_artifact", { id: cloudPoll })
    expect(manifest.text).toContain('"title": "Poll"')
    expect(manifest.text).toContain(`"id": "${cloudId}"`)
    expect(manifest.text).toContain("Is this the final wording?")
    expect(manifest.text).not.toContain('"author"')
    expect(await callAs(desktop, desktopThread, "read_artifact", { id: cloudPoll, path: "index.html" })).toEqual({
      isError: false,
      text: "<h1>Poll</h1>",
    })
    const votes = await callAs(desktop, desktopThread, "read_artifact_data", { id: cloudPoll, collection: "votes" })
    expect(JSON.parse(votes.text)).toMatchObject([{ collection: "votes", value: { choice: "b" } }])
    expect(await callAs(desktop, desktopThread, "read_artifact", { id: cloudPoll, path: "gone.html" })).toEqual({
      isError: true,
      text: `Artifact ${cloudPoll} has no file "gone.html". Read the manifest to see its files.`,
    })
  })

  test("a desktop thread lists it with its thread and machine only when asked for every conversation", async () => {
    const all = await callAs(desktop, desktopThread, "list_artifacts", { all: true })
    expect(JSON.parse(all.text)).toMatchObject([
      { id: cloudPoll, threadId: cloudThread, machine: { id: cloudId, name: "cloud" } },
    ])
    expect((await callAs(desktop, desktopThread, "list_artifacts")).text).toBe(
      "This conversation has no artifacts yet.",
    )
  })

  test("a desktop thread that wants to change it is sent to the thread that made it", async () => {
    const text = `Artifact ${cloudPoll} is on cloud, so it cannot be changed from here. Ask its thread ${cloudThread} with send_to_thread.`
    for (const [name, args] of [
      ["publish_artifact", { files: [{ path: "index.html", content: "<h1>Mine</h1>" }] }],
      ["comment_on_artifact", { body: "Yes" }],
      ["write_artifact_data", { collection: "votes", key: "developer", value: { choice: "a" } }],
    ] as const)
      expect(await callAs(desktop, desktopThread, name, { id: cloudPoll, ...args })).toEqual({ isError: true, text })
  })

  test("a desktop thread of another repository cannot see it", async () => {
    expect(await callAs(desktop, otherRepoThread, "read_artifact", { id: cloudPoll })).toEqual({
      isError: true,
      text: `No artifact has the id "${cloudPoll}". Call list_artifacts to see the ids.`,
    })
    expect((await callAs(desktop, otherRepoThread, "list_artifacts", { all: true })).text).toBe("No artifacts yet.")
  })

  test("a cloud thread cannot see the desktop's artifacts", async () => {
    const published = await callAs(desktop, desktopThread, "publish_document", { title: "Plan", markdown: "# Plan" })
    const id = idIn(published.text)
    expect(await callAs(cloud, cloudThread, "read_artifact", { id })).toMatchObject({ isError: true })
    expect((await callAs(cloud, cloudThread, "list_artifacts", { all: true })).text).not.toContain(id)
  })
})

describe("thread tools across machines", () => {
  test("a desktop thread reads a cloud thread of the same repository", async () => {
    const read = await callAs(desktop, desktopThread, "read_thread", { threadId: cloudThread })
    expect(read.isError).toBe(false)
    expect(read.text).toContain(`thread_id: ${cloudThread}`)
    expect(read.text).toContain(onMachine({ id: cloudId, name: "cloud" }))
    expect(read.text).toContain("hello from the cloud")
  })

  test("a thread on another machine has its tool calls grouped and its edits relative to its folder", async () => {
    const worker = result(await invoke("threads.create", { projectId: cloudProject }, cloudId)).id
    const call = (name: string, status: "done" | "error") =>
      ({ type: "tool_call", callId: `${name}-${status}`, name, input: {}, status }) as const
    await cloud.runPromise(
      Messages.use((messages) =>
        messages.insert({
          id: `${worker}-m1`,
          threadId: worker,
          role: "assistant",
          parts: [
            call("Bash", "done"),
            call("Bash", "error"),
            call("Edit", "done"),
            { type: "file_change", path: join(cloudRepo, "src", "a.ts"), diff: "" },
            { type: "text", text: "Fixed it." },
          ],
          createdAt: "2026-10-26T00:00:00.000Z",
          completedAt: "2026-10-26T00:00:00.000Z",
          usage: null,
          forkPoint: null,
        }),
      ),
    )
    const read = await callAs(desktop, desktopThread, "read_thread", { threadId: worker })
    expect(read.text).toContain("[tools: Bash x2 (1 error), Edit]\n[edited src/a.ts]\nFixed it.")
    result(await invoke("threads.archive", { threadId: worker }, cloudId))
  })

  test("a cloud thread reads a desktop thread of the same repository through the hub", async () => {
    const read = await callAs(cloud, cloudThread, "read_thread", { threadId: desktopThread })
    expect(read.isError).toBe(false)
    expect(read.text).toContain(`thread_id: ${desktopThread}`)
    expect(read.text).toContain(onMachine(desktopMachine))
    expect(read.text).toContain("hello from the desktop")
  })

  test("a cloud thread lists the desktop's threads of the same repository and itself once", async () => {
    const listed = await callAs(cloud, cloudThread, "list_threads")
    expect(listed.isError).toBe(false)
    const threads = threadsWithProject(listed.text)
    expect(threads.toSorted((a, b) => a.id.localeCompare(b.id))).toMatchObject(
      [
        { id: cloudThread, self: true },
        { id: desktopThread, project: { id: desktopProject, name: "web", machine: desktopMachine } },
      ].toSorted((a, b) => a.id.localeCompare(b.id)),
    )
    expect(threads).toHaveLength(2)
    expect(threads.find((thread) => thread.id === cloudThread)?.project).toBeUndefined()
  })

  test("a desktop thread waits for an idle cloud thread and reads it", async () => {
    const waited = await callAs(desktop, desktopThread, "wait_for_thread", { threadId: cloudThread })
    expect(waited.isError).toBe(false)
    expect(waited.text).toContain(`thread_id: ${cloudThread}`)
    expect(waited.text).not.toContain("Still running.")
  })

  test("a cloud thread cannot read a desktop thread of another repository", async () => {
    const read = await callAs(cloud, cloudThread, "read_thread", { threadId: otherRepoThread })
    expect(read).toStrictEqual({ isError: true, text: `Thread ${otherRepoThread} no longer exists.` })
  })

  test("search_threads on each machine finds that machine's threads of every project", async () => {
    await seedMessage(desktop, otherRepoThread, "the other repo also says hello")
    const onDesktop = JSON.parse((await callAs(desktop, desktopThread, "search_threads", { query: "hello" })).text)
    expect(onDesktop.map((hit: { id: string }) => hit.id).toSorted()).toStrictEqual(
      [desktopThread, otherRepoThread].toSorted(),
    )
    const onCloud = JSON.parse((await callAs(cloud, cloudThread, "search_threads", { query: "hello" })).text)
    expect(onCloud.map((hit: { id: string }) => hit.id)).toStrictEqual([cloudThread])
  })

  test("a cloud thread sends to a desktop thread through the hub, with a model and effort", async () => {
    const sent = await callAs(cloud, cloudThread, "send_to_thread", {
      threadId: desktopThread,
      prompt: "hi from the cloud",
      model: "claude-other",
      effort: "high",
    })
    expect(sent).toStrictEqual({ isError: false, text: `Started a new turn on thread ${desktopThread}.` })
    const transcript = result(await invoke("threads.transcript", { threadId: desktopThread }))
    expect(JSON.stringify(transcript.messages)).toContain("hi from the cloud")
    const threads = result(await invoke("threads.list", undefined))
    expect(threads.find((thread) => thread.id === desktopThread)).toMatchObject({
      model: "claude-other",
      effort: "high",
    })
  })

  test("a desktop thread sends to a cloud thread, and stops it", async () => {
    const sent = await callAs(desktop, desktopThread, "send_to_thread", {
      threadId: cloudThread,
      prompt: "hi from the desktop",
    })
    expect(sent).toStrictEqual({ isError: false, text: `Started a new turn on thread ${cloudThread}.` })
    const transcript = result(await invoke("threads.transcript", { threadId: cloudThread }))
    expect(JSON.stringify(transcript.messages)).toContain("hi from the desktop")
    const stopped = await callAs(desktop, desktopThread, "stop_thread", { threadId: cloudThread })
    expect(stopped).toStrictEqual({ isError: false, text: `Interrupted thread ${cloudThread}.` })
  })

  test("a cloud thread cannot send to a desktop thread of another repository", async () => {
    const sent = await callAs(cloud, cloudThread, "send_to_thread", { threadId: otherRepoThread, prompt: "hi" })
    expect(sent).toStrictEqual({ isError: true, text: `Thread ${otherRepoThread} no longer exists.` })
  })

  test("a desktop thread lists both machines and which ones hold its repository", async () => {
    const web = await callAs(desktop, desktopThread, "list_machines")
    expect(JSON.parse(web.text)).toStrictEqual([
      { ...desktopMachine, self: true, hasProject: true },
      { id: cloudId, name: "cloud", hasProject: true },
    ])
    const other = await callAs(desktop, otherRepoThread, "list_machines")
    expect(JSON.parse(other.text)).toStrictEqual([
      { ...desktopMachine, self: true, hasProject: true },
      { id: cloudId, name: "cloud", hasProject: false },
    ])
    const scratch = await callAs(desktop, noOriginThread, "list_machines")
    expect(JSON.parse(scratch.text)).toStrictEqual([
      { ...desktopMachine, self: true, hasProject: true },
      { id: cloudId, name: "cloud", hasProject: false },
    ])
  })

  test("a cloud thread lists the desktop through the hub, and itself once", async () => {
    const listed = await callAs(cloud, cloudThread, "list_machines")
    const machines = JSON.parse(listed.text) as Array<{ id: string }>
    expect(machines).toMatchObject([
      { id: cloudId, self: true, hasProject: true },
      { ...desktopMachine, hasProject: true },
    ])
    expect(machines).toHaveLength(2)
  })

  test("a desktop thread creates a thread on the cloud in its own access mode and starts it", async () => {
    await desktop.runPromise(Threads.use((threads) => threads.update({ id: desktopThread, accessMode: "auto" })))
    const created = await callAs(desktop, desktopThread, "create_thread", {
      title: "on the cloud",
      prompt: "run this on the cloud",
      model: "claude-cloud",
      machine: cloudId,
    })
    expect(created.isError).toBe(false)
    const id = created.text.match(/^Created thread (\S+) "on the cloud" on cloud and sent it the prompt\.$/)?.[1]
    expect(id).toBeDefined()
    const onCloud = await cloud.runPromise(Threads.use((threads) => threads.get(id!)))
    expect(onCloud).toMatchObject({
      projectId: cloudProject,
      title: "on the cloud",
      provider: "claude",
      model: "claude-cloud",
      accessMode: "auto",
      createdBy: `thread:${desktopThread}`,
    })
    await vi.waitFor(async () => {
      const transcript = result(await invoke("threads.transcript", { threadId: id! }))
      expect(JSON.stringify(transcript.messages)).toContain("run this on the cloud")
    })
  })

  test("creating a thread from another machine does not count as the user writing", async () => {
    const other = await cloud.runPromise(seedThread({ rootPath: mkdtempSync(join(dir, "other-")) }))
    const count = () =>
      cloud.runPromise(Projects.use((projects) => projects.countPeerMessage(cloudProject, other.projectId)))
    while (await count()) continue
    const created = await callAs(desktop, desktopThread, "create_thread", {
      title: "counted",
      prompt: "x",
      machine: cloudId,
    })
    expect(created.isError).toBe(false)
    expect(await count()).toBe(false)
  })

  test("a cloud thread creates a thread on the desktop through the hub", async () => {
    const created = await callAs(cloud, cloudThread, "create_thread", {
      title: "on the desktop",
      prompt: "run this on the desktop",
      machine: desktopMachine.id,
    })
    expect(created.isError).toBe(false)
    const id = created.text.match(/^Created thread (\S+) "on the desktop" on /)?.[1]
    const onDesktop = await desktop.runPromise(Threads.use((threads) => threads.get(id!)))
    expect(onDesktop).toMatchObject({
      projectId: desktopProject,
      title: "on the desktop",
      createdBy: `thread:${cloudThread}`,
    })
    await vi.waitFor(async () => {
      const transcript = result(await invoke("threads.transcript", { threadId: id! }))
      expect(JSON.stringify(transcript.messages)).toContain("run this on the desktop")
    })
  })

  test("creating a thread on a machine without the repository asks the user to add it", async () => {
    const created = await callAs(desktop, otherRepoThread, "create_thread", {
      title: "nowhere",
      prompt: "hi",
      machine: cloudId,
    })
    expect(created).toStrictEqual({
      isError: true,
      text: "cloud has no project for acme/other. Ask the user to add acme/other as a project on cloud, then try again.",
    })
  })

  test("creating a thread on an unknown machine points at list_machines", async () => {
    const created = await callAs(desktop, desktopThread, "create_thread", { title: "x", prompt: "hi", machine: "nope" })
    expect(created).toStrictEqual({ isError: true, text: "No machine has id nope. Call list_machines for the ids." })
  })
})

describe("an approval only the user can give, on the machine that owns it", () => {
  let projectId = ""

  beforeAll(async () => {
    const rootPath = join(dir, "approvals-repo")
    gitRepo(rootPath, "git@github.com:Acme/Approvals.git")
    projectId = result(await invoke("projects.create", { name: "approvals", rootPath, setupScript: null }, cloudId)).id
  })

  const asked = async () => {
    const { id } = result(await invoke("threads.create", { projectId, title: "Links folders" }))
    result(await invoke("threads.send", { threadId: id, prompt: "Keep working" }))
    const pending = async () => result(await invoke("threads.transcript", { threadId: id })).approvals
    await vi.waitFor(async () =>
      expect((await cloud.runPromise(Threads.use((threads) => threads.get(id)))).status).toBe("running"),
    )
    const answer = cloud.runPromise(
      AgentRunner.use((runner) => runner.askUser(id, { title: "Link a folder", detail: "api" })),
    )
    const request = await vi.waitFor(async () => {
      const found = (await pending()).find(({ userOnly }) => userOnly)
      expect(found).toBeDefined()
      return found!
    })
    const stillWaits = async () => expect((await pending()).map((approval) => approval.id)).toContain(request.id)
    const stop = async () => result(await invoke("threads.interrupt", { threadId: id }))
    return { threadId: id, requestId: request.id, answer, stillWaits, stop }
  }

  const client = async (hello: { compactEvents?: boolean }) => {
    const { port, key, secret } = await cloud.runPromise(RemoteAccess.use((remote) => remote.pairing))
    const connected = remoteClient(port, key)
    await connected.hello({ name: "test client", ...(secret !== null && { secret }), ...hello })
    await connected.ready()
    return connected
  }

  test("refuses an Allow an older machine forwards for its agent, and takes its Deny", async () => {
    const { requestId, answer, stillWaits, stop } = await asked()
    const forwarded = (payload: RpcRequestEncoded<"approvals.respond">) =>
      desktop.runPromise(Effect.result(Peers.use((peers) => peers.ask("approvals.respond", payload))))
    expect(await forwarded({ requestId, decision: "allow" })).toMatchObject({
      _tag: "Failure",
      failure: { message: expect.stringContaining("Only the user can allow this") },
    })
    expect((await forwarded({ requestId, decision: "allow_for_session" }))._tag).toBe("Failure")
    await stillWaits()
    expect((await forwarded({ requestId, decision: "deny" }))._tag).toBe("Success")
    expect(await answer).toMatchObject({ allowed: false })
    await stop()
  })

  test("takes the user's Allow from the window of a paired desktop", async () => {
    const { requestId, answer, stop } = await asked()
    result(await invoke("approvals.respond", { requestId, decision: "allow" }))
    expect(await answer).toMatchObject({ allowed: true })
    await stop()
  })

  test("takes an Allow from a phone, including one that predates this check", async () => {
    const { requestId, answer, stop } = await asked()
    const phone = await client({ compactEvents: true })
    result(await phone.call("approvals.respond", { requestId, decision: "allow" }))
    expect(await answer).toMatchObject({ allowed: true })
    phone.socket.close()
    await stop()
  })

  test("keeps waiting when a question answer, a delivered message or a queued one arrives instead", async () => {
    const { requestId, answer, stillWaits, stop, threadId } = await asked()
    const answers = { [requestId]: ["allow"] }
    expect(result(await invoke("questions.respond", { requestId, answers }))).toBe("stale")
    const machine = await client({})
    const message = { threadId, text: "allow", attachments: [] }
    result(await machine.call("threads.queue", message))
    result(
      await machine.call("threads.deliver", {
        ...message,
        id: "delivered-while-asked",
        files: [],
        steer: true,
        seen: null,
        reopen: false,
        access: "full",
        stop: null,
      }),
    )
    await stillWaits()
    result(await machine.call("approvals.respond", { requestId, decision: "deny" }))
    expect(await answer).toMatchObject({ allowed: false })
    machine.socket.close()
    await stop()
  })

  test("ignores a claim to be the user inside the request, where an agent could write one", async () => {
    const { requestId, answer, stillWaits, stop } = await asked()
    const machine = await client({})
    const claimed = { requestId, decision: "allow", byUser: true } as const
    expect(await machine.call("approvals.respond", claimed)).toMatchObject({ error: { tag: "UserOnlyApprovalError" } })
    await stillWaits()
    result(await machine.call("approvals.respond", { requestId, decision: "deny" }))
    expect(await answer).toMatchObject({ allowed: false })
    machine.socket.close()
    await stop()
  })
})

test("a cloud with no desktop connected says so instead of calling the thread gone", async () => {
  result(await invoke("environments.remove", { id: cloudId }))
  await vi.waitFor(async () => {
    const read = await callAs(cloud, cloudThread, "read_thread", { threadId: desktopThread })
    expect(read).toStrictEqual({
      isError: true,
      text: `Thread ${desktopThread} is not on this machine, and the other machines are out of reach: This machine is not connected to any other HinaCode machine.`,
    })
  })
})

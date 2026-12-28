import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { mkdtempSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "@effect/vitest"
import { NodeServices } from "@effect/platform-node"
import { type Duration, Effect, Layer, ManagedRuntime, Scope } from "effect"
import { WebSocketServer, type WebSocket } from "ws"
import { defaultSettings } from "../../../shared/domain.ts"
import * as Db from "../../db/client.ts"
import * as Boat from "../boat/Boat.ts"
import { makeEventsLayer } from "../Events.ts"
import * as Secrets from "../Secrets.ts"
import * as Settings from "../Settings.ts"
import { decodeTar } from "./tar.ts"
import { TinyVm, layer } from "./TinyVm.ts"

const FAKE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])

interface FakeBoat {
  readonly url: string
  readonly created: () => number
  readonly resumes: () => number
  readonly stops: () => number
  readonly commands: ReadonlyArray<string>
  readonly requests: Array<string>
  readonly createBodies: ReadonlyArray<Record<string, unknown>>
  readonly hostRequests: ReadonlyArray<{
    readonly sandboxId: string
    readonly port: number
    readonly public: boolean
    readonly localhost: boolean
  }>
  readonly pushAudio: (sandboxId: string, payload: Uint8Array) => void
  readonly audioConnections: (sandboxId: string) => number
  readonly whenAudioConnected: (sandboxId: string, count: number) => Promise<void>
  readonly whenAudioClosed: (sandboxId: string) => Promise<void>
  readonly whenAudioConnectionsAtMost: (sandboxId: string, count: number) => Promise<void>
  readonly audioTokenFor: (sandboxId: string) => string | undefined
  readonly rejectAudioAuth: () => void
  readonly failAudioBootstrap: (stderr: string) => void
  readonly refuseSnapshots: () => void
  readonly setFailStop: (fail: boolean) => void
  readonly expireNextResume: () => void
}

const readBody = (request: IncomingMessage) =>
  new Promise<Buffer>((resolve) => {
    const chunks: Array<Buffer> = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => resolve(Buffer.concat(chunks)))
  })

const startFakeBoat: Effect.Effect<FakeBoat, never, Scope.Scope> = Effect.gen(function* () {
  const files = new Map<string, Buffer>()
  const commands: Array<string> = []
  const requests: Array<string> = []
  const createBodies: Array<Record<string, unknown>> = []
  const hostRequests: Array<{
    readonly sandboxId: string
    readonly port: number
    readonly public: boolean
    readonly localhost: boolean
  }> = []
  const audioTokens = new Map<string, string>()
  const audioClients = new Map<string, Set<WebSocket>>()
  const queuedAudio = new Map<string, Array<Uint8Array>>()
  const audioConnectWaiters = new Map<string, Array<{ readonly count: number; readonly resolve: () => void }>>()
  const audioCloseWaiters = new Map<string, Array<{ readonly count: number; readonly resolve: () => void }>>()
  const wsServer = new WebSocketServer({ noServer: true })
  let audioAuthRejected = false
  let audioBootstrapFailure: string | undefined
  let snapshotsRefused = false
  const states = new Map<string, string>()
  let created = 0
  let resumes = 0
  let stops = 0
  let failStop = false
  let expiredResume = false
  let base = ""
  const stateOf = (id: string) => states.get(id) ?? "ready"

  const sendJson = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { "content-type": "application/json" })
    response.end(JSON.stringify(body))
  }

  const handleCommand = (_sandboxId: string, response: ServerResponse, command: string) => {
    commands.push(command)
    if (command.includes("HINACODE_AUDIO_SUPERVISOR") && audioBootstrapFailure !== undefined) {
      const err = /'(\/tmp\/\.hinacode-[^']+\.err)'/.exec(command)?.[1] ?? ""
      const stderr = Buffer.from(audioBootstrapFailure)
      if (err) files.set(err, stderr)
      return sendJson(response, 200, {
        ok: true,
        type: "command.finished",
        success: false,
        exitCode: 1,
        timedOut: false,
        stdout: `hinacode-output-sizes 0 ${stderr.length}\n`,
      })
    }
    if (command.includes("bash -lc") && command.includes(".hinacode-")) {
      const out = /'(\/tmp\/\.hinacode-[^']+\.out)'/.exec(command)?.[1] ?? ""
      const err = /'(\/tmp\/\.hinacode-[^']+\.err)'/.exec(command)?.[1] ?? ""
      const stdout = command.includes("import -window root")
        ? FAKE_PNG
        : Buffer.from(command.includes("printf hello") ? "hello" : "")
      const stderr = Buffer.from(
        [...command.matchAll(/xdotool key --clearmodifiers ([^\s']+)/g)]
          .flatMap((match) => (match[1] ?? "").split("+"))
          .filter((name) => !/^0x[0-9a-f]+$/.test(name) && name !== "Caps_Lock")
          .map((name) => `(symbol) No such key name '${name}'. Ignoring it.\n`.repeat(2))
          .join(""),
      )
      if (stdout.length > 0) files.set(out, stdout)
      if (stderr.length > 0) files.set(err, stderr)
      else files.delete(err)
      const exitCode = command.includes("exit 7") ? 7 : 0
      return sendJson(response, 200, {
        ok: true,
        type: "command.finished",
        success: true,
        exitCode,
        timedOut: false,
        stdout: `hinacode-output-sizes ${stdout.length} ${stderr.length}\n`,
      })
    }
    if (command.includes("tar -cf")) {
      const tarPath = /tar -cf '([^']+)'/.exec(command)?.[1] ?? ""
      const tar = files.get("__seeded_tar__") ?? Buffer.alloc(0)
      files.set(tarPath, tar)
      return sendJson(response, 200, {
        ok: true,
        type: "command.finished",
        success: true,
        exitCode: 0,
        stdout: `${tar.length}\n`,
        stderr: "",
        timedOut: false,
      })
    }
    return sendJson(response, 200, {
      ok: true,
      type: "command.finished",
      success: true,
      exitCode: 0,
      stdout: "",
      stderr: "",
      timedOut: false,
    })
  }

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", base || "http://127.0.0.1")
      const route = url.pathname
      requests.push(`${request.method} ${route.replace(/^\/sandboxes\/[^/]+/, "/sandboxes/{id}")}`)
      if (route === "/signed") {
        const path = url.searchParams.get("path") ?? ""
        if (request.method === "PUT") {
          files.set(path, await readBody(request))
          response.writeHead(200)
          return response.end()
        }
        const bytes = files.get(path)
        if (bytes === undefined) {
          response.writeHead(404)
          return response.end()
        }
        response.writeHead(200)
        return response.end(bytes)
      }
      if (request.headers.authorization !== "Bearer test-key") {
        return sendJson(response, 401, {
          ok: false,
          type: "sandbox.error",
          status: 401,
          code: "unauthorized",
          message: "unauthorized",
          error: { code: "unauthorized", message: "unauthorized", status: 401 },
          requestId: "req_test",
        })
      }
      const bodyText = (await readBody(request)).toString()
      const body = bodyText === "" ? {} : (JSON.parse(bodyText) as Record<string, unknown>)
      if (request.method === "POST" && route === "/sandboxes") {
        createBodies.push(body)
        created += 1
        const id = `bx_fake${String(created).padStart(4, "0")}`
        states.set(id, "ready")
        return sendJson(response, 202, {
          ok: true,
          type: "sandbox.created",
          sandbox: { id, name: String(body["name"] ?? ""), state: "provisioning" },
        })
      }
      if (request.method === "GET" && route === "/sandboxes") {
        return sendJson(response, 200, {
          ok: true,
          type: "sandbox.list",
          sandboxes: [...states.entries()].map(([id, state]) => ({
            id,
            name: "hinacode-vm-test",
            state,
            labels: { hinacode: "1" },
          })),
        })
      }
      if (request.method === "GET" && route === "/saved-snapshots") {
        if (snapshotsRefused) return sendJson(response, 500, { ok: false, type: "sandbox.error" })
        return sendJson(response, 200, {
          ok: true,
          snapshots: [
            { name: "my-setup", status: "ready" },
            { name: "other", status: "ready" },
            { name: "wip", status: "saving" },
          ],
        })
      }
      if (request.method === "GET" && route === "/limits") {
        return sendJson(response, 200, {
          ok: true,
          type: "limits",
          canStart: true,
          currentLimits: { activeSandboxes: 100 },
        })
      }
      const sandbox = /^\/sandboxes\/([^/]+)(\/.*)?$/.exec(route)
      if (!sandbox) return sendJson(response, 404, { ok: false, type: "sandbox.error", message: "not found" })
      const sandboxId = sandbox[1] ?? ""
      const suffix = sandbox[2] ?? ""
      if (request.method === "GET" && suffix === "") {
        if (!states.has(sandboxId))
          return sendJson(response, 404, {
            ok: false,
            type: "sandbox.error",
            status: 404,
            code: "not_found",
            message: "sandbox not found",
            error: { code: "not_found", message: "sandbox not found", status: 404 },
            requestId: "req_test4040",
          })
        return sendJson(response, 200, {
          ok: true,
          type: "sandbox.info",
          sandbox: { id: sandboxId, name: "hinacode-vm-test", state: stateOf(sandboxId), labels: { hinacode: "1" } },
        })
      }
      if (request.method === "POST" && suffix === "/stop") {
        if (failStop)
          return sendJson(response, 500, {
            ok: false,
            type: "sandbox.error",
            status: 500,
            code: "internal",
            message: "stop exploded",
            error: { code: "internal", message: "stop exploded", status: 500 },
            requestId: "req_test5000",
          })
        stops += 1
        states.set(sandboxId, "archived")
        return sendJson(response, 202, { ok: true, type: "sandbox.stopping", id: sandboxId, status: "archiving" })
      }
      if (request.method === "POST" && suffix === "/resume") {
        if (expiredResume) {
          expiredResume = false
          return sendJson(response, 409, {
            ok: false,
            type: "sandbox.error",
            status: 409,
            code: "snapshot_data_expired",
            message: "snapshot data has expired",
            error: { code: "snapshot_data_expired", message: "snapshot data has expired", status: 409 },
            requestId: "req_test4090",
          })
        }
        resumes += 1
        states.set(sandboxId, "ready")
        return sendJson(response, 202, { ok: true, type: "sandbox.resuming", id: sandboxId, status: "resuming" })
      }
      if (request.method === "POST" && suffix === "/commands")
        return handleCommand(sandboxId, response, String(body["command"] ?? ""))
      if (request.method === "POST" && suffix === "/host") {
        const port = Number(body["port"] ?? 0)
        hostRequests.push({
          sandboxId,
          port,
          public: Boolean(body["public"]),
          localhost: Boolean(body["localhost"]),
        })
        return sendJson(response, 200, { ok: true, url: `${base}/hosted/${sandboxId}` })
      }
      if (request.method === "GET" && suffix === "/files") {
        const path = url.searchParams.get("path") ?? ""
        const bytes = files.get(path)
        if (bytes === undefined)
          return sendJson(response, 404, {
            ok: false,
            type: "sandbox.error",
            status: 404,
            code: "not_found",
            message: "file not found",
            error: { code: "not_found", message: "file not found", status: 404 },
            requestId: "req_test4041",
          })
        if (bytes.length > 5 * 1024 * 1024)
          return sendJson(response, 400, {
            ok: false,
            type: "sandbox.error",
            status: 400,
            code: "file_too_large",
            message: "file too large",
            error: { code: "file_too_large", message: "file too large", status: 400 },
            requestId: "req_test4001",
          })
        return sendJson(response, 200, {
          ok: true,
          type: "file.read",
          success: true,
          path,
          encoding: "base64",
          size: bytes.length,
          content: bytes.toString("base64"),
        })
      }
      if (request.method === "PUT" && suffix === "/files") {
        const path = String(body["path"] ?? "")
        const bytes = Buffer.from(String(body["content"] ?? ""), body["encoding"] === "base64" ? "base64" : "utf8")
        files.set(path, bytes)
        if (path.endsWith(".tar")) {
          try {
            const entries = decodeTar(bytes)
            const tokenEntry = entries.find((entry) => entry.type === "file" && entry.path === ".hinacode-audio.token")
            if (tokenEntry?.type === "file") {
              audioTokens.set(sandboxId, Buffer.from(tokenEntry.data).toString("utf8").trim())
            }
          } catch {}
        }
        return sendJson(response, 200, {
          ok: true,
          type: "file.written",
          success: true,
          path,
          encoding: body["encoding"] === "base64" ? "base64" : "utf8",
          size: bytes.length,
        })
      }
      if (request.method === "POST" && suffix === "/files/download-url") {
        return sendJson(response, 200, {
          ok: true,
          type: "file.download_url",
          url: `${base}/signed?path=${encodeURIComponent(String(body["path"] ?? ""))}`,
          method: "GET",
          path: String(body["path"] ?? ""),
          expiresAt: "2099-01-01T00:00:00Z",
        })
      }
      if (request.method === "POST" && suffix === "/files/upload-url") {
        return sendJson(response, 200, {
          ok: true,
          type: "file.upload_url",
          url: `${base}/signed?path=${encodeURIComponent(String(body["path"] ?? ""))}`,
          method: "PUT",
          path: String(body["path"] ?? ""),
          expiresAt: "2099-01-01T00:00:00Z",
        })
      }
      if (request.method === "POST" && suffix === "/desktop") {
        return sendJson(response, 200, {
          ok: true,
          type: "desktop.url",
          success: true,
          desktopUrl: `${base}/desktop-page#token=sekret`,
        })
      }
      return sendJson(response, 404, {
        ok: false,
        type: "sandbox.error",
        message: `unhandled ${request.method} ${route}`,
      })
    })()
  })

  server.on("upgrade", (request, socket, head) => {
    const parsed = new URL(request.url ?? "/", base || "http://127.0.0.1")
    const auth = request.headers.authorization ?? ""
    const matched = audioAuthRejected
      ? undefined
      : [...audioTokens.entries()].find(([, token]) => auth === `Bearer ${token}`)
    if (!parsed.pathname.endsWith("/audio") || matched === undefined) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
      return
    }
    const [sandboxId] = matched
    const encoding = parsed.searchParams.get("encoding") === "pcm" ? "pcm-s16le" : "opus"
    wsServer.handleUpgrade(request, socket, head, (ws) => {
      ws.send(JSON.stringify({ type: "format", encoding, sampleRate: 48_000, channels: 2, frameMs: 20 }))
      let clients = audioClients.get(sandboxId)
      if (clients === undefined) audioClients.set(sandboxId, (clients = new Set()))
      clients.add(ws)
      ws.once("close", () => {
        clients.delete(ws)
        const closeWaiters = audioCloseWaiters.get(sandboxId)
        if (closeWaiters !== undefined) {
          const remaining = closeWaiters.filter((w) => {
            if (clients.size <= w.count) {
              w.resolve()
              return false
            }
            return true
          })
          if (remaining.length === 0) audioCloseWaiters.delete(sandboxId)
          else audioCloseWaiters.set(sandboxId, remaining)
        }
      })
      const pending = queuedAudio.get(sandboxId)
      if (pending !== undefined) {
        queuedAudio.delete(sandboxId)
        pending.forEach((payload) => ws.send(payload))
      }
      const connectWaiters = audioConnectWaiters.get(sandboxId)
      if (connectWaiters !== undefined) {
        const remaining = connectWaiters.filter((w) => {
          if (clients.size >= w.count) {
            w.resolve()
            return false
          }
          return true
        })
        if (remaining.length === 0) audioConnectWaiters.delete(sandboxId)
        else audioConnectWaiters.set(sandboxId, remaining)
      }
    })
  })

  yield* Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const address = server.address()
            base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`
            resolve()
          })
        }),
    ),
    () =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            wsServer.close()
            server.close(() => resolve())
          }),
      ),
  )

  files.set("__seeded_tar__", Buffer.from("seeded-tar"))
  return {
    url: base,
    created: () => created,
    resumes: () => resumes,
    stops: () => stops,
    commands,
    requests,
    createBodies,
    hostRequests,
    pushAudio: (sandboxId, payload) => {
      const clients = audioClients.get(sandboxId)
      if (clients && clients.size > 0) {
        clients.forEach((ws) => ws.send(payload))
      } else {
        const pending = queuedAudio.get(sandboxId) ?? []
        pending.push(payload)
        queuedAudio.set(sandboxId, pending)
      }
    },
    audioConnections: (sandboxId) => audioClients.get(sandboxId)?.size ?? 0,
    whenAudioConnected: (sandboxId, count) => {
      if ((audioClients.get(sandboxId)?.size ?? 0) >= count) return Promise.resolve()
      return new Promise<void>((resolve) => {
        const list = audioConnectWaiters.get(sandboxId) ?? []
        list.push({ count, resolve })
        audioConnectWaiters.set(sandboxId, list)
      })
    },
    whenAudioClosed: (sandboxId) => {
      if ((audioClients.get(sandboxId)?.size ?? 0) === 0) return Promise.resolve()
      return new Promise<void>((resolve) => {
        const list = audioCloseWaiters.get(sandboxId) ?? []
        list.push({ count: 0, resolve })
        audioCloseWaiters.set(sandboxId, list)
      })
    },
    whenAudioConnectionsAtMost: (sandboxId, count) => {
      if ((audioClients.get(sandboxId)?.size ?? 0) <= count) return Promise.resolve()
      return new Promise<void>((resolve) => {
        const list = audioCloseWaiters.get(sandboxId) ?? []
        list.push({ count, resolve })
        audioCloseWaiters.set(sandboxId, list)
      })
    },
    audioTokenFor: (sandboxId) => audioTokens.get(sandboxId),
    rejectAudioAuth: () => {
      audioAuthRejected = true
    },
    failAudioBootstrap: (stderr) => {
      audioBootstrapFailure = stderr
    },
    refuseSnapshots: () => {
      snapshotsRefused = true
    },
    setFailStop: (fail) => {
      failStop = fail
    },
    expireNextResume: () => {
      expiredResume = true
    },
  }
})

const makeRuntime = (
  fake: FakeBoat,
  dir: string,
  env: Readonly<Record<string, string>> = {},
  tinyVmBoatSnapshot: string | null = null,
  audioLease?: Duration.Input,
) =>
  ManagedRuntime.make(
    Layer.unwrap(
      Effect.gen(function* () {
        const settings = yield* Settings.Settings
        yield* settings.set({
          experimental: { ...defaultSettings.experimental, tinyVm: true, tinyVmProvider: "boat", tinyVmBoatSnapshot },
        })
        const boat = Boat.layer({ BOAT_API_KEY: "test-key", BOAT_API_BASE: fake.url, ...env }).pipe(
          Layer.provide(Secrets.layer),
        )
        return layer(
          { configPath: join(dir, "no-sbx-login.json"), env: {} },
          dir,
          audioLease ? { audioLease } : undefined,
        ).pipe(Layer.provide(boat))
      }),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          Settings.layer(mkdtempSync(join(tmpdir(), "hinacode-boat-vm-settings-"))),
          makeEventsLayer(() => {}),
          Secrets.noKeyring,
        ).pipe(Layer.provideMerge(Db.layer(":memory:")), Layer.provide(NodeServices.layer)),
      ),
    ),
  )

it.effect("a boat VM starts, runs, clicks, stops into a snapshot and resumes on the next start", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fake = yield* startFakeBoat
      const dir = mkdtempSync(join(tmpdir(), "hinacode-boat-vm-"))
      const runtime = yield* Effect.acquireRelease(
        Effect.sync(() => makeRuntime(fake, dir)),
        (value) => Effect.promise(() => value.dispose()),
      )
      const run = <A, E>(effect: Effect.Effect<A, E, TinyVm>) => Effect.promise(() => runtime.runPromise(effect))

      const host = yield* run(TinyVm.use((vm) => vm.host))
      expect(host).toMatchObject({ status: "connected", provider: "boat", sandboxes: 0, maxSandboxes: 100 })

      const started = yield* run(TinyVm.use((vm) => vm.start("thread-1")))
      expect(started).toMatchObject({
        status: "running",
        provider: "boat",
        sandboxId: "bx_fake0001",
        template: "default",
        profile: "off",
        control: "agent",
      })
      expect(fake.created()).toBe(1)
      expect(fake.commands.some((command) => command.includes("apt-get"))).toBe(true)
      expect(JSON.parse(yield* Effect.promise(() => readFile(join(dir, "boat-sandboxes.json"), "utf8")))).toEqual({
        "thread-1": "bx_fake0001",
      })

      const exec = yield* run(
        TinyVm.use((vm) => vm.exec("thread-1", { command: "printf hello", timeoutSeconds: 30, background: false })),
      )
      expect(exec.exitCode).toBe(0)
      expect(Buffer.from(exec.stdout).toString()).toBe("hello")

      const shot = yield* run(TinyVm.use((vm) => vm.screenshot("thread-1")))
      expect(Buffer.from(shot)).toEqual(FAKE_PNG)

      yield* run(TinyVm.use((vm) => vm.act("thread-1", [{ type: "click", x: 10, y: 20, button: "left", clicks: 1 }])))
      expect(fake.commands.some((command) => command.includes("xdotool mousemove 10 20"))).toBe(true)

      const url = yield* run(TinyVm.use((vm) => vm.desktopUrl("thread-1")))
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/desktop\/[0-9a-f-]{36}$/)
      expect(url).not.toContain("sekret")
      const redirect = yield* Effect.promise(() => fetch(url, { redirect: "manual" }))
      expect(redirect.status).toBe(302)
      expect(redirect.headers.get("location")).toContain("overlay=0")
      expect(redirect.headers.get("location")?.endsWith("#token=sekret")).toBe(true)
      const replay = yield* Effect.promise(() => fetch(url, { redirect: "manual" }))
      expect(replay.status).toBe(404)

      yield* run(TinyVm.use((vm) => vm.stop("thread-1")))
      expect(fake.stops()).toBe(1)
      expect(yield* run(TinyVm.use((vm) => vm.get("thread-1")))).toEqual({ status: "none" })

      const resumed = yield* run(TinyVm.use((vm) => vm.start("thread-1")))
      expect(resumed).toMatchObject({ status: "running", provider: "boat", sandboxId: "bx_fake0001" })
      expect(fake.created()).toBe(1)
      expect(fake.resumes()).toBe(1)
    }),
  ),
)

it.effect("a click and the screenshot after it cost four boat requests", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fake = yield* startFakeBoat
      const dir = mkdtempSync(join(tmpdir(), "hinacode-boat-vm-"))
      const runtime = yield* Effect.acquireRelease(
        Effect.sync(() => makeRuntime(fake, dir)),
        (value) => Effect.promise(() => value.dispose()),
      )
      const run = <A, E>(effect: Effect.Effect<A, E, TinyVm>) => Effect.promise(() => runtime.runPromise(effect))
      yield* run(TinyVm.use((vm) => vm.start("thread-1")))
      fake.requests.length = 0

      yield* run(TinyVm.use((vm) => vm.act("thread-1", [{ type: "click", x: 10, y: 20, button: "left", clicks: 1 }])))
      expect(Buffer.from(yield* run(TinyVm.use((vm) => vm.screenshot("thread-1"))))).toEqual(FAKE_PNG)

      expect(fake.requests).toEqual([
        "POST /sandboxes/{id}/commands",
        "POST /sandboxes/{id}/commands",
        "GET /sandboxes/{id}/files",
        "POST /sandboxes/{id}/commands",
      ])
    }),
  ),
)

it.effect("a key name xdotool does not know fails like it does on sbx instead of reporting success", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fake = yield* startFakeBoat
      const dir = mkdtempSync(join(tmpdir(), "hinacode-boat-vm-"))
      const runtime = yield* Effect.acquireRelease(
        Effect.sync(() => makeRuntime(fake, dir)),
        (value) => Effect.promise(() => value.dispose()),
      )
      const run = <A, E>(effect: Effect.Effect<A, E, TinyVm>) => Effect.promise(() => runtime.runPromise(effect))
      yield* run(TinyVm.use((vm) => vm.start("thread-1")))

      expect(yield* run(TinyVm.use((vm) => vm.act("thread-1", [{ type: "key", keys: "Caps_Lock" }])))).toBe("done")
      const error = yield* run(
        Effect.flip(TinyVm.use((vm) => vm.act("thread-1", [{ type: "key", keys: "ctrl+capslock" }]))),
      )
      expect(error.message).toContain('Unknown key "capslock" in "ctrl+capslock"')
    }),
  ),
)

it.effect("inside a boat sandbox, every thread's VM is that sandbox, and stopping the VM leaves it running", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fake = yield* startFakeBoat
      const dir = mkdtempSync(join(tmpdir(), "hinacode-boat-vm-host-"))
      const runtime = yield* Effect.acquireRelease(
        Effect.sync(() => makeRuntime(fake, dir, { BOAT_ID: "bx_host" })),
        (value) => Effect.promise(() => value.dispose()),
      )
      const run = <A, E>(effect: Effect.Effect<A, E, TinyVm>) => Effect.promise(() => runtime.runPromise(effect))
      expect(yield* run(TinyVm.use((vm) => vm.start("thread-1")))).toMatchObject({
        status: "running",
        provider: "boat",
        sandboxId: "bx_host",
      })
      expect(yield* run(TinyVm.use((vm) => vm.start("thread-2")))).toMatchObject({ sandboxId: "bx_host" })
      expect(fake.created()).toBe(0)
      expect(fake.commands.some((command) => command.includes("apt-get"))).toBe(false)
      yield* run(TinyVm.use((vm) => vm.act("thread-1", [{ type: "click", x: 3, y: 4, button: "left", clicks: 1 }])))
      expect(fake.commands.some((command) => command.includes("xdotool mousemove 3 4"))).toBe(true)
      yield* run(TinyVm.use((vm) => vm.stop("thread-1")))
      expect(yield* run(TinyVm.use((vm) => vm.get("thread-1")))).toEqual({ status: "none" })
      expect(fake.stops()).toBe(0)
    }),
  ),
)

it.effect("concurrent starts keep every mapping, a failed stop keeps the VM, an expired snapshot is replaced", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fake = yield* startFakeBoat
      const dir = mkdtempSync(join(tmpdir(), "hinacode-boat-vm-race-"))
      const runtime = yield* Effect.acquireRelease(
        Effect.sync(() => makeRuntime(fake, dir)),
        (value) => Effect.promise(() => value.dispose()),
      )
      const run = <A, E>(effect: Effect.Effect<A, E, TinyVm>) => Effect.promise(() => runtime.runPromise(effect))

      const [first, second] = yield* Effect.promise(() =>
        Promise.all([
          runtime.runPromise(TinyVm.use((vm) => vm.start("thread-1"))),
          runtime.runPromise(TinyVm.use((vm) => vm.start("thread-2"))),
        ]),
      )
      expect(first).toMatchObject({ status: "running" })
      expect(second).toMatchObject({ status: "running" })
      const firstId = first.status === "running" ? first.sandboxId : ""
      const secondId = second.status === "running" ? second.sandboxId : ""
      expect(new Set([firstId, secondId])).toEqual(new Set(["bx_fake0001", "bx_fake0002"]))
      const map = JSON.parse(yield* Effect.promise(() => readFile(join(dir, "boat-sandboxes.json"), "utf8"))) as Record<
        string,
        string
      >
      expect(map).toEqual({ "thread-1": firstId, "thread-2": secondId })

      fake.setFailStop(true)
      yield* run(TinyVm.use((vm) => vm.stop("thread-1")))
      expect(yield* run(TinyVm.use((vm) => vm.get("thread-1")))).toMatchObject({ status: "running" })
      fake.setFailStop(false)
      yield* run(TinyVm.use((vm) => vm.stop("thread-1")))
      expect(yield* run(TinyVm.use((vm) => vm.get("thread-1")))).toEqual({ status: "none" })

      fake.expireNextResume()
      const replaced = yield* run(TinyVm.use((vm) => vm.start("thread-1")))
      expect(replaced).toMatchObject({ status: "running", sandboxId: "bx_fake0003" })
      expect(fake.created()).toBe(3)
      const nextMap = JSON.parse(
        yield* Effect.promise(() => readFile(join(dir, "boat-sandboxes.json"), "utf8")),
      ) as Record<string, string>
      expect(nextMap["thread-1"]).toBe("bx_fake0003")
    }),
  ),
)

const withVm = (
  snapshot: string | null,
  env: Readonly<Record<string, string>>,
  use: (
    fake: FakeBoat,
    run: <A, E>(effect: Effect.Effect<A, E, TinyVm>) => Effect.Effect<A>,
  ) => Effect.Effect<void, never, Scope.Scope>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fake = yield* startFakeBoat
      const dir = mkdtempSync(join(tmpdir(), "hinacode-boat-vm-snapshot-"))
      const runtime = yield* Effect.acquireRelease(
        Effect.sync(() => makeRuntime(fake, dir, env, snapshot)),
        (value) => Effect.promise(() => value.dispose()),
      )
      yield* use(fake, (effect) => Effect.promise(() => runtime.runPromise(effect)))
    }),
  )

it.effect("a new VM starts from the snapshot in settings, unless its start picks another or none", () =>
  withVm("my-setup", {}, (fake, run) =>
    Effect.gen(function* () {
      expect(yield* run(TinyVm.use((vm) => vm.host))).toMatchObject({ snapshots: ["my-setup", "other"] })
      yield* run(TinyVm.use((vm) => vm.start("thread-1")))
      yield* run(TinyVm.use((vm) => vm.start("thread-2", { template: "large", snapshot: "other" })))
      yield* run(TinyVm.use((vm) => vm.start("thread-3", { snapshot: null })))
      expect(fake.createBodies.map(({ type, from }) => ({ type, from }))).toEqual([
        { type: "default", from: "my-setup" },
        { type: "large", from: "other" },
        { type: "default", from: undefined },
      ])
    }),
  ),
)

it.effect("a snapshot that is not ready fails the start by name and creates nothing", () =>
  withVm("wip", {}, (fake, run) =>
    Effect.gen(function* () {
      const failed = yield* run(TinyVm.use((vm) => vm.start("thread-1")))
      expect(failed).toMatchObject({ status: "failed" })
      expect(failed.status === "failed" && failed.message).toContain(
        'no ready snapshot named "wip", so no sandbox was started. Ready snapshots: my-setup, other. Pick another in Settings > Experimental.',
      )
      expect(fake.created()).toBe(0)
    }),
  ),
)

it.effect("a stopped VM resumes its own disk even after its snapshot is gone", () =>
  withVm("my-setup", {}, (fake, run) =>
    Effect.gen(function* () {
      yield* run(TinyVm.use((vm) => vm.start("thread-1")))
      yield* run(TinyVm.use((vm) => vm.stop("thread-1")))
      expect(yield* run(TinyVm.use((vm) => vm.start("thread-1", { snapshot: "gone" })))).toMatchObject({
        status: "running",
        sandboxId: "bx_fake0001",
      })
      expect(fake.created()).toBe(1)
    }),
  ),
)

it.effect("the host stays connected and offers no snapshots when boat will not list them", () =>
  withVm(null, {}, (fake, run) =>
    Effect.gen(function* () {
      fake.refuseSnapshots()
      expect(yield* run(TinyVm.use((vm) => vm.host))).toMatchObject({ status: "connected", snapshots: null })
    }),
  ),
)

it.effect("inside a boat sandbox the host offers no snapshots, because the VM is that sandbox", () =>
  withVm(null, { BOAT_ID: "bx_host" }, (_fake, run) =>
    Effect.gen(function* () {
      expect(yield* run(TinyVm.use((vm) => vm.host))).toMatchObject({ status: "connected", snapshots: null })
    }),
  ),
)

it.effect("streams Opus and PCM audio from a boat VM over a published host port and honors auth and lease", () =>
  withVm(null, {}, (fake, run) =>
    Effect.gen(function* () {
      const started = yield* run(TinyVm.use((vm) => vm.start("thread-1")))
      if (started.status !== "running") throw new Error("VM did not start")

      const opus = Buffer.from([0xfc, 10, 20, 30])
      fake.pushAudio(started.sandboxId, opus)

      const first = yield* run(TinyVm.use((vm) => vm.audio("thread-1", -1)))
      expect(first.encoding).toBe("opus")
      expect(first.rate).toBe(48_000)
      expect(first.channels).toBe(2)
      expect(first.frameMs).toBe(20)
      expect(first.chunks).toHaveLength(1)
      expect(Buffer.from(first.chunks[0]!.data, "base64")).toEqual(opus)
      expect(fake.hostRequests).toEqual([{ sandboxId: started.sandboxId, port: 5901, public: true, localhost: true }])
      expect(fake.audioConnections(started.sandboxId)).toBe(1)
      const token = fake.audioTokenFor(started.sandboxId)
      expect(token).toMatch(/^[0-9a-f]{64}$/)
      expect(fake.commands.some((command) => token !== undefined && command.includes(token))).toBe(false)

      const nextOpus = Buffer.from([0xfc, 50, 60])
      const pending = Effect.runPromise(run(TinyVm.use((vm) => vm.audio("thread-1", first.chunks[0]!.sequence))))
      fake.pushAudio(started.sandboxId, nextOpus)
      const second = yield* Effect.promise(() => pending)
      expect(second.chunks).toHaveLength(1)
      expect(Buffer.from(second.chunks[0]!.data, "base64")).toEqual(nextOpus)

      const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0])
      const pcmPending = Effect.runPromise(run(TinyVm.use((vm) => vm.audio("thread-1", -1, "pcm-s16le"))))
      yield* Effect.promise(() => fake.whenAudioConnected(started.sandboxId, 2))
      fake.pushAudio(started.sandboxId, pcm)
      const third = yield* Effect.promise(() => pcmPending)
      expect(third.encoding).toBe("pcm-s16le")
      expect(Buffer.from(third.chunks[0]!.data, "base64")).toEqual(pcm)
      expect(fake.hostRequests).toHaveLength(1)

      yield* run(TinyVm.use((vm) => vm.stop("thread-1")))
      const afterStop = yield* run(Effect.flip(TinyVm.use((vm) => vm.audio("thread-1", -1))))
      expect(afterStop._tag).toBe("VmError")
    }),
  ),
)

it.effect("rejects boat audio immediately when the guest server answers 401", () =>
  withVm(null, {}, (fake, run) =>
    Effect.gen(function* () {
      yield* run(TinyVm.use((vm) => vm.start("thread-1")))
      fake.rejectAudioAuth()
      const error = yield* run(Effect.flip(TinyVm.use((vm) => vm.audio("thread-1", -1))))
      expect(error._tag).toBe("VmError")
      expect(error.message).toContain("rejected the session token")
    }),
  ),
)

it.effect("tears down a boat audio WebSocket after the viewer lease expires", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fake = yield* startFakeBoat
      const dir = mkdtempSync(join(tmpdir(), "hinacode-boat-vm-"))
      const runtime = yield* Effect.acquireRelease(
        Effect.sync(() => makeRuntime(fake, dir, {}, null, "120 millis")),
        (value) => Effect.promise(() => value.dispose()),
      )
      const run = <A, E>(effect: Effect.Effect<A, E, TinyVm>) => Effect.promise(() => runtime.runPromise(effect))
      const started = yield* run(TinyVm.use((vm) => vm.start("thread-1")))
      if (started.status !== "running") throw new Error("VM did not start")

      fake.pushAudio(started.sandboxId, Buffer.from([0xfc, 1, 2]))
      yield* run(TinyVm.use((vm) => vm.audio("thread-1", -1)))
      expect(fake.audioConnections(started.sandboxId)).toBe(1)

      yield* Effect.promise(() => fake.whenAudioClosed(started.sandboxId))
      expect(fake.audioConnections(started.sandboxId)).toBe(0)
    }),
  ),
)

it.effect(
  "keeps the shared boat host audio endpoint alive when one of two threads stops, and releases it after the last",
  () =>
    withVm(null, { BOAT_ID: "bx_host" }, (fake, run) =>
      Effect.gen(function* () {
        yield* run(TinyVm.use((vm) => vm.start("thread-1")))
        yield* run(TinyVm.use((vm) => vm.start("thread-2")))

        const firstChunk = Buffer.from([0xfc, 1, 2, 3])
        fake.pushAudio("bx_host", firstChunk)
        const t1 = yield* run(TinyVm.use((vm) => vm.audio("thread-1", -1)))
        expect(t1.chunks).toHaveLength(1)
        expect(fake.hostRequests).toHaveLength(1)

        const t2Pending = Effect.runPromise(run(TinyVm.use((vm) => vm.audio("thread-2", -1))))
        yield* Effect.promise(() => fake.whenAudioConnected("bx_host", 2))
        const secondChunk = Buffer.from([0xfc, 4, 5, 6])
        fake.pushAudio("bx_host", secondChunk)
        const t2 = yield* Effect.promise(() => t2Pending)
        expect(t2.chunks).toHaveLength(1)
        expect(fake.hostRequests).toHaveLength(1)

        yield* run(TinyVm.use((vm) => vm.stop("thread-1")))
        yield* Effect.promise(() => fake.whenAudioConnectionsAtMost("bx_host", 1))
        expect(fake.audioConnections("bx_host")).toBe(1)

        const t2NextPending = Effect.runPromise(run(TinyVm.use((vm) => vm.audio("thread-2", t2.chunks[0]!.sequence))))
        const thirdChunk = Buffer.from([0xfc, 7, 8, 9])
        fake.pushAudio("bx_host", thirdChunk)
        const t2Next = yield* Effect.promise(() => t2NextPending)
        expect(Buffer.from(t2Next.chunks[0]!.data, "base64")).toEqual(thirdChunk)

        yield* run(TinyVm.use((vm) => vm.start("thread-3")))
        const t3Pending = Effect.runPromise(run(TinyVm.use((vm) => vm.audio("thread-3", -1))))
        yield* Effect.promise(() => fake.whenAudioConnected("bx_host", 2))
        const fourthChunk = Buffer.from([0xfc, 10, 11, 12])
        fake.pushAudio("bx_host", fourthChunk)
        const t3 = yield* Effect.promise(() => t3Pending)
        expect(Buffer.from(t3.chunks[0]!.data, "base64")).toEqual(fourthChunk)
        expect(fake.hostRequests).toHaveLength(1)

        yield* run(TinyVm.use((vm) => vm.stop("thread-2")))
        yield* run(TinyVm.use((vm) => vm.stop("thread-3")))
        yield* Effect.promise(() => fake.whenAudioClosed("bx_host"))
        expect(fake.audioConnections("bx_host")).toBe(0)

        yield* run(TinyVm.use((vm) => vm.start("thread-4")))
        fake.pushAudio("bx_host", Buffer.from([0xfc, 13, 14, 15]))
        yield* run(TinyVm.use((vm) => vm.audio("thread-4", -1)))
        expect(fake.hostRequests).toHaveLength(2)
      }),
    ),
)

it.effect("never publishes port 5901 and keeps VM screen and control working when audio bootstrap fails", () =>
  withVm(null, {}, (fake, run) =>
    Effect.gen(function* () {
      yield* run(TinyVm.use((vm) => vm.start("thread-1")))
      fake.failAudioBootstrap("Port 5901 is already in use by another process.\n")

      const error = yield* run(Effect.flip(TinyVm.use((vm) => vm.audio("thread-1", -1))))
      expect(error._tag).toBe("VmError")
      expect(error.message).toContain("Port 5901 is already in use")
      expect(fake.hostRequests).toHaveLength(0)

      expect(yield* run(TinyVm.use((vm) => vm.get("thread-1")))).toMatchObject({ status: "running" })
      expect(Buffer.from(yield* run(TinyVm.use((vm) => vm.screenshot("thread-1"))))).toEqual(FAKE_PNG)
      expect(
        yield* run(TinyVm.use((vm) => vm.act("thread-1", [{ type: "click", x: 5, y: 6, button: "left", clicks: 1 }]))),
      ).toBe("done")
      expect(yield* run(TinyVm.use((vm) => vm.desktopUrl("thread-1")))).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/desktop\//)
    }),
  ),
)

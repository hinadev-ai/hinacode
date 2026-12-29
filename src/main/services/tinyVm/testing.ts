import { createHash, randomUUID } from "node:crypto"
import { mkdtempSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo, Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { VM_AUDIO_CHANNELS, VM_AUDIO_FRAME_MS, VM_AUDIO_PORT, VM_AUDIO_RATE } from "./audio.ts"
import { SCREENSHOT_SCRIPT } from "./TinyVm.ts"

export type RfbEvent =
  | { readonly type: "pointer"; readonly x: number; readonly y: number; readonly mask: number }
  | { readonly type: "key"; readonly keysym: number; readonly down: boolean }

const messageLength = (buffer: Buffer): number | undefined => {
  switch (buffer[0]) {
    case 0:
      return 20
    case 2:
      return buffer.length < 4 ? undefined : 4 + 4 * buffer.readUInt16BE(2)
    case 3:
      return 10
    case 4:
      return 8
    case 5:
      return 6
    case 6:
      return buffer.length < 8 ? undefined : 8 + buffer.readUInt32BE(4)
    default:
      throw new Error(`unknown RFB client message type ${buffer[0]}`)
  }
}

const takeMessages = (buffer: Buffer): { readonly events: Array<RfbEvent>; readonly rest: Buffer } => {
  const events: Array<RfbEvent> = []
  let rest = buffer
  for (;;) {
    if (rest.length === 0) break
    const length = messageLength(rest)
    if (length === undefined || rest.length < length) break
    if (rest[0] === 5)
      events.push({ type: "pointer", mask: rest[1]!, x: rest.readUInt16BE(2), y: rest.readUInt16BE(4) })
    if (rest[0] === 4) events.push({ type: "key", down: rest[1] === 1, keysym: rest.readUInt32BE(4) })
    rest = rest.subarray(length)
  }
  return { events, rest }
}

export const decodeClientMessages = (bytes: Uint8Array): Array<RfbEvent> => {
  const { events, rest } = takeMessages(Buffer.from(bytes))
  if (rest.length > 0) throw new Error(`${rest.length} trailing bytes`)
  return events
}

export const FAKE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
)

const decodeExecRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ script: Schema.String, detach: Schema.optional(Schema.Boolean) })),
)

const frame = (type: number, payload: Uint8Array) => {
  const header = Buffer.alloc(5)
  header[0] = type
  header.writeUInt32BE(payload.length, 1)
  return Buffer.concat([header, payload])
}

const serveRfb = (socket: Socket, head: Buffer, onEvent: (event: RfbEvent) => void) => {
  let buffer = head
  let stage: "version" | "security" | "init" | "messages" = "version"
  const step = () => {
    for (;;) {
      if (stage === "version" && buffer.length >= 12) {
        buffer = buffer.subarray(12)
        socket.write(Buffer.from([1, 1]))
        stage = "security"
      } else if (stage === "security" && buffer.length >= 1) {
        buffer = buffer.subarray(1)
        socket.write(Buffer.alloc(4))
        stage = "init"
      } else if (stage === "init" && buffer.length >= 1) {
        buffer = buffer.subarray(1)
        const name = Buffer.from("fake")
        const init = Buffer.alloc(24)
        init.writeUInt16BE(1280, 0)
        init.writeUInt16BE(800, 2)
        init.writeUInt32BE(name.length, 20)
        socket.write(Buffer.concat([init, name]))
        stage = "messages"
      } else if (stage === "messages") {
        const { events, rest } = takeMessages(buffer)
        events.forEach(onEvent)
        buffer = rest
        return
      } else return
    }
  }
  socket.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    step()
  })
  socket.on("error", () => {})
  socket.on("end", () => socket.end())
  socket.write("RFB 003.008\n")
  step()
}

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

const encodeWsFrame = (opcode: number, payload: Uint8Array): Buffer => {
  const header =
    payload.length < 126
      ? Buffer.from([0x80 | opcode, payload.length])
      : (() => {
          const buf = Buffer.alloc(4)
          buf[0] = 0x80 | opcode
          buf[1] = 126
          buf.writeUInt16BE(payload.length, 2)
          return buf
        })()
  return Buffer.concat([header, payload])
}

const serveAudioWs = (
  socket: Socket,
  head: Buffer,
  onReady: (encoding: "opus" | "pcm-s16le", send: (payload: Uint8Array) => void, close: () => void) => void,
  onClose: () => void,
) => {
  let buf: Buffer = Buffer.from(head)
  let upgraded = false
  const cleanup = () => {
    socket.off("data", onData)
  }
  const onData = (chunk: Buffer) => {
    if (upgraded) return
    buf = Buffer.concat([buf, chunk])
    const end = buf.indexOf("\r\n\r\n")
    if (end < 0) return
    const lines = buf.subarray(0, end).toString("latin1").split("\r\n")
    const target = lines[0]?.split(" ")[1] ?? "/audio"
    const parsed = new URL(target, "http://127.0.0.1")
    const headers = new Map<string, string>()
    for (const line of lines.slice(1)) {
      const colon = line.indexOf(":")
      if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim())
    }
    const key = headers.get("sec-websocket-key") ?? ""
    if (parsed.pathname !== "/audio" || key === "") {
      cleanup()
      socket.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
      return
    }
    const encoding: "opus" | "pcm-s16le" = parsed.searchParams.get("encoding") === "pcm" ? "pcm-s16le" : "opus"
    const accept = createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64")
    upgraded = true
    cleanup()
    const hello = Buffer.from(
      JSON.stringify({
        type: "format",
        encoding,
        sampleRate: VM_AUDIO_RATE,
        channels: VM_AUDIO_CHANNELS,
        frameMs: VM_AUDIO_FRAME_MS,
      }),
      "utf8",
    )
    socket.write(
      Buffer.concat([
        Buffer.from(
          `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
        ),
        encodeWsFrame(0x1, hello),
      ]),
    )
    socket.once("end", () => socket.destroy())
    socket.once("close", onClose)
    socket.resume()
    onReady(
      encoding,
      (payload) => {
        if (socket.writable) socket.write(encodeWsFrame(0x2, payload))
      },
      () => socket.destroy(),
    )
  }
  socket.on("data", onData)
  socket.on("error", () => {})
  if (buf.length > 0) onData(Buffer.alloc(0))
}

export interface FakeSbx {
  readonly url: string
  readonly token: string
  readonly configPath: string
  readonly sandboxes: Set<string>
  readonly created: () => number
  readonly createdTemplates: Array<string>
  readonly createdEnvs: Array<Readonly<Record<string, string>>>
  readonly execs: Array<{ readonly sandboxId: string; readonly script: string; readonly detach: boolean }>
  readonly uploads: Array<{ readonly sandboxId: string; readonly path: string; readonly bytes: Buffer }>
  readonly seedFile: (sandboxId: string, path: string, bytes: Uint8Array) => void
  readonly fileAt: (sandboxId: string, path: string) => Buffer | undefined
  readonly inputs: Array<{ readonly sandboxId: string; readonly event: RfbEvent }>
  readonly audioTunnels: Array<{
    readonly sandboxId: string
    readonly passive: boolean
    readonly encoding: "opus" | "pcm-s16le"
  }>
  readonly pushAudio: (sandboxId: string, payload: Uint8Array) => void
  readonly audioConnections: (sandboxId: string) => number
  readonly whenAudioConnected: (sandboxId: string, count: number) => Promise<void>
  readonly whenAudioClosed: (sandboxId: string) => Promise<void>
  readonly disableAudio: () => void
  readonly expire: (id: string) => void
  readonly stallExecs: (scriptFragment: string) => void
  readonly whenRemoved: (id: string) => Promise<void>
}

const fileKey = (sandboxId: string, path: string) => `${sandboxId}:${path}`

const readBody = (request: IncomingMessage) =>
  new Promise<Buffer>((resolve, reject) => {
    const chunks: Array<Buffer> = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => resolve(Buffer.concat(chunks)))
    request.on("error", reject)
  })

const json = (response: ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(body))
}

export const startFakeSbx = Effect.acquireRelease(
  Effect.callback<{ readonly fake: FakeSbx; readonly close: () => void }>((resume) => {
    const token = `token-${randomUUID()}`
    const sandboxes = new Set<string>()
    const execs: Array<FakeSbx["execs"][number]> = []
    const inputs: Array<FakeSbx["inputs"][number]> = []
    const uploads: Array<FakeSbx["uploads"][number]> = []
    const createdTemplates: Array<string> = []
    const createdEnvs: Array<Readonly<Record<string, string>>> = []
    const files = new Map<string, Buffer>()
    const sockets = new Set<Socket>()
    const audioTunnels: Array<{
      readonly sandboxId: string
      readonly passive: boolean
      readonly encoding: "opus" | "pcm-s16le"
    }> = []
    const audioClients = new Map<string, Set<(payload: Uint8Array) => void>>()
    const queuedAudio = new Map<string, Array<Uint8Array>>()
    const audioConnectWaiters = new Map<string, Array<{ readonly count: number; readonly resolve: () => void }>>()
    const audioCloseWaiters = new Map<string, Array<() => void>>()
    let audioEnabled = true
    const removals = new Map<string, PromiseWithResolvers<void>>()
    const removalOf = (id: string) => {
      let removal = removals.get(id)
      if (removal === undefined) removals.set(id, (removal = Promise.withResolvers<void>()))
      return removal
    }
    const stalledFragments: Array<string> = []
    let created = 0

    const server = createServer(async (request, response) => {
      if (request.headers.authorization !== `Bearer ${token}`) return json(response, 401, { error: "unauthorized" })
      const path = new URL(request.url ?? "/", "http://fake").pathname
      const body = await readBody(request)
      if (request.method === "GET" && path === "/v1/status") {
        return json(response, 200, { version: "fake", sandboxes: sandboxes.size, max_sandboxes: 64 })
      }
      if (request.method === "GET" && path === "/v1/templates") {
        return json(response, 200, [
          { name: "default", cpus: 2, memory_mib: 8192, disk_gib: 16 },
          { name: "browser", cpus: 2, memory_mib: 2048, disk_gib: 16 },
        ])
      }
      if (request.method === "POST" && path === "/v1/sandboxes") {
        const createBody = JSON.parse(body.toString() || "{}") as { template?: string; env?: Record<string, string> }
        const requested = createBody.template ?? "default"
        if (requested !== "default" && requested !== "browser") {
          return json(response, 404, { error: `template ${requested} not found` })
        }
        createdTemplates.push(requested)
        createdEnvs.push(createBody.env ?? {})
        const id = `sb-${randomUUID().slice(0, 8)}`
        sandboxes.add(id)
        created++
        return json(response, 201, { id, template: requested, cpus: 2, memory_mib: 2048, ttl: "1h0m0s" })
      }
      const match = /^\/v1\/sandboxes\/([^/]+)(\/exec|\/files)?$/.exec(path)
      const id = match?.[1]
      if (id === undefined) return json(response, 404, { error: "not found" })
      if (!sandboxes.has(id)) return json(response, 404, { error: `sandbox ${id} not found` })
      if (match?.[2] === "/files") {
        const guestPath = new URL(request.url ?? "/", "http://fake").searchParams.get("path") ?? ""
        if (request.method === "PUT") {
          uploads.push({ sandboxId: id, path: guestPath, bytes: body })
          files.set(fileKey(id, guestPath), body)
          response.writeHead(204).end()
          return
        }
        if (request.method === "GET") {
          const bytes = files.get(fileKey(id, guestPath))
          if (bytes === undefined) return json(response, 404, { error: `no such file: ${guestPath}` })
          response.writeHead(200, { "content-type": "application/x-tar" }).end(bytes)
          return
        }
      }
      if (match?.[2] === undefined && request.method === "GET") return json(response, 200, { id, template: "default" })
      if (match?.[2] === undefined && request.method === "DELETE") {
        sandboxes.delete(id)
        removalOf(id).resolve()
        response.writeHead(204).end()
        return
      }
      const exec = decodeExecRequest(body.toString())
      if (Option.isNone(exec)) return json(response, 400, { error: "invalid exec request" })
      const { script, detach = false } = exec.value
      execs.push({ sandboxId: id, script, detach })
      if (stalledFragments.some((fragment) => script.includes(fragment))) return
      response.writeHead(200, { "content-type": "application/octet-stream" })
      if (detach) {
        response.end(frame(3, Buffer.from(JSON.stringify({ exit_code: 0, pid: 4242, log: "/tmp/sbx-4242.log" }))))
      } else if (/^exit \d+$/.test(script)) {
        const exitCode = Number(script.slice("exit ".length))
        response.end(
          Buffer.concat([
            frame(2, Buffer.from(script)),
            frame(3, Buffer.from(JSON.stringify({ exit_code: exitCode }))),
          ]),
        )
      } else if (script === SCREENSHOT_SCRIPT) {
        response.end(Buffer.concat([frame(1, FAKE_PNG), frame(3, Buffer.from(JSON.stringify({ exit_code: 0 })))]))
      } else {
        response.end(
          Buffer.concat([frame(1, Buffer.from(script)), frame(3, Buffer.from(JSON.stringify({ exit_code: 0 })))]),
        )
      }
    })

    server.on("connection", (socket) => {
      sockets.add(socket)
      socket.once("close", () => sockets.delete(socket))
    })
    server.on("upgrade", (request: IncomingMessage, socket: Socket, head: Buffer) => {
      const url = new URL(request.url ?? "/", "http://fake")
      const id = /^\/v1\/sandboxes\/([^/]+)\/tcp$/.exec(url.pathname)?.[1]
      const refuse = (status: string, error: string) => {
        const payload = JSON.stringify({ error })
        socket.end(
          `HTTP/1.1 ${status}\r\nContent-Type: application/json\r\nContent-Length: ${payload.length}\r\n\r\n${payload}`,
        )
      }
      if (request.headers.authorization !== `Bearer ${token}`) return refuse("401 Unauthorized", "unauthorized")
      if (id === undefined || !sandboxes.has(id)) return refuse("404 Not Found", `sandbox ${id} not found`)
      const port = url.searchParams.get("port")
      if (port === String(VM_AUDIO_PORT)) {
        if (!audioEnabled) return refuse("502 Bad Gateway", "nothing is listening on port 5901 inside the sandbox")
        const passive = url.searchParams.get("passive") === "1"
        socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n")
        let sender: ((payload: Uint8Array) => void) | undefined
        serveAudioWs(
          socket,
          head,
          (encoding, send) => {
            audioTunnels.push({ sandboxId: id, passive, encoding })
            sender = send
            let set = audioClients.get(id)
            if (set === undefined) audioClients.set(id, (set = new Set()))
            set.add(send)
            const pending = queuedAudio.get(id)
            if (pending !== undefined) {
              queuedAudio.delete(id)
              pending.forEach(send)
            }
            const waiters = audioConnectWaiters.get(id)
            if (waiters !== undefined) {
              const remaining = waiters.filter((w) => {
                if (set.size >= w.count) {
                  w.resolve()
                  return false
                }
                return true
              })
              if (remaining.length === 0) audioConnectWaiters.delete(id)
              else audioConnectWaiters.set(id, remaining)
            }
          },
          () => {
            if (sender !== undefined) audioClients.get(id)?.delete(sender)
            if ((audioClients.get(id)?.size ?? 0) === 0) {
              const waiters = audioCloseWaiters.get(id)
              audioCloseWaiters.delete(id)
              waiters?.forEach((resolve) => resolve())
            }
          },
        )
        return
      }
      if (port !== "5900") return refuse("502 Bad Gateway", "connection refused")
      socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n")
      serveRfb(socket, head, (event) => inputs.push({ sandboxId: id, event }))
    })

    server.listen(0, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      const configPath = join(mkdtempSync(join(tmpdir(), "kk-sbx-")), "config.json")
      writeFileSync(configPath, JSON.stringify({ url, token }))
      resume(
        Effect.succeed({
          fake: {
            url,
            token,
            configPath,
            sandboxes,
            created: () => created,
            createdTemplates,
            createdEnvs,
            execs,
            uploads,
            seedFile: (sandboxId, path, bytes) => void files.set(fileKey(sandboxId, path), Buffer.from(bytes)),
            fileAt: (sandboxId, path) => files.get(fileKey(sandboxId, path)),
            inputs,
            audioTunnels,
            pushAudio: (sandboxId, pcm) => {
              const clients = audioClients.get(sandboxId)
              if (clients && clients.size > 0) {
                clients.forEach((send) => send(pcm))
              } else {
                const pending = queuedAudio.get(sandboxId) ?? []
                pending.push(pcm)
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
                list.push(resolve)
                audioCloseWaiters.set(sandboxId, list)
              })
            },
            disableAudio: () => {
              audioEnabled = false
            },
            expire: (id) => void sandboxes.delete(id),
            stallExecs: (scriptFragment) => void stalledFragments.push(scriptFragment),
            whenRemoved: (id) => removalOf(id).promise,
          },
          close: () => {
            sockets.forEach((socket) => socket.destroy())
            server.close()
          },
        }),
      )
    })
  }),
  ({ close }) => Effect.sync(close),
).pipe(Effect.map(({ fake }) => fake))

export class FakeSbxServer extends Context.Service<FakeSbxServer, FakeSbx>()("test/FakeSbxServer") {}

export const fakeSbxLayer = Layer.effect(FakeSbxServer, startFakeSbx)

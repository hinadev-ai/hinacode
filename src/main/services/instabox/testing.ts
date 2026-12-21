import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo, Socket } from "node:net"
import { encodeKey, generateKeyPair } from "../../../shared/noise.ts"

export const API_KEY = "ibk_test"

export const HOST_KEY = encodeKey(generateKeyPair().publicKey)
export const PAIRING_SECRET = "instabox-pairing-secret"
export const PAIR_OUTPUT = [
  "HinaCode cloud 0.3.0",
  "Pair a desktop: Settings > Connections > Add environment, with one of:",
  `  hinacode://connect?host=10.0.0.2&port=48081&key=${HOST_KEY}&secret=${PAIRING_SECRET}`,
  "",
].join("\n")

interface FakeMachineRecord {
  id: string
  name: string
  state: string
  metadata: Record<string, string>
  templateId: string
}

interface FakeOperation {
  id: string
  machineId: string
  type: string
  pollsLeft: number
  finish: () => void
}

interface ExecOutput {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

export interface PublishedPort {
  readonly machineId: string
  readonly port: number
  readonly name: string
}

export interface FakeInstabox {
  readonly baseUrl: string
  readonly createBodies: Array<Record<string, unknown>>
  readonly commands: Array<string>
  readonly files: Map<string, Buffer>
  readonly deleted: Array<string>
  readonly deleteConfirmHeaders: Array<string | undefined>
  readonly started: Array<string>
  readonly stopped: Array<string>
  readonly ports: Array<PublishedPort>
  readonly seedMachine: (state: string, metadata?: Record<string, string>) => string
  readonly failNextCreate: (failure: { readonly status: number; readonly code: string }) => void
  readonly setExecOutput: (output: ExecOutput) => void
  readonly setOperationPolls: (polls: number) => void
  readonly lastCreatedId: () => string | undefined
  readonly machineIds: () => ReadonlyArray<string>
  readonly close: () => Promise<void>
}

const readRequestBody = (request: IncomingMessage) =>
  new Promise<Buffer>((resolve, reject) => {
    const chunks: Array<Buffer> = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => resolve(Buffer.concat(chunks)))
    request.on("error", reject)
  })

const sendJson = (response: ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(body))
}

const sendError = (response: ServerResponse, status: number, code: string, message = code) =>
  sendJson(response, status, {
    error: { code, message, requestId: `req_${code}`, retryable: false, operationId: null },
  })

const parseJsonBody = (body: Buffer): Record<string, unknown> => {
  if (body.length === 0) return {}
  try {
    const parsed: unknown = JSON.parse(body.toString())
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const header = (request: IncomingMessage, name: string) => {
  const value = request.headers[name]
  return Array.isArray(value) ? value[0] : value
}

const letters = (n: number) => {
  let out = ""
  let rest = n
  do {
    out = String.fromCharCode(97 + (rest % 26)) + out
    rest = Math.floor(rest / 26)
  } while (rest > 0)
  return out
}

const machineIdOf = (n: number) => `m_${letters(n).padStart(26, "a")}`

const machineJson = (machine: FakeMachineRecord) => ({
  id: machine.id,
  name: machine.name,
  state: machine.state,
  operationId: null,
  template: { id: machine.templateId, version: "2026-12-01.1", digest: "sha256:fake" },
  spec: { vcpus: 4, memMiB: 8192, persistentDiskGiB: 20, rootDiskGiB: 20 },
  runtime: { ready: machine.state === "running" },
  autoSuspendAfterSeconds: null,
  metadata: machine.metadata,
  createdAt: "2026-12-01T00:00:00Z",
})

export const startFakeInstabox = (): Promise<FakeInstabox> =>
  new Promise((resolve) => {
    const machines = new Map<string, FakeMachineRecord>()
    const operations = new Map<string, FakeOperation>()
    const files = new Map<string, Buffer>()
    const createBodies: Array<Record<string, unknown>> = []
    const commands: Array<string> = []
    const deleted: Array<string> = []
    const deleteConfirmHeaders: Array<string | undefined> = []
    const started: Array<string> = []
    const stopped: Array<string> = []
    const ports: Array<PublishedPort> = []
    const sockets = new Set<Socket>()
    let execOutput: ExecOutput = { stdout: PAIR_OUTPUT, stderr: "", exitCode: 0 }
    let operationPolls = 0
    let nextCreateFailure: { status: number; code: string } | null = null
    let machineCount = 0
    let operationCount = 0
    let lastCreated: string | undefined

    const newMachine = (
      state: string,
      metadata: Record<string, string>,
      name?: string,
      templateId = "agent-browser",
    ) => {
      machineCount += 1
      const id = machineIdOf(machineCount)
      machines.set(id, { id, name: name ?? `box-${machineCount}`, state, metadata, templateId })
      return id
    }

    const operationJson = (operation: FakeOperation) => ({
      id: operation.id,
      machineId: operation.machineId,
      type: operation.type,
      state: operation.pollsLeft === 0 ? "succeeded" : "running",
      error: null,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    })

    const startOperation = (machineId: string, type: string, finish: () => void) => {
      operationCount += 1
      const operation = { id: `op_${letters(operationCount).padStart(26, "a")}`, machineId, type, pollsLeft: 0, finish }
      operations.set(operation.id, operation)
      operation.pollsLeft = operationPolls
      if (operationPolls === 0) finish()
      return operationJson(operation)
    }

    const findMachine = (idOrName: string) =>
      machines.get(idOrName) ?? [...machines.values()].find((machine) => machine.name === idOrName)

    const server = createServer(async (request, response) => {
      const requestUrl = new URL(request.url ?? "/", "http://fake")
      const path = requestUrl.pathname
      const method = request.method ?? "GET"
      const body = await readRequestBody(request)

      const bearer = header(request, "authorization")?.replace(/^Bearer /, "")
      const key = header(request, "x-api-key") ?? bearer
      if (key === undefined || key === "") return sendError(response, 401, "missing_key")
      if (key !== API_KEY) return sendError(response, 401, "invalid_key")

      const needsIdempotency =
        (method === "POST" && (path === "/v1/machines" || /\/(start|stop)$/.test(path))) || method === "DELETE"
      if (needsIdempotency && (header(request, "idempotency-key") ?? "") === "")
        return sendError(response, 400, "bad_request", "Idempotency-Key header is required")

      if (path === "/v1/templates" && method === "GET")
        return sendJson(response, 200, {
          templates: [
            {
              id: "agent-browser",
              version: "2026-12-01.1",
              description: "Docker, Python (uv), Go, Rust, Claude Code, Codex and the desktop",
              creatable: true,
              latest: true,
              default: true,
            },
            { id: "agent-browser", version: "2026-10-01.1", description: "older", creatable: true, latest: false },
            { id: "ci", version: "2026-12-01.1", description: "Headless CI", creatable: true, latest: true },
            { id: "internal", version: "2026-12-01.1", description: null, creatable: false, latest: true },
          ],
        })

      if (path === "/v1/snapshots" && method === "GET")
        return sendJson(response, 200, {
          snapshots: [
            { id: "snap_ready", name: "warm", status: "ready" },
            { id: "snap_busy", name: "saving", status: "creating" },
          ],
        })

      const operationMatch = /^\/v1\/operations\/([^/]+)$/.exec(path)
      if (operationMatch !== null && method === "GET") {
        const operation = operations.get(decodeURIComponent(operationMatch[1] ?? ""))
        if (operation === undefined) return sendError(response, 404, "not_found")
        if (operation.pollsLeft > 0) {
          operation.pollsLeft -= 1
          if (operation.pollsLeft === 0) operation.finish()
        }
        return sendJson(response, 200, operationJson(operation))
      }

      if (path === "/v1/machines" && method === "GET") {
        const all = [...machines.values()]
        const limit = Number(requestUrl.searchParams.get("limit") ?? "50")
        const offset = Number(requestUrl.searchParams.get("cursor") ?? "0")
        const end = offset + limit
        return sendJson(response, 200, {
          machines: all.slice(offset, end).map(machineJson),
          nextCursor: end < all.length ? String(end) : null,
        })
      }

      if (path === "/v1/machines" && method === "POST") {
        const json = parseJsonBody(body)
        createBodies.push(json)
        if (nextCreateFailure !== null) {
          const { status, code } = nextCreateFailure
          nextCreateFailure = null
          return sendError(response, status, code)
        }
        const metadata = (json["metadata"] ?? {}) as Record<string, string>
        const name = typeof json["name"] === "string" ? json["name"] : undefined
        const templateId = typeof json["templateId"] === "string" ? json["templateId"] : "agent-browser"
        const id = newMachine("creating", metadata, name, templateId)
        lastCreated = id
        const operation = startOperation(id, "create", () => {
          const machine = machines.get(id)
          if (machine !== undefined) machine.state = "running"
        })
        return sendJson(response, 202, operation)
      }

      const machineMatch = /^\/v1\/machines\/([^/]+)(\/.*)?$/.exec(path)
      if (machineMatch === null) return sendError(response, 404, "not_found", "route not found")
      const machine = findMachine(decodeURIComponent(machineMatch[1] ?? ""))
      if (machine === undefined) return sendError(response, 404, "not_found", "machine not found")
      const suffix = machineMatch[2] ?? ""

      if (suffix === "" && method === "GET") return sendJson(response, 200, machineJson(machine))

      if (suffix === "" && method === "DELETE") {
        const confirm = header(request, "x-confirm-delete")
        deleteConfirmHeaders.push(confirm)
        if (confirm !== machine.id && confirm !== machine.name)
          return sendError(response, 409, "delete_confirmation_required", `send X-Confirm-Delete: ${machine.id}`)
        machine.state = "deleting"
        return sendJson(
          response,
          202,
          startOperation(machine.id, "delete", () => {
            deleted.push(machine.id)
            machines.delete(machine.id)
          }),
        )
      }

      if (suffix === "/start" && method === "POST") {
        started.push(machine.id)
        machine.state = "starting"
        return sendJson(
          response,
          202,
          startOperation(machine.id, "start", () => {
            machine.state = "running"
          }),
        )
      }

      if (suffix === "/stop" && method === "POST") {
        if (machine.state !== "running") return sendError(response, 409, "machine_not_running")
        stopped.push(machine.id)
        machine.state = "stopping"
        return sendJson(
          response,
          202,
          startOperation(machine.id, "stop", () => {
            machine.state = "stopped"
          }),
        )
      }

      if (suffix === "/exec" && method === "POST") {
        if (machine.state !== "running") return sendError(response, 409, "machine_not_running")
        const json = parseJsonBody(body)
        const cmd = typeof json["cmd"] === "string" ? json["cmd"] : ""
        commands.push(cmd)
        const output = cmd.includes("hinacode pair") ? execOutput : { stdout: "", stderr: "", exitCode: 0 }
        return sendJson(response, 200, { ...output, timedOut: false, truncated: false })
      }

      if (suffix === "/files" && method === "PUT") {
        files.set(requestUrl.searchParams.get("path") ?? "", body)
        return sendJson(response, 200, { path: requestUrl.searchParams.get("path"), size: body.length })
      }

      if (suffix === "/ports" && method === "POST") {
        const json = parseJsonBody(body)
        const port = typeof json["port"] === "number" ? json["port"] : 0
        const name = typeof json["name"] === "string" ? json["name"] : ""
        ports.push({ machineId: machine.id, port, name })
        return sendJson(response, 201, {
          id: `pv-${machine.id.slice(2)}`,
          machineId: machine.id,
          port,
          name,
          url: `https://${port}-${machine.id.slice(2)}.instabox.test`,
          createdAt: "2026-12-01T00:00:00Z",
        })
      }

      return sendError(response, 404, "not_found", "route not found")
    })

    server.on("connection", (socket) => {
      sockets.add(socket)
      socket.once("close", () => sockets.delete(socket))
    })

    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        createBodies,
        commands,
        files,
        deleted,
        deleteConfirmHeaders,
        started,
        stopped,
        ports,
        seedMachine: (state, metadata = {}) => newMachine(state, metadata),
        failNextCreate: (failure) => {
          nextCreateFailure = failure
        },
        setExecOutput: (output) => {
          execOutput = output
        },
        setOperationPolls: (polls) => {
          operationPolls = polls
        },
        lastCreatedId: () => lastCreated,
        machineIds: () => [...machines.keys()],
        close: () =>
          new Promise<void>((done) => {
            sockets.forEach((socket) => socket.destroy())
            server.close(() => done())
          }),
      })
    })
  })

export const withFakeInstabox = async (run: (fake: FakeInstabox) => Promise<void>) => {
  const fake = await startFakeInstabox()
  try {
    await run(fake)
  } finally {
    await fake.close()
  }
}

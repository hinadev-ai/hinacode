import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import type { RunTurnInput } from "../../../shared/agent.ts"
import { SAKANA_KEY_SECRET } from "../../../shared/providers.ts"
import { Secrets } from "../../services/Secrets.ts"
import { probe } from "./client.ts"
import { SakanaProvider } from "./index.ts"
import { sakanaDependencies } from "./testing.ts"

const VALID_KEY = "fish_valid_saved_key"
const CLI_KEY = "fish_valid_cli_key"
const ACCEPTED_KEYS = new Set([VALID_KEY, CLI_KEY])

interface MessagesRequest {
  readonly model: string
  readonly key: string | undefined
  readonly keyInArgv: boolean
}

const requests: Array<MessagesRequest> = []

const sse = (response: ServerResponse, model: string) => {
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "pong" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  ]
  response.writeHead(200, { "content-type": "text/event-stream" })
  for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  response.end()
}

const commandLines = () => spawnSync("ps", ["-A", "-ww", "-o", "args="], { encoding: "utf8" }).stdout

const readBody = (request: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let text = ""
    request.setEncoding("utf8")
    request.on("data", (chunk: string) => {
      text += chunk
    })
    request.on("end", () => resolve(text))
  })

const bearerOf = (request: IncomingMessage) =>
  request.headers.authorization?.replace(/^Bearer /, "") ?? request.headers["x-api-key"]?.toString()

const server = createServer((request, response) => {
  const path = (request.url ?? "").split("?")[0]
  const key = bearerOf(request)
  if (!key || !ACCEPTED_KEYS.has(key)) {
    response.writeHead(401, { "content-type": "application/json" })
    response.end(JSON.stringify({ error: { message: "invalid api key" } }))
    return
  }
  if (path === "/v1/models") {
    response.writeHead(200, { "content-type": "application/json" })
    response.end(
      JSON.stringify({
        object: "list",
        data: [
          { id: "sakana-namazu", object: "model", owned_by: "sakana-ai" },
          { id: "fugu-max-v2.0", object: "model", owned_by: "sakana-ai" },
          { id: "fugu-max", object: "model", owned_by: "sakana-ai" },
          { id: "fugu-ultra-v2.0", object: "model", owned_by: "sakana-ai" },
        ],
      }),
    )
    return
  }
  if (path === "/v1/messages") {
    void readBody(request).then((text) => {
      const body = JSON.parse(text) as { model: string }
      requests.push({ model: body.model, key, keyInArgv: commandLines().includes(key) })
      sse(response, body.model)
    })
    return
  }
  response.writeHead(404).end()
})

const claudeInstalled = spawnSync("claude", ["--version"], { stdio: "ignore" }).status === 0

const ENV_KEYS = [
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_FUGU_BASE_URL",
  "CLAUDE_FUGU_ENV_FILE",
  "CLAUDE_FUGU_SETTINGS_FILE",
  "FUGU_ENV_FILE",
  "SAKANA_API_KEY",
  "SAKANA_BASE_URL",
] as const

const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))

const restoreEnv = () => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

let root = ""
let origin = ""

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  root = mkdtempSync(join(tmpdir(), "kk-sakana-"))
  mkdirSync(join(root, "claude"), { recursive: true })
  mkdirSync(join(root, "work"), { recursive: true })
  process.env["CLAUDE_CONFIG_DIR"] = join(root, "claude")
  process.env["CLAUDE_FUGU_BASE_URL"] = origin
  process.env["CLAUDE_FUGU_ENV_FILE"] = join(root, "fugu-env")
  process.env["CLAUDE_FUGU_SETTINGS_FILE"] = join(root, "fugu-settings.json")
  process.env["FUGU_ENV_FILE"] = join(root, "codex-env")
  delete process.env["SAKANA_API_KEY"]
  delete process.env["SAKANA_BASE_URL"]
})

beforeEach(() => {
  rmSync(join(root, "fugu-env"), { force: true })
  rmSync(join(root, "fugu-settings.json"), { force: true })
  rmSync(join(root, "codex-env"), { force: true })
  requests.length = 0
})

afterAll(async () => {
  restoreEnv()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  rmSync(root, { recursive: true, force: true })
})

const onSakana = (secrets: Record<string, string> = {}) =>
  SakanaProvider.layer.pipe(Layer.provideMerge(sakanaDependencies(secrets)))

const turn = (overrides: Partial<RunTurnInput>): RunTurnInput => ({
  threadId: "sakana-thread-1",
  prompt: "Reply with just: pong",
  attachments: [],
  cwd: join(root, "work"),
  tmpDirectory: null,
  environment: {},
  model: "fugu-max-v2.0",
  effort: "high",
  fastMode: false,
  autoCompactTokens: null,
  accessMode: "full",
  resumeSessionId: null,
  forkAt: null,
  home: null,
  mcpServer: { url: "http://127.0.0.1:1/mcp", headers: { authorization: "Bearer test" } },
  instructions: "",
  unreadablePaths: [],
  ...overrides,
})

describe("SakanaProvider against a Sakana-compatible server", () => {
  it.effect("signs out when neither an API key nor CLI credentials are present", () =>
    Effect.gen(function* () {
      const provider = yield* SakanaProvider
      expect(yield* provider.account(null)).toStrictEqual({ type: "signedOut" })
      expect(yield* provider.listModels).toStrictEqual([])
    }).pipe(Effect.provide(onSakana())),
  )

  it.effect("lists labeled models and reports apiKey when a valid key is saved", () =>
    Effect.gen(function* () {
      const provider = yield* SakanaProvider
      expect(yield* provider.account(null)).toStrictEqual({ type: "apiKey" })
      expect((yield* provider.listModels).map((model) => [model.id, model.label, model.efforts])).toStrictEqual([
        ["fugu-max", "Fugu Max", ["high", "xhigh"]],
        ["fugu-max-v2.0", "Fugu Max v2.0", ["high", "xhigh"]],
        ["fugu-ultra-v2.0", "Fugu Ultra v2.0", ["high", "xhigh"]],
        ["sakana-namazu", "Sakana Namazu", []],
      ])
    }).pipe(Effect.provide(onSakana({ [SAKANA_KEY_SECRET]: VALID_KEY }))),
  )

  it.effect("uses Sakana CLI credentials when no key is saved in Settings", () =>
    Effect.gen(function* () {
      writeFileSync(join(root, "fugu-env"), `SAKANA_API_KEY=${CLI_KEY}\n`)
      const provider = yield* SakanaProvider
      expect(yield* provider.account(null)).toStrictEqual({ type: "external", service: "Sakana CLI" })
      expect(yield* probe({ savedKey: null, typedKey: null })).toStrictEqual({ models: 4, source: "cli" })
    }).pipe(Effect.provide(onSakana())),
  )

  it.effect("refuses an invalid key in account and probe", () =>
    Effect.gen(function* () {
      const provider = yield* SakanaProvider
      yield* Secrets.use((secrets) => secrets.set(SAKANA_KEY_SECRET, "fish_wrong"))
      expect(yield* provider.account(null)).toStrictEqual({ type: "signedOut" })
      const error = yield* Effect.flip(probe({ savedKey: null, typedKey: "fish_wrong" }))
      expect(error.message).toContain("refused the API key")
    }).pipe(Effect.provide(onSakana())),
  )

  it.effect.skipIf(!claudeInstalled)(
    "runs a Claude Code turn against Sakana without leaking the API key in argv",
    () =>
      Effect.gen(function* () {
        const provider = yield* SakanaProvider
        const tmpDirectory = mkdtempSync(join(root, "tmp-"))
        const events = yield* provider.runTurn(turn({ tmpDirectory })).pipe(Stream.runCollect)
        expect(events.at(-1)?.type).toBe("turn_completed")
        expect(requests.length).toBeGreaterThan(0)
        expect(new Set(requests.map((request) => request.model))).toStrictEqual(new Set(["fugu-max-v2.0"]))
        expect(new Set(requests.map((request) => request.key))).toStrictEqual(new Set([VALID_KEY]))
        expect(requests.map((request) => request.keyInArgv)).not.toContain(true)
      }).pipe(Effect.provide(onSakana({ [SAKANA_KEY_SECRET]: VALID_KEY }))),
    90_000,
  )
})

import type { ModelInfo, Options, PermissionResult, SDKUserMessage, SlashCommand } from "@anthropic-ai/claude-agent-sdk"
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { vi } from "vitest"
import { Effect, Fiber, Layer, Option, Stream } from "effect"
import { TestClock } from "effect/testing"
import type { AgentEvent, RunTurnInput } from "../../../shared/agent.ts"
import { instructionsUpdate } from "../instructions.ts"
import { signedOut, signedOutMessage } from "./fixtures/transcript.ts"
import { usageLimitResult } from "./fixtures/usageLimit.ts"
import type { GatewayModel, GatewayTarget } from "../magpie/gateway.ts"
import { MagpieProvider } from "../magpie/index.ts"
import { magpieDependencies } from "../magpie/testing.ts"
import { ClaudeProvider, layer } from "./index.ts"

const sdk = vi.hoisted(() => {
  type Message = { readonly type: string } & Readonly<Record<string, unknown>>

  class FakeQuery {
    readonly options: Options
    readonly prompts: Array<SDKUserMessage> = []
    readonly close = vi.fn(() => this.end())
    readonly setModel = vi.fn((_model: string) => sdk.setModel())
    readonly applyFlagSettings = vi.fn(() => Promise.resolve())
    readonly setPermissionMode = vi.fn((_mode: string) => sdk.setPermissionMode())
    readonly interrupt = vi.fn((_options?: object): Promise<object | undefined> => Promise.resolve(undefined))
    readonly stopTask = vi.fn((_taskId: string) => Promise.resolve())
    readonly backgroundTasks = vi.fn((_toolUseId?: string) => Promise.resolve(true))
    readonly supportedCommands = vi.fn(() => sdk.supportedCommands())
    readonly supportedModels = vi.fn(() => sdk.supportedModels())
    private readonly buffer: Array<Message> = []
    private reader: {
      readonly resolve: (result: IteratorResult<Message>) => void
      readonly reject: (error: Error) => void
    } | null = null
    private ended = false
    private failure: Error | null = null

    constructor(input: { readonly prompt: AsyncIterable<SDKUserMessage>; readonly options: Options }) {
      this.options = input.options
      this.read(input.prompt).catch(() => undefined)
    }

    private async read(prompt: AsyncIterable<SDKUserMessage>) {
      for await (const message of prompt) {
        this.prompts.push(message)
        await sdk.respond(this)
      }
    }

    push(...messages: ReadonlyArray<Message>) {
      for (const message of messages) {
        if (this.reader === null) this.buffer.push(message)
        else {
          this.reader.resolve({ done: false, value: message })
          this.reader = null
        }
      }
    }

    askTool(
      toolName: string,
      input: Record<string, unknown>,
      mcpServer?: { readonly name: string; readonly source: string },
    ): Promise<PermissionResult | null> {
      const canUseTool = this.options.canUseTool
      if (canUseTool === undefined) throw new Error("canUseTool is not set")
      return canUseTool(toolName, input, {
        signal: new AbortController().signal,
        toolUseID: `tool-${this.prompts.length}`,
        requestId: `request-${this.prompts.length}`,
        ...(mcpServer && { mcpServer }),
      })
    }

    next(): Promise<IteratorResult<Message>> {
      const message = this.buffer.shift()
      if (message !== undefined) return Promise.resolve({ done: false, value: message })
      if (this.failure !== null) return Promise.reject(this.failure)
      if (this.ended) return Promise.resolve({ done: true, value: undefined })
      return new Promise((resolve, reject) => (this.reader = { resolve, reject }))
    }

    crash(error: Error) {
      this.failure = error
      this.reader?.reject(error)
      this.reader = null
    }

    return(): Promise<IteratorResult<Message>> {
      this.end()
      return Promise.resolve({ done: true, value: undefined })
    }

    private end() {
      this.ended = true
      this.reader?.resolve({ done: true, value: undefined })
      this.reader = null
    }
  }

  const state = {
    clis: new Array<FakeQuery>(),
    respond: (_cli: FakeQuery): void | Promise<void> => undefined,
    setModel: (): Promise<void> => Promise.resolve(),
    setPermissionMode: (): Promise<void> => Promise.resolve(),
    supportedCommands: (): Promise<Array<SlashCommand>> => Promise.resolve([]),
    supportedModels: (): Promise<Array<ModelInfo>> => Promise.resolve([]),
    FakeQuery,
  }
  return state
})

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: (input: { readonly prompt: AsyncIterable<SDKUserMessage>; readonly options: Options }) => {
    const cli = new sdk.FakeQuery(input)
    sdk.clis.push(cli)
    return cli
  },
  tool: vi.fn(),
  createSdkMcpServer: vi.fn(),
}))

vi.mock("../binary.ts", async () => {
  const { sync } = await import("effect/Effect")
  return { installedBinary: (_provider: string, name: string) => sync(() => `${installed.dir}${name}`) }
})

const installed = vi.hoisted(() => ({ version: "2.1.353", dir: "" }))

vi.mock("../updates.ts", async () => {
  const { sync } = await import("effect/Effect")
  return { installedVersion: () => sync(() => installed.version) }
})

const gateway = vi.hoisted(() => ({
  origin: null as string | null,
  models: new Array<GatewayModel>(),
}))

vi.mock("../magpie/gateway.ts", async (importOriginal) => {
  const { fail, succeed, sync } = await import("effect/Effect")
  const original = await importOriginal<typeof import("../magpie/gateway.ts")>()
  return {
    ...original,
    connect: (target: GatewayTarget) =>
      gateway.origin === null
        ? fail(new original.GatewayError({ message: "magpie is not running" }))
        : succeed({ origin: gateway.origin, key: target.key ?? original.MAGPIE_KEY, version: null }),
    modelsOf: () => sync(() => gateway.models),
  }
})

const TTL = "60 seconds"

const init = (sessionId: string) => ({ type: "system", subtype: "init", session_id: sessionId })
const succeeded = { ...usageLimitResult, is_error: false, result: "done" }
const failed = { ...usageLimitResult, result: "Something broke" }
const limited = usageLimitResult
const taskStarted = (taskId: string, extra: Readonly<Record<string, unknown>> = {}) => ({
  type: "system",
  subtype: "task_started",
  task_id: taskId,
  description: "npm run dev",
  task_type: "local_bash",
  is_backgrounded: true,
  ...extra,
})
const taskNotification = (taskId: string, extra: Readonly<Record<string, unknown>> = {}) => ({
  type: "system",
  subtype: "task_notification",
  task_id: taskId,
  status: "completed",
  output_file: "/tmp/out",
  summary: "",
  ...extra,
})
const backgroundTasks = (...tasks: ReadonlyArray<Readonly<Record<string, unknown>>>) => ({
  type: "system",
  subtype: "background_tasks_changed",
  tasks: tasks.map((task) => ({ task_type: "local_bash", description: "npm run dev", ...task })),
})

const textDelta = (text: string, answering?: string) => ({
  type: "stream_event",
  parent_tool_use_id: null,
  event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
  ...(answering === undefined ? {} : { user_message_uuid: answering }),
})

const threadTmp = mkdtempSync(join(tmpdir(), "hc-thread-"))

const settingsFileOf = (cli: InstanceType<typeof sdk.FakeQuery>) => {
  const { settings } = cli.options
  if (typeof settings !== "string") throw new Error("Claude Code got its settings inline, in its argv")
  return settings
}

const flagSettings = (cli: InstanceType<typeof sdk.FakeQuery>): Record<string, unknown> & { env?: unknown } =>
  JSON.parse(readFileSync(settingsFileOf(cli), "utf8"))

const turnInput = (overrides: Partial<RunTurnInput> = {}): RunTurnInput => ({
  threadId: "thread-1",
  prompt: "Hello",
  attachments: [],
  cwd: "/repo",
  tmpDirectory: threadTmp,
  model: "claude-sonnet-5-5",
  effort: null,
  fastMode: false,
  autoCompactTokens: null,
  accessMode: "supervised",
  resumeSessionId: null,
  forkAt: null,
  home: null,
  mcpServer: { url: "http://127.0.0.1:1/mcp", headers: { authorization: "Bearer test" } },
  services: [],
  instructions: "Work in hinacode",
  unreadablePaths: [],
  ...overrides,
})

const tick = Effect.yieldNow
const settle = Effect.gen(function* () {
  for (let i = 0; i < 5; i++) yield* tick
})
const until = (ready: () => boolean) =>
  Effect.gen(function* () {
    while (!ready()) yield* tick
  })

const latestCli = () => {
  const cli = sdk.clis.at(-1)
  if (cli === undefined) throw new Error("No CLI was started")
  return cli
}

const completeWith =
  (result: typeof limited, sessionId = "session-1") =>
  (cli: InstanceType<typeof sdk.FakeQuery>) =>
    cli.push(init(sessionId), result)

const runTurn = (input: RunTurnInput = turnInput()) =>
  Effect.gen(function* () {
    const provider = yield* ClaudeProvider
    const events = yield* provider.runTurn(input).pipe(Stream.runCollect)
    yield* settle
    return events
  })

const startTurn = (input: RunTurnInput = turnInput()) =>
  Effect.gen(function* () {
    const provider = yield* ClaudeProvider
    const events: Array<AgentEvent> = []
    const fiber = yield* provider.runTurn(input).pipe(
      Stream.runForEach((event) => Effect.sync(() => events.push(event))),
      Effect.forkChild,
    )
    return { events, fiber }
  })

const lifecycle = <A, E>(effect: Effect.Effect<A, E, ClaudeProvider>) =>
  Effect.suspend(() => {
    sdk.clis.length = 0
    sdk.respond = completeWith(succeeded)
    sdk.setModel = () => Promise.resolve()
    sdk.setPermissionMode = () => Promise.resolve()
    sdk.supportedCommands = () => Promise.resolve([])
    sdk.supportedModels = () => Promise.resolve([])
    return effect
  }).pipe(Effect.provide(layer))

describe("Claude idle sessions", () => {
  for (const [outcome, result] of [
    ["completed", succeeded],
    ["failed", failed],
    ["limited", limited],
  ] as const) {
    it.effect(`closes the CLI 60 seconds after a ${outcome} turn and resumes it on the next prompt`, () =>
      lifecycle(
        Effect.gen(function* () {
          sdk.respond = completeWith(result)
          yield* runTurn()
          const first = latestCli()

          yield* TestClock.adjust("59 seconds")
          expect(first.close).not.toHaveBeenCalled()
          yield* TestClock.adjust("1 second")
          yield* settle
          expect(first.close).toHaveBeenCalledOnce()

          sdk.respond = completeWith(succeeded)
          yield* runTurn()
          expect(sdk.clis).toHaveLength(2)
          expect(latestCli().options.resume).toBe("session-1")
        }),
      ),
    )
  }

  it.effect("spawns the CLI with the thread's tmp folder as its temp directory", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* runTurn()
        expect(latestCli().options.env).toMatchObject({
          TMPDIR: threadTmp,
          TMP: threadTmp,
          TEMP: threadTmp,
        })
      }),
    ),
  )

  it.effect("hands the CLI its settings in a file only the user can read, and removes it with the session", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* runTurn()
        const first = latestCli()
        const file = settingsFileOf(first)
        expect(file.startsWith(threadTmp)).toBe(true)
        expect(statSync(file).mode & 0o777).toBe(0o600)

        yield* runTurn(turnInput({ autoCompactTokens: 300_000 }))
        expect(first.close).toHaveBeenCalled()
        expect(existsSync(file)).toBe(false)
      }),
    ),
  )

  const serviceNamed = (name: string, version = "1") => ({
    name,
    version,
    connection: { url: `http://127.0.0.1:1/services/${name}/mcp`, headers: { authorization: "Bearer test" } },
  })

  it.effect("leaves approving a service's tools to the gateway, and asks about every other tool", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = () => undefined
        const { events, fiber } = yield* startTurn(turnInput({ services: [serviceNamed("studio")] }))
        yield* until(() => sdk.clis.length > 0 && latestCli().prompts.length > 0)
        const cli = latestCli()
        expect(Object.keys(cli.options.mcpServers ?? {}).toSorted()).toEqual(["hinacode", "studio"])
        const own = { name: "studio", source: "sdk" }
        for (const tool of ["mcp__studio__generate_video", "mcp__studio__video__create"]) {
          expect(yield* Effect.promise(() => cli.askTool(tool, { prompt: "a" }, own))).toEqual({
            behavior: "allow",
            updatedInput: { prompt: "a" },
          })
        }
        const asked = () => events.filter(({ type }) => type === "approval_requested").length
        expect(asked()).toBe(0)
        const foreign = [
          ["mcp__studio___write", { name: "studio.", source: "project" }],
          ["mcp__studio__write", { name: "studio", source: "project" }],
          ["mcp__studio__write", { name: "other", source: "sdk" }],
          ["mcp__studio__write", undefined],
        ] as const
        for (const [index, [tool, server]] of foreign.entries()) {
          void cli.askTool(tool, {}, server)
          yield* until(() => asked() === index + 1)
        }
        yield* Fiber.interrupt(fiber)
      }),
    ),
  )

  it.effect("resumes in a new CLI when the services change", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* runTurn()
        const first = latestCli()
        yield* runTurn(turnInput({ services: [serviceNamed("studio")] }))
        expect(first.close).toHaveBeenCalled()
        expect(sdk.clis).toHaveLength(2)
        expect(latestCli().options.resume).toBe("session-1")
        yield* runTurn(turnInput({ services: [serviceNamed("studio")] }))
        expect(sdk.clis).toHaveLength(2)
        yield* runTurn(turnInput({ services: [serviceNamed("studio", "2")] }))
        expect(sdk.clis).toHaveLength(3)
      }),
    ),
  )

  it.effect("keeps the CLI and its background shell when the services change", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) => cli.push(init("session-1"), backgroundTasks({ task_id: "shell-1" }), succeeded)
        yield* runTurn()
        yield* runTurn(turnInput({ services: [serviceNamed("studio")] }))
        expect(sdk.clis).toHaveLength(1)
        expect(latestCli().close).not.toHaveBeenCalled()
      }),
    ),
  )

  it.effect("denies the agent reads of the paths HinaCode keeps private", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* runTurn(turnInput({ unreadablePaths: ["/data/hinacode.sqlite*", "/data/scratch/other-thread/**"] }))

        expect(flagSettings(latestCli()).permissions).toStrictEqual({
          deny: ["Read(//data/hinacode.sqlite*)", "Read(//data/scratch/other-thread/**)"],
        })
      }),
    ),
  )

  it.effect("resumes in a new CLI with the auto-compact window the settings changed to", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* runTurn()
        const first = latestCli()
        expect(flagSettings(first)).toStrictEqual({ fastMode: false })

        yield* runTurn(turnInput({ autoCompactTokens: 300_000 }))
        expect(first.close).toHaveBeenCalled()
        expect(latestCli().options.resume).toBe("session-1")
        expect(flagSettings(latestCli())).toStrictEqual({ fastMode: false, autoCompactWindow: 300_000 })
      }),
    ),
  )

  it.effect("reuses a session prompted before its deadline and restarts the countdown when that turn ends", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* runTurn()
        yield* TestClock.adjust("30 seconds")
        yield* runTurn()
        expect(sdk.clis).toHaveLength(1)

        yield* TestClock.adjust("59 seconds")
        expect(latestCli().close).not.toHaveBeenCalled()
        yield* TestClock.adjust("1 second")
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("keeps a session whose model switch is still in flight past the old deadline", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* runTurn()
        yield* TestClock.adjust("30 seconds")
        const modelSwitch = Promise.withResolvers<void>()
        sdk.setModel = () => modelSwitch.promise
        const turn = yield* startTurn(turnInput({ model: "claude-opus-5-5" }))
        yield* until(() => latestCli().setModel.mock.calls.length === 1)

        yield* TestClock.adjust("10 minutes")
        expect(latestCli().close).not.toHaveBeenCalled()

        modelSwitch.resolve()
        yield* Fiber.join(turn.fiber)
        expect(turn.events.at(-1)?.type).toBe("turn_completed")
        expect(sdk.clis).toHaveLength(1)
      }),
    ),
  )

  it.effect("still expires a session whose turn failed before reaching the CLI", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* runTurn()
        sdk.setModel = () => Promise.reject(new Error("model unavailable"))
        const provider = yield* ClaudeProvider
        const error = yield* provider
          .runTurn(turnInput({ model: "claude-opus-5-5" }))
          .pipe(Stream.runCollect, Effect.flip)
        expect(error.message).toContain("model unavailable")
        yield* settle

        yield* TestClock.adjust(TTL)
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("keeps a session while an approval is pending, and remembers 'allow for session' after expiry", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        const decisions: Array<PermissionResult | null> = []
        sdk.respond = async (cli) => {
          cli.push(init("session-1"))
          decisions.push(await cli.askTool("Bash", { command: "pnpm test" }))
          cli.push(succeeded)
        }
        const turn = yield* startTurn(
          turnInput({
            attachments: [
              { id: "a1", name: "notes.md", path: "/tmp/notes.md", mime: "text/markdown", kind: "file", bytes: 10 },
            ],
          }),
        )
        yield* until(() => turn.events.some((event) => event.type === "approval_requested"))

        yield* TestClock.adjust("10 minutes")
        expect(latestCli().close).not.toHaveBeenCalled()

        const request = turn.events.find((event) => event.type === "approval_requested")
        if (request?.type !== "approval_requested") throw new Error("No approval was requested")
        yield* provider.respondApproval(request.request.id, "allow_for_session")
        yield* Fiber.join(turn.fiber)
        yield* settle
        yield* TestClock.adjust(TTL)
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()

        sdk.respond = async (cli) => {
          cli.push(init("session-1"))
          decisions.push(await cli.askTool("Bash", { command: "pnpm test" }))
          decisions.push(await cli.askTool("Read", { file_path: "/tmp/notes.md" }))
          cli.push(succeeded)
        }
        const resumed = yield* runTurn()
        expect(sdk.clis).toHaveLength(2)
        expect(resumed.some((event) => event.type === "approval_requested")).toBe(false)
        expect(decisions.map((decision) => decision?.behavior)).toStrictEqual(["allow", "allow", "allow"])
      }),
    ),
  )

  it.effect("asks again for a session grant once the thread moves to another directory", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = async (cli) => {
          cli.push(init("session-1"))
          await cli.askTool("Bash", { command: "pnpm test" })
          cli.push(succeeded)
        }
        const first = yield* startTurn()
        yield* until(() => first.events.some((event) => event.type === "approval_requested"))
        const request = first.events.find((event) => event.type === "approval_requested")
        if (request?.type !== "approval_requested") throw new Error("No approval was requested")
        yield* provider.respondApproval(request.request.id, "allow_for_session")
        yield* Fiber.join(first.fiber)
        yield* settle
        yield* TestClock.adjust(TTL)
        yield* settle

        const moved = yield* startTurn(turnInput({ cwd: "/repo-worktree" }))
        yield* until(() => moved.events.some((event) => event.type === "approval_requested"))
        expect(sdk.clis).toHaveLength(2)
        expect(latestCli().options.resume).toBe("session-1")
      }),
    ),
  )

  it.effect("keeps a session while a steered turn is still answering", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) => {
          if (cli.prompts.length === 1) cli.push(init("session-1"))
        }
        const turn = yield* startTurn()
        yield* until(() => sdk.clis.at(-1)?.prompts.length === 1)
        yield* provider.steer!("thread-1", "Use pnpm instead", [], "now")
        yield* until(() => latestCli().prompts.length === 2)
        const [prompt, steer] = latestCli().prompts.map((message) => message.uuid)
        latestCli().push({ ...succeeded, terminal_reason: "aborted_streaming", user_message_uuids: [prompt] })

        yield* TestClock.adjust("10 minutes")
        expect(latestCli().close).not.toHaveBeenCalled()

        latestCli().push({ ...succeeded, user_message_uuids: [steer] })
        yield* Fiber.join(turn.fiber)
        expect(turn.events.at(-1)?.type).toBe("turn_completed")
      }),
    ),
  )

  it.effect("Stop hands back a steered message Claude had not read, and ends the turn", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) => {
          if (cli.prompts.length === 1) cli.push(init("session-1"))
        }
        const turn = yield* startTurn()
        yield* until(() => sdk.clis.at(-1)?.prompts.length === 1)
        const handedBack: Array<string> = []
        const steer = (text: string) =>
          provider.steer!(
            "thread-1",
            text,
            [],
            "now",
            Effect.sync(() => handedBack.push(text)),
          )
        yield* steer("Read already")
        yield* steer("Still waiting")
        yield* until(() => latestCli().prompts.length === 3)
        const [prompt, read, waiting] = latestCli().prompts.map((message) => message.uuid)
        const receipt = Promise.withResolvers<object>()
        latestCli().interrupt.mockReturnValueOnce(receipt.promise)
        const stopping = yield* Effect.forkChild(provider.interrupt("thread-1"))
        yield* until(() => latestCli().interrupt.mock.calls.length === 1)
        expect(latestCli().interrupt).toHaveBeenCalledWith({ cancelQueued: true })
        latestCli().push({ ...succeeded, terminal_reason: "aborted_tools", user_message_uuids: [prompt, read] })
        yield* settle
        expect(yield* steer("After Stop")).toBe(false)
        receipt.resolve({ still_queued: [], cancelled: [waiting] })
        yield* Fiber.join(stopping)
        yield* Fiber.join(turn.fiber)
        expect(handedBack).toEqual(["Still waiting"])
        expect(turn.events.at(-1)?.type).toMatch(/^turn_/)
        expect(latestCli().prompts).toHaveLength(3)
      }),
    ),
  )

  it.effect.each([{ idleFirst: false }, { idleFirst: true }])(
    "Stop ends a turn whose prompt was answered before its steers were read (idle first: $idleFirst)",
    ({ idleFirst }) =>
      lifecycle(
        Effect.gen(function* () {
          const provider = yield* ClaudeProvider
          sdk.respond = (cli) => {
            if (cli.prompts.length === 1) cli.push(init("session-1"))
          }
          const turn = yield* startTurn()
          yield* until(() => sdk.clis.at(-1)?.prompts.length === 1)
          const handedBack: Array<string> = []
          const steer = (text: string) =>
            provider.steer!(
              "thread-1",
              text,
              [],
              "now",
              Effect.sync(() => handedBack.push(text)).pipe(Effect.andThen(Effect.yieldNow)),
            )
          yield* steer("First")
          yield* steer("Second")
          yield* until(() => latestCli().prompts.length === 3)
          const [prompt, first, second] = latestCli().prompts.map((message) => message.uuid)
          latestCli().push({ ...succeeded, user_message_uuids: [prompt] })
          if (idleFirst) latestCli().push(sessionState("idle"))
          yield* settle
          expect(turn.events.filter(({ type }) => type.startsWith("turn_"))).toEqual([])
          const receipt = Promise.withResolvers<object>()
          latestCli().interrupt.mockReturnValueOnce(receipt.promise)
          const presses = yield* Effect.forEach([1, 2], () => Effect.forkChild(provider.interrupt("thread-1")))
          yield* until(() => latestCli().interrupt.mock.calls.length === 1)
          if (!idleFirst) latestCli().push(sessionState("idle"))
          receipt.resolve({ still_queued: [], cancelled: [second, first] })
          yield* Effect.forEach(presses, (press) => Fiber.join(press))
          yield* Fiber.join(turn.fiber)
          expect(handedBack).toEqual(["Second", "First"])
          expect(turn.events.at(-1)).toMatchObject({ type: "turn_failed", message: "Turn interrupted" })
        }),
      ),
  )

  it.effect("a Stop without a waiting steer leaves the CLI's own queue alone", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) => cli.push(init("session-1"))
        yield* startTurn()
        yield* until(() => sdk.clis.at(-1)?.prompts.length === 1)
        yield* provider.interrupt("thread-1")
        expect(latestCli().interrupt).toHaveBeenCalledWith({ cancelQueued: false })
      }),
    ),
  )

  it.effect("sends the interrupt only after the messages from before it are written", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        const booted = Promise.withResolvers<void>()
        sdk.respond = () => booted.promise
        yield* startTurn()
        yield* until(() => sdk.clis.at(-1)?.prompts.length === 1)
        yield* provider.steer!("thread-1", "Steer", [], "now")
        const stopping = yield* Effect.forkChild(provider.interrupt("thread-1"))
        yield* settle
        expect(latestCli().interrupt).not.toHaveBeenCalled()
        booted.resolve()
        yield* Fiber.join(stopping)
        expect(latestCli().prompts).toHaveLength(2)
        expect(latestCli().interrupt).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("Stop hands back the prompt and the steer when the CLI had not started yet", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = () => undefined
        const handedBack: Array<string> = []
        const handBack = (text: string) => Effect.sync(() => handedBack.push(text))
        const turn = yield* startTurn({ ...turnInput(), onWithdrawn: handBack("Prompt") })
        yield* until(() => sdk.clis.at(-1)?.prompts.length === 1)
        yield* provider.steer!("thread-1", "Steer", [], "now", handBack("Steer"))
        yield* until(() => latestCli().prompts.length === 2)
        const uuids = latestCli().prompts.map((message) => message.uuid)
        latestCli().interrupt.mockResolvedValueOnce({ still_queued: [], cancelled: uuids })
        yield* provider.interrupt("thread-1")
        latestCli().push(sessionState("idle"))
        yield* Fiber.join(turn.fiber)
        expect(handedBack).toEqual(["Steer", "Prompt"])
        expect(turn.events.at(-1)).toMatchObject({ type: "turn_failed", message: "Turn interrupted" })
      }),
    ),
  )

  it.effect("repeats the instruction update of a prompt that Stop handed back", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        const instructions = "Work in hinacode\n\n<environment>\n  scratch directory: `/scratch/copy`\n</environment>"
        const copy = turnInput({ instructions, resumeSessionId: "session-1" })
        const texts = () => latestCli().prompts.map((message) => JSON.stringify(message.message.content))
        sdk.respond = () => undefined
        const turn = yield* startTurn(copy)
        yield* until(() => sdk.clis.at(-1)?.prompts.length === 1)
        yield* provider.steer!("thread-1", "Steer", [], "now")
        yield* until(() => latestCli().prompts.length === 2)
        const uuids = latestCli().prompts.map((message) => message.uuid)
        latestCli().interrupt.mockResolvedValueOnce({ still_queued: [], cancelled: uuids })
        yield* provider.interrupt("thread-1")
        latestCli().push(sessionState("idle"))
        yield* Fiber.join(turn.fiber)

        sdk.respond = (cli) => cli.push(init("session-1"), succeeded, sessionState("idle"))
        yield* runTurn(copy)
        expect(sdk.clis).toHaveLength(1)
        expect(texts()[0]).toContain("<hinacode-update>")
        expect(texts()[2]).toContain("<hinacode-update>")
      }),
    ),
  )

  it.effect("keeps the instruction update a compaction asked for when Stop hands the prompt back", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        const instructions = "Work in hinacode\n\n<environment>\n  scratch directory: `/scratch/copy`\n</environment>"
        const copy = turnInput({ instructions, resumeSessionId: "session-1" })
        yield* runTurn(copy)
        sdk.respond = () => undefined
        const turn = yield* startTurn(copy)
        yield* until(() => latestCli().prompts.length === 2)
        latestCli().push({
          type: "system",
          subtype: "compact_boundary",
          compact_metadata: { trigger: "auto", pre_tokens: 1000, post_tokens: 100 },
        })
        yield* provider.steer!("thread-1", "Steer", [], "now")
        yield* until(() => latestCli().prompts.length === 3)
        yield* settle
        const uuids = latestCli().prompts.map((message) => message.uuid)
        latestCli().interrupt.mockResolvedValueOnce({ still_queued: [], cancelled: uuids.slice(1) })
        yield* provider.interrupt("thread-1")
        yield* Fiber.join(turn.fiber)

        sdk.respond = completeWith(succeeded)
        yield* runTurn(copy)
        expect(sdk.clis).toHaveLength(1)
        expect(JSON.stringify(latestCli().prompts[3]?.message.content)).toContain("<hinacode-update>")
      }),
    ),
  )

  it.effect("tells reverted instructions again when a compaction came before Stop handed the prompt back", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        const first = turnInput({ instructions: "Work in hinacode" })
        const changed = turnInput({ instructions: "Work in hinacode on fix/renamed" })
        yield* runTurn(first)
        yield* runTurn(changed)
        sdk.respond = () => undefined
        const turn = yield* startTurn(first)
        yield* until(() => latestCli().prompts.length === 3)
        latestCli().push({
          type: "system",
          subtype: "compact_boundary",
          compact_metadata: { trigger: "auto", pre_tokens: 1000, post_tokens: 100 },
        })
        yield* provider.steer!("thread-1", "Steer", [], "now")
        yield* until(() => latestCli().prompts.length === 4)
        yield* settle
        const uuids = latestCli().prompts.map((message) => message.uuid)
        latestCli().interrupt.mockResolvedValueOnce({ still_queued: [], cancelled: uuids.slice(2) })
        yield* provider.interrupt("thread-1")
        yield* Fiber.join(turn.fiber)

        sdk.respond = completeWith(succeeded)
        yield* runTurn(changed)
        expect(sdk.clis).toHaveLength(1)
        expect(JSON.stringify(latestCli().prompts[4]?.message.content)).toContain("<hinacode-update>")
      }),
    ),
  )

  it.effect("Stop hands back a steer that waited through a result naming no prompt, once the CLI has ended", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) => {
          if (cli.prompts.length === 1) cli.push(init("session-1"))
        }
        const turn = yield* startTurn()
        yield* until(() => sdk.clis.at(-1)?.prompts.length === 1)
        const handedBack: Array<string> = []
        const steer = (text: string, priority: "now" | "next") =>
          provider.steer!(
            "thread-1",
            text,
            [],
            priority,
            Effect.sync(() => handedBack.push(text)),
          )
        yield* steer("Later", "next")
        yield* steer("Sooner", "now")
        yield* until(() => latestCli().prompts.length === 3)
        const [prompt, later, sooner] = latestCli().prompts.map((message) => message.uuid)
        latestCli().push(sessionState("running"), { ...succeeded, user_message_uuids: [prompt] }, succeeded)
        latestCli().push(textDelta("On it", sooner))
        yield* settle
        latestCli().interrupt.mockResolvedValueOnce({ still_queued: [], cancelled: [later] })
        yield* provider.interrupt("thread-1")
        yield* settle
        expect(handedBack).toEqual(["Later"])
        expect(turn.events.some(({ type }) => type === "turn_failed")).toBe(false)
        latestCli().push({ ...succeeded, user_message_uuids: [sooner] }, sessionState("idle"))
        yield* Fiber.join(turn.fiber)
      }),
    ),
  )

  it.effect("refuses a steer until its turn opens, then queues it after the turn's prompt", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        yield* runTurn()
        const switching = Promise.withResolvers<void>()
        sdk.setModel = () => switching.promise
        sdk.respond = () => undefined
        let opened = false
        const turn = yield* startTurn(
          turnInput({ model: "claude-opus-5-5", onOpen: Effect.sync(() => void (opened = true)) }),
        )
        yield* until(() => latestCli().setModel.mock.calls.length === 1)

        expect(yield* provider.steer!("thread-1", "Too early", [], "now")).toBe(false)
        expect(opened).toBe(false)

        switching.resolve()
        yield* until(() => opened)
        expect(yield* provider.steer!("thread-1", "Use pnpm instead", [], "now")).toBe(true)
        yield* until(() => latestCli().prompts.length === 3)
        const [prompt, steer] = latestCli().prompts.slice(1)
        expect(JSON.stringify(prompt?.message.content)).toContain("Hello")
        expect(JSON.stringify(steer?.message.content)).toContain("Use pnpm instead")

        latestCli().push({ ...succeeded, user_message_uuids: [prompt!.uuid!, steer!.uuid!] })
        yield* Fiber.join(turn.fiber)
        expect(turn.events.at(-1)?.type).toBe("turn_completed")
      }),
    ),
  )

  it.effect("lets a steer wait for the running tool call instead of aborting it", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) => {
          if (cli.prompts.length === 1) cli.push(init("session-1"))
        }
        yield* startTurn()
        yield* until(() => sdk.clis.at(-1)?.prompts.length === 1)
        yield* provider.steer!("thread-1", "Use pnpm instead", [], "now")
        yield* provider.steer!("thread-1", "Then run lint", [], "next")
        yield* until(() => latestCli().prompts.length === 3)
        expect(latestCli().prompts.map((message) => message.priority)).toStrictEqual([undefined, "now", "next"])
      }),
    ),
  )

  it.effect("answers a steer sent while Claude finishes within the same turn", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) => {
          if (cli.prompts.length === 1) cli.push(init("session-1"))
        }
        const turn = yield* startTurn()
        yield* until(() => sdk.clis.at(-1)?.prompts.length === 1)
        yield* provider.steer!("thread-1", "Use pnpm instead", [], "now")
        yield* until(() => latestCli().prompts.length === 2)
        const [prompt, steer] = latestCli().prompts.map((message) => message.uuid)
        latestCli().push({ ...succeeded, user_message_uuids: [prompt] }, textDelta("Switching to pnpm", steer), {
          ...succeeded,
          user_message_uuids: [steer],
        })

        yield* Fiber.join(turn.fiber)
        expect(turn.events.filter((event) => event.type !== "session_bound")).toEqual([
          { type: "text_delta", text: "Switching to pnpm" },
          expect.objectContaining({ type: "turn_completed" }),
        ])
      }),
    ),
  )

  it.effect("answers a steer the CLI batched with an abandoned turn's steer", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) => {
          if (cli.prompts.length === 1) cli.push(init("session-1"))
        }
        const abandoned = yield* startTurn()
        yield* until(() => sdk.clis.at(-1)?.prompts.length === 1)
        yield* provider.steer!("thread-1", "Use pnpm instead", [], "now")
        yield* until(() => latestCli().prompts.length === 2)
        yield* Fiber.interrupt(abandoned.fiber)

        const turn = yield* startTurn(turnInput({ prompt: "Run the tests" }))
        yield* until(() => latestCli().prompts.length === 3)
        yield* provider.steer!("thread-1", "Only the unit tests", [], "now")
        yield* until(() => latestCli().prompts.length === 4)
        const [first, abandonedSteer, prompt, steer] = latestCli().prompts.map((message) => message.uuid)
        const mixed = [abandonedSteer, steer]
        latestCli().push(
          { ...succeeded, terminal_reason: "aborted_streaming", user_message_uuids: [first] },
          { ...textDelta("Running unit tests"), user_message_uuids: mixed },
          { ...succeeded, user_message_uuids: mixed },
        )
        yield* settle
        expect(turn.events.filter((event) => event.type !== "session_bound")).toEqual([
          { type: "text_delta", text: "Running unit tests" },
        ])

        latestCli().push(textDelta("Done", prompt), { ...succeeded, user_message_uuids: [prompt] })
        yield* Fiber.join(turn.fiber)
        expect(turn.events.filter((event) => event.type !== "session_bound")).toEqual([
          { type: "text_delta", text: "Running unit tests" },
          { type: "text_delta", text: "Done" },
          expect.objectContaining({ type: "turn_completed" }),
        ])
      }),
    ),
  )

  it.effect("waits for an abandoned turn's result before the countdown starts", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) => cli.push(init("session-1"))
        const turn = yield* startTurn()
        yield* until(() => turn.events.some((event) => event.type === "session_bound"))
        yield* Fiber.interrupt(turn.fiber)
        yield* settle
        expect(latestCli().interrupt).toHaveBeenCalledOnce()

        yield* TestClock.adjust("10 minutes")
        expect(latestCli().close).not.toHaveBeenCalled()

        latestCli().push(failed)
        yield* settle
        yield* TestClock.adjust("59 seconds")
        expect(latestCli().close).not.toHaveBeenCalled()
        yield* TestClock.adjust("1 second")
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("keeps a session while a background shell started by the turn is running", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) => cli.push(init("session-1"), taskStarted("shell-1"), succeeded)
        yield* runTurn()

        yield* TestClock.adjust("10 minutes")
        expect(latestCli().close).not.toHaveBeenCalled()

        latestCli().push(taskNotification("shell-1"))
        yield* settle
        yield* TestClock.adjust("59 seconds")
        expect(latestCli().close).not.toHaveBeenCalled()
        yield* TestClock.adjust("1 second")
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("does not let an ambient task hold the session open", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) =>
          cli.push(init("session-1"), taskStarted("watcher", { ambient: true, task_type: "local_workflow" }), succeeded)
        yield* runTurn()

        yield* TestClock.adjust(TTL)
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("restarts the countdown when a background task ends inside the idle deadline", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* runTurn()
        yield* TestClock.adjust("10 seconds")
        latestCli().push(taskStarted("shell-1"))
        yield* settle
        yield* TestClock.adjust("10 seconds")
        latestCli().push(taskNotification("shell-1"))
        yield* settle

        yield* TestClock.adjust("59 seconds")
        expect(latestCli().close).not.toHaveBeenCalled()
        yield* TestClock.adjust("1 second")
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("expires 60 seconds after a background tasks snapshot drops the last task", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) => cli.push(init("session-1"), taskStarted("shell-1"), succeeded)
        yield* runTurn()
        yield* TestClock.adjust("10 minutes")
        expect(latestCli().close).not.toHaveBeenCalled()

        latestCli().push(backgroundTasks())
        yield* settle
        yield* TestClock.adjust("59 seconds")
        expect(latestCli().close).not.toHaveBeenCalled()
        yield* TestClock.adjust("1 second")
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("does not let a foreground task without an end event hold the session open", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) =>
          cli.push(init("session-1"), taskStarted("agent-1", { is_backgrounded: false }), succeeded)
        yield* runTurn()

        yield* TestClock.adjust(TTL)
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("keeps a session once a foreground task moves to the background", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) =>
          cli.push(
            init("session-1"),
            taskStarted("agent-1", { is_backgrounded: false }),
            { type: "system", subtype: "task_updated", task_id: "agent-1", patch: { is_backgrounded: true } },
            succeeded,
          )
        yield* runTurn()

        yield* TestClock.adjust("10 minutes")
        expect(latestCli().close).not.toHaveBeenCalled()

        latestCli().push(taskNotification("agent-1"))
        yield* settle
        yield* TestClock.adjust(TTL)
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("lets only background tasks snapshots end a task once the CLI sends them", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) =>
          cli.push(init("session-1"), backgroundTasks({ task_id: "shell-1" }), taskStarted("shell-1"), succeeded)
        yield* runTurn()
        latestCli().push(
          { type: "system", subtype: "task_updated", task_id: "shell-1", patch: { status: "completed" } },
          taskNotification("shell-1"),
        )
        yield* settle

        yield* TestClock.adjust("10 minutes")
        expect(latestCli().close).not.toHaveBeenCalled()

        latestCli().push(backgroundTasks(), taskStarted("agent-1", { is_backgrounded: false }))
        yield* settle
        yield* TestClock.adjust(TTL)
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("keeps a session while a background tasks snapshot lists a live task", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) =>
          cli.push(
            init("session-1"),
            backgroundTasks({ task_id: "shell-1" }, { task_id: "watcher", ambient: true }),
            succeeded,
          )
        yield* runTurn()

        yield* TestClock.adjust("10 minutes")
        expect(latestCli().close).not.toHaveBeenCalled()
      }),
    ),
  )

  it.effect("ignores a late notification from an earlier run of a resumed task", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) => cli.push(init("session-1"), taskStarted("agent-1", { run_id: "run-1" }), succeeded)
        yield* runTurn()
        latestCli().push(taskStarted("agent-1", { run_id: "run-2" }), taskNotification("agent-1", { run_id: "run-1" }))
        yield* settle

        yield* TestClock.adjust("10 minutes")
        expect(latestCli().close).not.toHaveBeenCalled()

        latestCli().push(taskNotification("agent-1", { run_id: "run-2" }))
        yield* settle
        yield* TestClock.adjust(TTL)
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("keeps a session while an access mode switch is in flight", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        yield* runTurn()
        yield* TestClock.adjust("30 seconds")
        const modeSwitch = Promise.withResolvers<void>()
        sdk.setPermissionMode = () => modeSwitch.promise
        const switching = yield* provider.setAccessMode("thread-1", "full").pipe(Effect.forkChild)
        yield* until(() => latestCli().setPermissionMode.mock.calls.length === 1)

        yield* TestClock.adjust("10 minutes")
        expect(latestCli().close).not.toHaveBeenCalled()

        modeSwitch.resolve()
        yield* Fiber.join(switching)
        yield* settle
        yield* TestClock.adjust(TTL)
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("keeps a session while it is listing its commands", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        yield* runTurn()
        yield* TestClock.adjust("30 seconds")
        const listed = Promise.withResolvers<Array<SlashCommand>>()
        sdk.supportedCommands = () => listed.promise
        const listing = yield* provider
          .listCommands({ threadId: "thread-1", cwd: "/repo", home: null })
          .pipe(Effect.forkChild)
        yield* until(() => latestCli().supportedCommands.mock.calls.length === 1)

        yield* TestClock.adjust("10 minutes")
        expect(latestCli().close).not.toHaveBeenCalled()

        listed.resolve([])
        yield* Fiber.join(listing)
        yield* settle
        yield* TestClock.adjust(TTL)
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("stops a turn whose auto mode check is pending without starting or stranding a CLI", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.supportedModels = () => new Promise(() => undefined)
        const turn = yield* startTurn(turnInput({ accessMode: "auto" }))
        yield* until(() => sdk.clis.length === 1)

        const stop = yield* Fiber.interrupt(turn.fiber).pipe(Effect.forkChild)
        yield* settle
        expect(stop.pollUnsafe()).toBeDefined()
        expect(sdk.clis).toHaveLength(1)
        expect(latestCli().close).toHaveBeenCalledOnce()

        yield* runTurn()
        yield* TestClock.adjust(TTL)
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )
})

const warm = (input: RunTurnInput = turnInput()) =>
  Effect.gen(function* () {
    const provider = yield* ClaudeProvider
    yield* provider.warm!(input)
  })

describe("Claude CLI exits", () => {
  it.effect("fails the turn with the CLI's error and no stack trace", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) => cli.crash(new Error("Claude Code process exited with code 3"))
        const events = yield* runTurn()
        expect(Array.from(events).at(-1)).toStrictEqual({
          type: "turn_failed",
          message: "Claude Code stream failed: Claude Code process exited with code 3",
        })
      }),
    ),
  )
})

describe("Claude warm sessions", () => {
  it.effect("sends the next prompt to the CLI a warm started", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* warm()
        expect(sdk.clis).toHaveLength(1)
        expect(latestCli().prompts).toHaveLength(0)

        const events = yield* runTurn()
        expect(sdk.clis).toHaveLength(1)
        expect(latestCli().prompts).toHaveLength(1)
        expect(events.at(-1)?.type).toBe("turn_completed")
      }),
    ),
  )

  it.effect("starts one CLI when a warm and a turn race on the same thread", () =>
    lifecycle(
      Effect.gen(function* () {
        const input = turnInput()
        const warming = yield* warm(input).pipe(Effect.forkChild)
        const turn = yield* startTurn(input)
        yield* until(() => sdk.clis.length === 1)
        yield* settle

        yield* Fiber.join(warming)
        yield* Fiber.join(turn.fiber)
        expect(sdk.clis.filter((cli) => cli.options.mcpServers !== undefined)).toHaveLength(1)
        expect(turn.events.at(-1)?.type).toBe("turn_completed")
      }),
    ),
  )

  it.effect("closes a warmed CLI that no prompt reaches within 60 seconds", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* warm()
        yield* TestClock.adjust(TTL)
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )
})
const scheduleWakeup = (input: Readonly<Record<string, unknown>>, result: Readonly<Record<string, unknown>>) => [
  {
    type: "assistant",
    parent_tool_use_id: null,
    message: {
      model: "claude-sonnet-5-5",
      usage: { input_tokens: 1, output_tokens: 1 },
      content: [{ type: "tool_use", id: "toolu-wake", name: "ScheduleWakeup", input }],
    },
  },
  {
    type: "user",
    parent_tool_use_id: null,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu-wake", content: "Scheduled" }] },
    tool_use_result: result,
  },
]

describe("Claude background tasks", () => {
  it.effect("moves one running command to the background by its tool call id", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        const moveCommand = provider.backgroundTasks?.moveCommand
        if (moveCommand === undefined) return yield* Effect.die("moveCommand is missing")
        expect(yield* moveCommand("thread-1", "toolu-1")).toBe(false)

        sdk.respond = (cli) => cli.push(init("session-1"), succeeded)
        yield* runTurn()

        expect(yield* moveCommand("thread-1", "toolu-1")).toBe(true)
        expect(latestCli().backgroundTasks).toHaveBeenCalledWith("toolu-1")
      }),
    ),
  )

  it.effect(
    "reports the shells it runs after the turn, stops one by its task id, and clears them when the CLI exits",
    () =>
      lifecycle(
        Effect.gen(function* () {
          const provider = yield* ClaudeProvider
          const tasks = provider.backgroundTasks
          if (tasks === undefined) return yield* Effect.die("backgroundTasks is missing")
          const changes = yield* tasks.changes.pipe(Stream.take(2), Stream.runCollect, Effect.forkChild)
          sdk.respond = (cli) =>
            cli.push(
              init("session-1"),
              backgroundTasks(
                { task_id: "shell-1", description: "pnpm dev" },
                { task_id: "agent-1", task_type: "local_agent", description: "Audit the sidebar" },
              ),
              succeeded,
            )
          yield* runTurn()

          yield* tasks.stop("thread-1", "shell-1")
          expect(latestCli().stopTask).toHaveBeenCalledWith("shell-1")

          latestCli().close()
          const [running, ended] = yield* Fiber.join(changes)
          expect(running?.tasks.map((task) => [task.id, task.kind, task.label])).toStrictEqual([
            ["shell-1", "shell", "pnpm dev"],
          ])
          expect(ended).toStrictEqual({ threadId: "thread-1", tasks: [] })
        }),
      ),
  )

  it.effect("keeps the CLI alive for a scheduled wakeup and reports it until it fires", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        const tasks = provider.backgroundTasks
        if (tasks === undefined) return yield* Effect.die("backgroundTasks is missing")
        const changes = yield* tasks.changes.pipe(Stream.take(2), Stream.runCollect, Effect.forkChild)
        sdk.respond = (cli) =>
          cli.push(
            init("session-1"),
            ...scheduleWakeup(
              { delaySeconds: 1800, reason: "Waiting for CI", prompt: "Check CI" },
              { scheduledFor: 1_800_000, clampedDelaySeconds: 1800, wasClamped: false },
            ),
            succeeded,
          )
        yield* runTurn()

        yield* TestClock.adjust("30 minutes")
        expect(latestCli().close).not.toHaveBeenCalled()
        latestCli().push(sessionState("running"))
        yield* settle

        const [scheduled, fired] = yield* Fiber.join(changes)
        expect(scheduled?.tasks).toStrictEqual([
          {
            id: "toolu-wake",
            kind: "wakeup",
            label: "Waiting for CI",
            startedAt: expect.any(String),
            firesAt: new Date(1_800_000).toISOString(),
          },
        ])
        expect(fired).toStrictEqual({ threadId: "thread-1", tasks: [] })
      }),
    ),
  )

  it.effect(
    "closes the session a thread leaves, so a scheduled wakeup never fires and the next turn starts fresh",
    () =>
      lifecycle(
        Effect.gen(function* () {
          const provider = yield* ClaudeProvider
          const tasks = provider.backgroundTasks
          if (tasks === undefined) return yield* Effect.die("backgroundTasks is missing")
          const changes = yield* tasks.changes.pipe(Stream.take(2), Stream.runCollect, Effect.forkChild)
          sdk.respond = (cli) =>
            cli.push(
              init("session-1"),
              ...scheduleWakeup({ delaySeconds: 1800, reason: "Poll", prompt: "Poll" }, { scheduledFor: 1_800_000 }),
              succeeded,
            )
          yield* runTurn()

          yield* (provider.closeSession ?? (() => Effect.die("closeSession is missing")))("thread-1", null)
          expect(latestCli().close).toHaveBeenCalledOnce()
          const [, ended] = yield* Fiber.join(changes)
          expect(ended).toStrictEqual({ threadId: "thread-1", tasks: [] })

          sdk.respond = completeWith(succeeded, "session-2")
          yield* runTurn()
          expect(sdk.clis).toHaveLength(2)
          expect(latestCli().options.resume).toBeUndefined()
        }),
      ),
  )

  it.effect("keeps a scheduled wakeup when a warm brings a different context", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) =>
          cli.push(
            init("session-1"),
            ...scheduleWakeup({ delaySeconds: 600, reason: "Poll", prompt: "Poll" }, { scheduledFor: 600_000 }),
            succeeded,
          )
        yield* runTurn()

        yield* warm(turnInput({ instructions: "Work in hinacode on feat/renamed", cwd: "/repo-renamed" }))
        expect(sdk.clis).toHaveLength(1)
        expect(latestCli().close).not.toHaveBeenCalled()

        yield* TestClock.adjust("10 minutes")
        const wake = yield* Stream.runHead(provider.wakes ?? Stream.empty).pipe(Effect.forkChild)
        latestCli().push(sessionState("running"))
        expect(Option.isSome(yield* Fiber.join(wake))).toBe(true)
      }),
    ),
  )

  it.effect("keeps the CLI and its scheduled wakeup when only the instructions changed", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) =>
          cli.push(
            init("session-1"),
            ...scheduleWakeup(
              { delaySeconds: 2400, reason: "Fallback heartbeat", prompt: "Poll" },
              { scheduledFor: 2_400_000 },
            ),
            succeeded,
          )
        yield* runTurn()

        sdk.respond = completeWith(succeeded)
        const events = yield* runTurn(turnInput({ instructions: "Work in hinacode on fix/restart" }))
        expect(events.map((event) => event.type)).not.toContain("turn_failed")
        expect(sdk.clis).toHaveLength(1)
        expect(latestCli().close).not.toHaveBeenCalled()
      }),
    ),
  )

  it.effect("tells a conversation it did not start where its folders are now, once and again after a compaction", () =>
    lifecycle(
      Effect.gen(function* () {
        const instructions = "Work in hinacode\n\n<environment>\n  scratch directory: `/scratch/copy`\n</environment>"
        const copy = turnInput({ instructions, resumeSessionId: "session-1" })
        const texts = () => latestCli().prompts.map((message) => JSON.stringify(message.message.content))
        yield* runTurn(copy)
        expect(latestCli().options.resume).toBe("session-1")
        expect(texts()[0]).toContain("<hinacode-update>")
        expect(texts()[0]).toContain("scratch directory: `/scratch/copy`")
        expect(texts()[0]).not.toContain("Work in hinacode")

        yield* runTurn(copy)
        expect(texts()[1]).not.toContain("<hinacode-update>")

        sdk.respond = (cli) =>
          cli.push(
            {
              type: "system",
              subtype: "compact_boundary",
              compact_metadata: { trigger: "manual", pre_tokens: 1000, post_tokens: 100 },
            },
            succeeded,
          )
        yield* runTurn(copy)
        sdk.respond = completeWith(succeeded)
        yield* runTurn(copy)
        expect(texts()[3]).toContain("scratch directory: `/scratch/copy`")
      }),
    ),
  )

  it.effect("resumes a conversation with the system prompt it began with", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* runTurn()
        yield* TestClock.adjust(TTL)
        yield* settle

        yield* runTurn(turnInput({ instructions: "Work in hinacode on fix/renamed" }))
        expect(sdk.clis).toHaveLength(2)
        expect(latestCli().options.resume).toBe("session-1")
        expect(latestCli().options.systemPrompt).toMatchObject({ append: "Work in hinacode" })
        expect(latestCli().prompts[0]?.message.content).toBe(
          `${instructionsUpdate("Work in hinacode", "Work in hinacode on fix/renamed")}\n\nHello`,
        )
      }),
    ),
  )

  it.effect("tells the agent once, with its next prompt, that its instructions changed", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* runTurn()
        const renamed = turnInput({ instructions: "Work in hinacode on fix/renamed" })

        yield* runTurn({ ...renamed, prompt: "/compact" })
        yield* runTurn(renamed)
        yield* runTurn(renamed)
        expect(sdk.clis).toHaveLength(1)
        expect(latestCli().prompts.map((prompt) => prompt.message.content)).toStrictEqual([
          "Hello",
          "/compact",
          `${instructionsUpdate("Work in hinacode", "Work in hinacode on fix/renamed")}\n\nHello`,
          "Hello",
        ])
      }),
    ),
  )

  it.effect("tells the agent again after a compaction summarizes the update away", () =>
    lifecycle(
      Effect.gen(function* () {
        yield* runTurn()
        const renamed = turnInput({ instructions: "Work in hinacode on fix/renamed" })
        const update = `${instructionsUpdate("Work in hinacode", "Work in hinacode on fix/renamed")}\n\nHello`

        yield* runTurn(renamed)
        sdk.respond = (cli) =>
          cli.push(
            init("session-1"),
            {
              type: "system",
              subtype: "compact_boundary",
              compact_metadata: { trigger: "manual", pre_tokens: 1000, post_tokens: 100 },
            },
            succeeded,
          )
        yield* runTurn({ ...renamed, prompt: "/compact" })
        sdk.respond = completeWith(succeeded)
        yield* runTurn(renamed)
        expect(latestCli().prompts.map((prompt) => prompt.message.content)).toStrictEqual([
          "Hello",
          update,
          "/compact",
          update,
        ])
      }),
    ),
  )

  it.effect("closes an idle CLI 60 seconds after a wakeup that never fires", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) =>
          cli.push(
            init("session-1"),
            ...scheduleWakeup({ delaySeconds: 60, reason: "Poll", prompt: "Poll" }, { scheduledFor: 60_000 }),
            succeeded,
          )
        yield* runTurn()

        yield* TestClock.adjust("119 seconds")
        expect(latestCli().close).not.toHaveBeenCalled()
        yield* TestClock.adjust("1 second")
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )

  it.effect("drops the wakeup when the agent stops its loop", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = (cli) =>
          cli.push(
            init("session-1"),
            ...scheduleWakeup({ delaySeconds: 600, reason: "Poll", prompt: "Poll" }, { scheduledFor: 600_000 }),
            ...scheduleWakeup({ stop: true }, { scheduledFor: 0, stopped: true, cancelledWakeups: 1 }),
            succeeded,
          )
        yield* runTurn()

        yield* TestClock.adjust(TTL)
        yield* settle
        expect(latestCli().close).toHaveBeenCalledOnce()
      }),
    ),
  )
})

const sessionState = (state: "idle" | "running") => ({ type: "system", subtype: "session_state_changed", state })

const reported = (events: ReadonlyArray<AgentEvent>) =>
  events.flatMap((event) =>
    event.type === "subagent_updated"
      ? [`subagent ${event.subagent.status}`]
      : event.type === "text_delta"
        ? [event.text]
        : event.type === "session_bound"
          ? []
          : [event.type],
  )

describe("Claude background sub-agents", () => {
  const subagentStarted = taskStarted("agent-1", {
    task_type: "local_agent",
    description: "Audit the sidebar",
    tool_use_id: "toolu-1",
  })
  const parentEnds = (cli: InstanceType<typeof sdk.FakeQuery>) =>
    cli.push(sessionState("running"), init("session-1"), subagentStarted, {
      ...succeeded,
      user_message_uuids: [cli.prompts[0]?.uuid],
    })

  it.effect("keeps the turn until the CLI is idle, so a sub-agent that outlives Claude's reply reports to it", () =>
    lifecycle(
      Effect.gen(function* () {
        sdk.respond = parentEnds
        const turn = yield* startTurn()
        yield* until(() => turn.events.some((event) => event.type === "subagent_updated"))
        yield* settle
        expect(reported(turn.events)).toEqual(["subagent running"])

        latestCli().push(
          taskNotification("agent-1", { summary: "Memoized the rows" }),
          init("session-1"),
          textDelta("The audit finished"),
          succeeded,
          sessionState("idle"),
        )
        yield* Fiber.join(turn.fiber)
        expect(reported(turn.events)).toEqual([
          "subagent running",
          "subagent completed",
          "The audit finished",
          "turn_completed",
        ])
      }),
    ),
  )

  it.effect("answers a steer the CLI reads only after it reported idle", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) => {
          if (cli.prompts.length === 1) parentEnds(cli)
        }
        const turn = yield* startTurn()
        yield* until(() => turn.events.some((event) => event.type === "subagent_updated"))
        yield* provider.steer!("thread-1", "How is it going?", [], "now")
        yield* until(() => latestCli().prompts.length === 2)
        const steer = latestCli().prompts[1]?.uuid
        latestCli().push(taskNotification("agent-1"), sessionState("idle"))
        yield* settle

        latestCli().push(
          sessionState("running"),
          textDelta("All done", steer),
          { ...succeeded, user_message_uuids: [steer] },
          sessionState("idle"),
        )
        yield* Fiber.join(turn.fiber)
        expect(reported(turn.events)).toEqual(["subagent running", "subagent completed", "All done", "turn_completed"])
      }),
    ),
  )
  it.effect("keeps a wake that arrives during an asynchronous model switch", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) =>
          cli.push(
            sessionState("running"),
            init("session-1"),
            { ...succeeded, user_message_uuids: [cli.prompts.at(-1)?.uuid] },
            sessionState("idle"),
          )
        yield* runTurn()
        const modelSwitch = Promise.withResolvers<void>()
        sdk.setModel = () => modelSwitch.promise
        const send = yield* provider
          .runTurn(turnInput({ model: "claude-opus-5-5" }))
          .pipe(Stream.runCollect, Effect.result, Effect.forkChild)
        yield* until(() => latestCli().setModel.mock.calls.length === 1)
        const wake = yield* Stream.runHead(provider.wakes ?? Stream.empty).pipe(Effect.forkChild)
        latestCli().push(sessionState("running"))
        const woken = Option.getOrThrow(yield* Fiber.join(wake))

        modelSwitch.resolve()
        const result = yield* Fiber.join(send)
        expect(result._tag).toBe("Failure")
        expect(latestCli().prompts).toHaveLength(1)
        latestCli().push(textDelta("The shell finished"), succeeded, sessionState("idle"))
        expect(reported(yield* Stream.runCollect(woken.events))).toEqual(["The shell finished", "turn_completed"])
      }),
    ),
  )

  it.effect("discards an unclaimed wake once without interrupting a replacement turn", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        yield* runTurn()
        const wake = yield* Stream.runHead(provider.wakes ?? Stream.empty).pipe(Effect.forkChild)
        latestCli().push(sessionState("running"))
        const woken = Option.getOrThrow(yield* Fiber.join(wake))
        yield* woken.discard
        yield* woken.discard
        expect(latestCli().interrupt).toHaveBeenCalledOnce()

        sdk.respond = () => undefined
        const replacement = yield* startTurn()
        yield* until(() => latestCli().prompts.length === 2)
        yield* woken.discard
        expect(latestCli().interrupt).toHaveBeenCalledOnce()
        latestCli().push({ ...succeeded, user_message_uuids: [latestCli().prompts[1]?.uuid] }, sessionState("idle"))
        yield* Fiber.join(replacement.fiber)
      }),
    ),
  )

  it.effect("drops a discarded wake's late unstamped output and result without ending a replacement turn", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        yield* runTurn()
        const wake = yield* Stream.runHead(provider.wakes ?? Stream.empty).pipe(Effect.forkChild)
        latestCli().push(sessionState("running"))
        const woken = Option.getOrThrow(yield* Fiber.join(wake))

        const hungInterrupt = Promise.withResolvers<undefined>()
        latestCli().interrupt.mockImplementationOnce(() => hungInterrupt.promise)
        const discarding = yield* Effect.forkDetach(woken.discard, { startImmediately: true })
        expect(latestCli().interrupt).toHaveBeenCalledOnce()

        sdk.respond = () => undefined
        const replacement = yield* startTurn()
        yield* until(() => latestCli().prompts.length === 2)

        latestCli().push(
          textDelta("stale wake output"),
          {
            type: "user",
            message: {
              role: "user",
              content: [{ type: "tool_result", tool_use_id: "stale-tool", content: "ok" }],
            },
            parent_tool_use_id: null,
            session_id: "session-1",
          },
          succeeded,
          sessionState("idle"),
        )
        yield* Effect.yieldNow
        expect(replacement.events).toEqual([])

        hungInterrupt.resolve(undefined)
        yield* Fiber.join(discarding)

        latestCli().push(
          { ...textDelta("replacement reply"), user_message_uuids: [latestCli().prompts[1]?.uuid] },
          { ...succeeded, user_message_uuids: [latestCli().prompts[1]?.uuid] },
          sessionState("idle"),
        )
        yield* Fiber.join(replacement.fiber)
        expect(reported(replacement.events)).toEqual(["replacement reply", "turn_completed"])
      }),
    ),
  )

  it.effect("drops a late unstamped result when a wake is discarded after a held result", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) =>
          cli.push(
            sessionState("running"),
            init("session-1"),
            { ...succeeded, user_message_uuids: [cli.prompts[0]?.uuid] },
            sessionState("idle"),
          )
        yield* runTurn()
        const wake = yield* Stream.runHead(provider.wakes ?? Stream.empty).pipe(Effect.forkChild)
        latestCli().push(sessionState("running"))
        const woken = Option.getOrThrow(yield* Fiber.join(wake))

        latestCli().push(succeeded)
        yield* Effect.yieldNow

        yield* woken.discard
        expect(latestCli().interrupt).toHaveBeenCalledOnce()

        sdk.respond = () => undefined
        const replacement = yield* startTurn()
        yield* until(() => latestCli().prompts.length === 2)

        latestCli().push(
          { type: "system", subtype: "status", status: "compacting", session_id: "session-1" },
          succeeded,
          sessionState("idle"),
        )
        yield* Effect.yieldNow
        expect(replacement.events).toEqual([])

        latestCli().push(
          { ...textDelta("replacement after held wake"), user_message_uuids: [latestCli().prompts[1]?.uuid] },
          { ...succeeded, user_message_uuids: [latestCli().prompts[1]?.uuid] },
          sessionState("idle"),
        )
        yield* Fiber.join(replacement.fiber)
        expect(reported(replacement.events)).toEqual(["replacement after held wake", "turn_completed"])
      }),
    ),
  )

  it.effect("completes an unstamped replacement turn after discarding a held-result wake with no idle in between", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        yield* runTurn()
        const wake = yield* Stream.runHead(provider.wakes ?? Stream.empty).pipe(Effect.forkChild)
        latestCli().push(sessionState("running"))
        const woken = Option.getOrThrow(yield* Fiber.join(wake))

        latestCli().push(succeeded)
        yield* Effect.yieldNow

        yield* woken.discard
        expect(latestCli().interrupt).toHaveBeenCalledOnce()

        sdk.respond = () => undefined
        const replacement = yield* startTurn()
        yield* until(() => latestCli().prompts.length === 2)

        latestCli().push(textDelta("unstamped replacement"), succeeded, sessionState("idle"))
        yield* Fiber.join(replacement.fiber)
        expect(reported(replacement.events)).toEqual(["unstamped replacement", "turn_completed"])
      }),
    ),
  )

  it.effect("drops multiple late unstamped results from a discarded wake before idle on a stamping CLI", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) =>
          cli.push(
            sessionState("running"),
            init("session-1"),
            { ...succeeded, user_message_uuids: [cli.prompts[0]?.uuid] },
            sessionState("idle"),
          )
        yield* runTurn()
        const wake = yield* Stream.runHead(provider.wakes ?? Stream.empty).pipe(Effect.forkChild)
        latestCli().push(sessionState("running"))
        const woken = Option.getOrThrow(yield* Fiber.join(wake))

        yield* woken.discard
        expect(latestCli().interrupt).toHaveBeenCalledOnce()

        sdk.respond = () => undefined
        const replacement = yield* startTurn()
        yield* until(() => latestCli().prompts.length === 2)

        latestCli().push(succeeded, textDelta("second stale wake frame"), succeeded, sessionState("idle"))
        yield* Effect.yieldNow
        expect(replacement.events).toEqual([])

        latestCli().push(
          { ...textDelta("clean replacement reply"), user_message_uuids: [latestCli().prompts[1]?.uuid] },
          { ...succeeded, user_message_uuids: [latestCli().prompts[1]?.uuid] },
          sessionState("idle"),
        )
        yield* Fiber.join(replacement.fiber)
        expect(reported(replacement.events)).toEqual(["clean replacement reply", "turn_completed"])
      }),
    ),
  )

  it.effect("reports a stopped replacement turn as interrupted when idle follows a withdrawn prompt", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) =>
          cli.push(
            sessionState("running"),
            init("session-1"),
            { ...succeeded, user_message_uuids: [cli.prompts[0]?.uuid] },
            sessionState("idle"),
          )
        yield* runTurn()
        const wake = yield* Stream.runHead(provider.wakes ?? Stream.empty).pipe(Effect.forkChild)
        latestCli().push(sessionState("running"))
        const woken = Option.getOrThrow(yield* Fiber.join(wake))
        latestCli().push(textDelta("wake still working"))
        yield* Effect.yieldNow

        yield* woken.discard

        sdk.respond = () => undefined
        const replacement = yield* startTurn(turnInput({ onWithdrawn: Effect.void }))
        yield* until(() => latestCli().prompts.length === 2)
        const prompt2 = latestCli().prompts[1]?.uuid

        latestCli().interrupt.mockImplementationOnce(() => Promise.resolve({ still_queued: [], cancelled: [prompt2] }))
        yield* provider.interrupt("thread-1")
        yield* Effect.yieldNow
        expect(replacement.events).toEqual([])

        latestCli().push(succeeded, sessionState("idle"))
        yield* Fiber.join(replacement.fiber)
        expect(replacement.events.at(-1)).toStrictEqual({
          type: "turn_failed",
          message: "Turn interrupted",
        })
      }),
    ),
  )

  it.effect(
    "denies tool approval and question requests from a discarded wake without leaking into a replacement turn",
    () =>
      lifecycle(
        Effect.gen(function* () {
          const provider = yield* ClaudeProvider
          sdk.respond = (cli) =>
            cli.push(
              sessionState("running"),
              init("session-1"),
              { ...succeeded, user_message_uuids: [cli.prompts[0]?.uuid] },
              sessionState("idle"),
            )
          yield* runTurn()
          const wake = yield* Stream.runHead(provider.wakes ?? Stream.empty).pipe(Effect.forkChild)
          latestCli().push(sessionState("running"))
          const woken = Option.getOrThrow(yield* Fiber.join(wake))

          const hungInterrupt = Promise.withResolvers<undefined>()
          latestCli().interrupt.mockImplementationOnce(() => hungInterrupt.promise)
          const discarding = yield* Effect.forkDetach(woken.discard, { startImmediately: true })
          expect(latestCli().interrupt).toHaveBeenCalledOnce()

          sdk.respond = () => undefined
          const replacement = yield* startTurn()
          yield* until(() => latestCli().prompts.length === 2)

          const deniedApproval = yield* Effect.promise(() => latestCli().askTool("Bash", { command: "echo stale" }))
          expect(deniedApproval).toStrictEqual({ behavior: "deny", message: "Turn interrupted" })
          const deniedQuestion = yield* Effect.promise(() =>
            latestCli().askTool("AskUserQuestion", {
              questions: [{ question: "Stale?", header: "Stale", options: [] }],
            }),
          )
          expect(deniedQuestion).toStrictEqual({ behavior: "deny", message: "Turn interrupted" })
          expect(replacement.events).toEqual([])

          latestCli().push(succeeded, sessionState("idle"))
          hungInterrupt.resolve(undefined)
          yield* Fiber.join(discarding)

          latestCli().push(
            { ...textDelta("replacement done"), user_message_uuids: [latestCli().prompts[1]?.uuid] },
            { ...succeeded, user_message_uuids: [latestCli().prompts[1]?.uuid] },
            sessionState("idle"),
          )
          yield* Fiber.join(replacement.fiber)
          expect(reported(replacement.events)).toEqual(["replacement done", "turn_completed"])
        }),
      ),
  )

  it.effect("hands the runner a turn the CLI starts by itself after going idle", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.respond = (cli) =>
          cli.push(
            sessionState("running"),
            init("session-1"),
            { ...succeeded, user_message_uuids: [cli.prompts[0]?.uuid] },
            sessionState("idle"),
          )
        yield* runTurn()
        const wake = yield* Stream.runHead(provider.wakes ?? Stream.empty).pipe(Effect.forkChild)

        latestCli().push(
          sessionState("running"),
          subagentStarted,
          taskNotification("agent-1"),
          textDelta("The shell finished"),
          succeeded,
          sessionState("idle"),
        )
        const woken = Option.getOrThrow(yield* Fiber.join(wake))
        expect(woken).toMatchObject({ threadId: "thread-1", sessionId: "session-1" })
        expect(reported(yield* Stream.runCollect(woken.events))).toEqual([
          "subagent running",
          "subagent completed",
          "The shell finished",
          "turn_completed",
        ])
      }),
    ),
  )
})

describe("Claude commands", () => {
  it.effect("lists commands again after a failed probe", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.supportedCommands = () => Promise.reject(new Error("spawn claude ENOENT"))
        yield* provider.listCommands({ threadId: "thread-1", cwd: "/repo", home: null }).pipe(Effect.flip)

        sdk.supportedCommands = () => Promise.resolve([{ name: "review", description: "", argumentHint: "" }])
        const listed = yield* provider.listCommands({ threadId: "thread-1", cwd: "/repo", home: null })
        expect(listed.map((command) => command.name)).toEqual(["review"])
      }),
    ),
  )
})

describe("Claude models", () => {
  it.effect("asks the CLI again after a failed listing, so a fresh install shows its models", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        sdk.supportedModels = () => Promise.reject(new Error("spawn claude ENOENT"))
        expect(yield* provider.listModels).not.toHaveLength(0)

        sdk.supportedModels = () =>
          Promise.resolve([{ value: "claude-next", displayName: "Claude Next", description: "" }])
        expect((yield* provider.listModels).map((model) => model.id)).toEqual(["claude-next"])
      }),
    ),
  )

  it.effect("lists the models of an updated or replaced CLI right away", () =>
    lifecycle(
      Effect.gen(function* () {
        const provider = yield* ClaudeProvider
        const lists = (value: string) => () => Promise.resolve([{ value, displayName: value, description: "" }])
        sdk.supportedModels = lists("claude-old")
        yield* provider.listModels

        sdk.supportedModels = lists("claude-new")
        expect((yield* provider.listModels).map((model) => model.id)).toEqual(["claude-old"])

        installed.version = "2.1.358"
        expect((yield* provider.listModels).map((model) => model.id)).toEqual(["claude-new"])

        sdk.supportedModels = lists("claude-other")
        installed.dir = "/opt/other/"
        expect((yield* provider.listModels).map((model) => model.id)).toEqual(["claude-other"])
        installed.dir = ""
      }),
    ),
  )
})

const onMagpie = <A, E>(effect: Effect.Effect<A, E, MagpieProvider>) =>
  Effect.suspend(() => {
    sdk.clis.length = 0
    sdk.respond = completeWith(succeeded)
    sdk.setModel = () => Promise.resolve()
    gateway.origin = "http://127.0.0.1:3425"
    gateway.models = [
      {
        id: "openrouter/deepseek-v4",
        display_name: "DeepSeek V4",
        reasoning_levels: ["low", "high", "max"],
        service_tiers: [{ id: "priority" }],
      },
      { id: "moonshot/kimi-k3" },
    ]
    return effect
  }).pipe(Effect.provide(MagpieProvider.layer.pipe(Layer.provide(magpieDependencies()))))

const flagEnv = (cli: InstanceType<typeof sdk.FakeQuery>) => flagSettings(cli).env

const magpieTurn = (model: string, fastMode = false) =>
  Effect.gen(function* () {
    const provider = yield* MagpieProvider
    yield* provider.runTurn(turnInput({ model, fastMode })).pipe(Stream.runCollect)
    yield* settle
  })

describe("magpie", () => {
  it.effect("leaves Claude's login command out of a signed-out turn on a Claude model", () =>
    onMagpie(
      Effect.gen(function* () {
        const signedOutMessages = signedOut().flatMap((step) => (step.type === "sdk" ? [step.message] : []))
        sdk.respond = (cli) => cli.push(init("session-1"), ...signedOutMessages)
        const provider = yield* MagpieProvider
        const events = yield* provider.runTurn(turnInput({ model: "claude-opus-5-5" })).pipe(Stream.runCollect)
        expect([...events].at(-1)).toStrictEqual({ type: "turn_failed", message: signedOutMessage, signedOut: true })
      }),
    ),
  )

  it.effect("names magpie in the errors its harness raises", () =>
    onMagpie(
      Effect.gen(function* () {
        sdk.supportedCommands = () => Promise.reject(new Error("spawn claude ENOENT"))
        const provider = yield* MagpieProvider
        const error = yield* provider.listCommands({ threadId: "thread-1", cwd: "/repo", home: null }).pipe(Effect.flip)
        expect(error.provider).toBe("magpie")
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => (sdk.supportedCommands = () => Promise.resolve([]))))),
  )

  it.effect("starts Claude Code with the gateway in its flag settings, over the user's settings.json", () =>
    onMagpie(
      Effect.gen(function* () {
        yield* magpieTurn("openrouter/deepseek-v4")
        const { options } = latestCli()
        expect(options.model).toBe("openrouter/deepseek-v4")
        expect(flagEnv(latestCli())).toMatchObject({
          ANTHROPIC_BASE_URL: "http://127.0.0.1:3425",
          ANTHROPIC_API_KEY: "",
          ANTHROPIC_SMALL_FAST_MODEL: "openrouter/deepseek-v4",
          CLAUDE_CODE_SUBAGENT_MODEL: "openrouter/deepseek-v4",
          CLAUDE_CODE_MODEL_CAPABILITIES: "openrouter/deepseek-v4=effort,max_effort",
        })
      }),
    ),
  )

  it.effect("resumes in a new CLI pinned to the next model when the thread changes model", () =>
    onMagpie(
      Effect.gen(function* () {
        yield* magpieTurn("openrouter/deepseek-v4")
        const first = latestCli()
        yield* magpieTurn("moonshot/kimi-k3")
        expect(first.close).toHaveBeenCalled()
        expect(first.setModel).not.toHaveBeenCalled()
        expect(latestCli().options.resume).toBe("session-1")
        expect(flagEnv(latestCli())).toMatchObject({
          CLAUDE_CODE_SUBAGENT_MODEL: "moonshot/kimi-k3",
        })
      }),
    ),
  )

  it.effect("resumes in a new CLI that asks for the fast speed when the thread turns fast mode on", () =>
    onMagpie(
      Effect.gen(function* () {
        yield* magpieTurn("openrouter/deepseek-v4")
        const first = latestCli()
        expect(flagEnv(first)).toMatchObject({ CLAUDE_CODE_EXTRA_BODY: "{}" })

        yield* magpieTurn("openrouter/deepseek-v4", true)
        expect(first.close).toHaveBeenCalled()
        expect(latestCli().options.resume).toBe("session-1")
        expect(flagEnv(latestCli())).toMatchObject({ CLAUDE_CODE_EXTRA_BODY: '{"speed":"fast"}' })
      }),
    ),
  )

  it.effect("fails a model change that would end the thread's background shell, and keeps the shell", () =>
    onMagpie(
      Effect.gen(function* () {
        sdk.respond = (cli) => cli.push(init("session-1"), backgroundTasks({ task_id: "shell-1" }), succeeded)
        yield* magpieTurn("openrouter/deepseek-v4")
        const first = latestCli()

        const provider = yield* MagpieProvider
        const error = yield* provider
          .runTurn(turnInput({ model: "moonshot/kimi-k3" }))
          .pipe(Stream.runCollect, Effect.flip)
        expect(error).toMatchObject({ provider: "magpie", message: expect.stringContaining("npm run dev") })
        expect(first.close).not.toHaveBeenCalled()
        expect(sdk.clis).toHaveLength(1)

        first.push(backgroundTasks())
        yield* settle
        sdk.respond = completeWith(succeeded)
        yield* magpieTurn("moonshot/kimi-k3")
        expect(first.close).toHaveBeenCalled()
        expect(latestCli().options.resume).toBe("session-1")
      }),
    ),
  )

  it.effect("fails the turn before starting Claude Code when magpie is not running", () =>
    onMagpie(
      Effect.gen(function* () {
        gateway.origin = null
        const provider = yield* MagpieProvider
        const error = yield* provider
          .runTurn(turnInput({ model: "moonshot/kimi-k3" }))
          .pipe(Stream.runCollect, Effect.flip)
        expect(error).toMatchObject({ provider: "magpie", message: expect.stringMatching(/magpie is not running/) })
        expect(sdk.clis).toHaveLength(0)
      }),
    ),
  )
})

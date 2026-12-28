import { mkdtempSync, readFileSync, realpathSync, watch, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Fiber, Layer, PubSub, Queue, Stream } from "effect"
import { TestClock } from "effect/testing"
import type { AgentEvent, RunTurnInput } from "../../../shared/agent.ts"
import { agentPidsOf } from "../../services/Ports.ts"
import { AntigravityProvider } from "../antigravity/index.ts"
import { keepResultImages } from "../antigravity/toolCalls.ts"
import { AgentBinaries } from "../binary.ts"
import { grokDialect } from "../grok/dialect.ts"
import type { AcpDialect } from "./dialect.ts"
import { instructionsUpdate } from "../instructions.ts"
import { makeAcpProvider } from "./index.ts"

const FAKE_AGENT = join(import.meta.dirname, "fakeAgent.ts")

type Logged = {
  id?: number | string
  method?: string
  answered?: string
  exited?: boolean
  startedIn?: string
  error?: { code: number }
  params?: { sessionId?: string; prompt?: Array<{ type: string; text?: string }>; [key: string]: unknown }
  result?: unknown
}

const setup = (
  env: Record<string, string> = {},
  forgetSession?: (sessionId: string) => Effect.Effect<void>,
  dialect?: AcpDialect,
  asksWithForms = false,
) => {
  const logPath = join(mkdtempSync(join(tmpdir(), "kk-fake-acp-")), "log.jsonl")
  writeFileSync(logPath, "")
  const provider = makeAcpProvider({
    id: "opencode",
    binary: process.execPath,
    args: [FAKE_AGENT],
    env: { FAKE_ACP_LOG: logPath, ...env },
    loginCommand: "fake login",
    account: Effect.succeed({ type: "external", service: "fake" }),
    ...(forgetSession && { forgetSession }),
    ...(dialect && { dialect }),
    asksWithForms,
  })
  const received = (): Array<Logged> =>
    readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  return { provider, received, logPath }
}

const agentProcesses = Effect.acquireRelease(
  Effect.callback<{ readonly path: string; readonly allExited: Effect.Effect<void>; readonly close: () => void }>(
    (resume) => {
      const path = join(mkdtempSync(join(tmpdir(), "kk-acp-lifeline-")), "agent.sock")
      let started = 0
      let open = 0
      const waiters = new Set<() => void>()
      const server = createServer((socket) => {
        started++
        open++
        socket.resume()
        socket.on("close", () => {
          open--
          for (const waiter of waiters) waiter()
        })
      })
      const allExited = Effect.callback<void>((done) => {
        const check = () => {
          if (started === 0 || open > 0) return
          waiters.delete(check)
          done(Effect.void)
        }
        waiters.add(check)
        check()
        return Effect.sync(() => waiters.delete(check))
      })
      server.listen(path, () =>
        resume(Effect.succeed({ path, allExited, running: () => open, close: () => server.close() })),
      )
    },
  ),
  ({ close }) => Effect.sync(close),
)

const logged = (logPath: string, method: string, times = 1) =>
  Effect.callback<void>((resume) => {
    const check = () => {
      if (readFileSync(logPath, "utf8").split(`"method":"${method}"`).length - 1 < times) return
      watcher.close()
      resume(Effect.void)
    }
    const watcher = watch(logPath, check)
    check()
    return Effect.sync(() => watcher.close())
  })

const ids = (models: ReadonlyArray<{ readonly id: string }>) => models.map((model) => model.id)

const input = (fields: Partial<RunTurnInput> = {}): RunTurnInput => ({
  threadId: "t1",
  prompt: "hello",
  attachments: [],
  cwd: tmpdir(),
  tmpDirectory: tmpdir(),
  model: "fake/default",
  effort: null,
  fastMode: false,
  autoCompactTokens: null,
  accessMode: "supervised",
  resumeSessionId: null,
  forkAt: null,
  home: null,
  mcpServer: { url: "http://127.0.0.1:9/mcp", headers: { authorization: "Bearer test" } },
  services: [],
  instructions: "You run inside HinaCode.",
  unreadablePaths: [],
  ...fields,
})

const textOf = (events: ReadonlyArray<AgentEvent>) =>
  events.flatMap((event) => (event.type === "text_delta" ? [event.text] : [])).join("")

type Provider = Effect.Success<ReturnType<typeof setup>["provider"]>

const startTurn = (provider: Provider, turn: RunTurnInput) =>
  Effect.gen(function* () {
    const events: Array<AgentEvent> = []
    const arrived = yield* PubSub.unbounded<AgentEvent>()
    const fiber = yield* provider.runTurn(turn).pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => events.push(event)).pipe(Effect.andThen(PubSub.publish(arrived, event))),
      ),
      Effect.forkChild,
    )
    const until = (predicate: (event: AgentEvent) => boolean) =>
      Effect.gen(function* () {
        const updates = yield* PubSub.subscribe(arrived)
        const seen = events.find(predicate)
        if (seen !== undefined) return seen
        while (true) {
          const event = yield* PubSub.take(updates)
          if (predicate(event)) return event
        }
      }).pipe(Effect.scoped)
    return { fiber, events, until }
  })

const runToEnd = (provider: Provider, turn: RunTurnInput) =>
  provider.runTurn(turn).pipe(
    Stream.runCollect,
    Effect.map((chunk) => [...chunk]),
  )

const types = (events: ReadonlyArray<AgentEvent>) => events.map((event) => event.type)

describe("makeAcpProvider", () => {
  it.live("streams a turn and puts the instructions only on a new session's first prompt", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const provider = yield* make
      const events = yield* runToEnd(provider, input())
      expect(events).toStrictEqual([
        { type: "session_bound", providerSessionId: "ses_1" },
        { type: "reasoning_delta", text: "Thinking" },
        {
          type: "tool_call_started",
          callId: expect.stringMatching(/-plan-1$/),
          name: "update_plan",
          input: { plan: [{ step: "Reply", status: "in_progress" }] },
        },
        {
          type: "tool_call_finished",
          callId: expect.stringMatching(/-plan-1$/),
          output: "Plan updated",
          isError: false,
        },
        { type: "text_delta", text: "echo: hello" },
        {
          type: "turn_completed",
          usage: { inputTokens: 10, outputTokens: 3, context: { usedTokens: 1200, maxTokens: 200000 } },
        },
      ])

      yield* runToEnd(provider, input({ prompt: "again", resumeSessionId: "ses_1" }))
      const prompts = received().filter((message) => message.method === "session/prompt")
      expect(prompts.map((message) => message.params?.prompt)).toStrictEqual([
        [
          { type: "text", text: "You run inside HinaCode.", annotations: { audience: ["assistant"] } },
          { type: "text", text: "hello" },
        ],
        [{ type: "text", text: "again" }],
      ])
      const opened = received().find((message) => message.method === "session/new")
      expect(opened?.params).toStrictEqual({
        cwd: tmpdir(),
        mcpServers: [
          {
            type: "http",
            name: "hinacode",
            url: "http://127.0.0.1:9/mcp",
            headers: [{ name: "authorization", value: "Bearer test" }],
          },
        ],
      })
      expect(received().filter((message) => message.method?.startsWith("session/set_"))).toStrictEqual([])
      expect(yield* provider.listCommands({ threadId: "t1", cwd: tmpdir(), home: null })).toStrictEqual([
        { trigger: "/", name: "review", description: "Review the diff", argumentHint: "branch" },
      ])
    }).pipe(Effect.scoped),
  )

  it.live("tells an existing session what changed in its instructions", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const instructions = (folders: string) =>
        `<hinacode>\nBe brief.\n</hinacode>\n\n<project>\nFolders: ${folders}\n</project>`
      const resumed = (prompt: string, folders: string) =>
        input({ prompt, instructions: instructions(folders), resumeSessionId: "ses_1" })
      const instructionsBlock = (text: string | null) =>
        text === null ? [] : [{ type: "text", text, annotations: { audience: ["assistant"] } }]
      const sent = () =>
        received()
          .filter((message) => message.method === "session/prompt")
          .map((message) => message.params?.prompt)

      const provider = yield* make
      yield* runToEnd(provider, input({ instructions: instructions("web") }))
      yield* runToEnd(provider, resumed("same", "web"))
      yield* runToEnd(provider, resumed("/review", "web, api"))
      yield* runToEnd(provider, resumed("changed", "web, api"))
      yield* runToEnd(provider, resumed("same again", "web, api"))
      const restarted = yield* make
      yield* runToEnd(restarted, resumed("after a restart", "web, api"))

      const update = (seen: string) => instructionsUpdate(seen, instructions("web, api"))
      expect(update(instructions("web"))).not.toContain("Be brief.")
      expect(sent()).toStrictEqual([
        [...instructionsBlock(instructions("web")), { type: "text", text: "hello" }],
        [{ type: "text", text: "same" }],
        [{ type: "text", text: "/review" }],
        [...instructionsBlock(update(instructions("web"))), { type: "text", text: "changed" }],
        [{ type: "text", text: "same again" }],
        [...instructionsBlock(update("")), { type: "text", text: "after a restart" }],
      ])
    }).pipe(Effect.scoped),
  )

  it.live("repeats all instructions, the dialect's too, until a prompt an agent keeps", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup({ FAKE_ACP_DIALECT: "grok" }, undefined, grokDialect)
      const provider = yield* make
      const project = (folders: string) => `<project>\nFolders: ${folders}\n</project>`
      const resumed = (prompt: string, folders = "web") =>
        input({ prompt, instructions: project(folders), resumeSessionId: "ses_old" })
      yield* runToEnd(provider, resumed("malformed")).pipe(Effect.flip)
      yield* runToEnd(provider, resumed("refuse"))
      yield* runToEnd(provider, resumed("kept"))
      yield* runToEnd(provider, resumed("known"))
      yield* runToEnd(provider, resumed("malformed", "web, api")).pipe(Effect.flip)
      yield* runToEnd(provider, resumed("changed back"))
      const told = received()
        .filter((message) => message.method === "session/prompt")
        .map((message) => (message.params?.prompt ?? []).slice(0, -1).map(({ text }) => text))
      const everything = [instructionsUpdate("", `${project("web")}\n\n${grokDialect.instructions}`)]
      const changed = [instructionsUpdate(project("web"), project("web, api"))]
      expect(everything[0]).toContain("Background commands")
      expect(told).toStrictEqual([everything, everything, everything, [], changed, everything])
    }).pipe(Effect.scoped),
  )

  it.live("repeats changed and removed instructions after a turn the user stopped", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const provider = yield* make
      const project = (folders: string) => `<project>\nFolders: ${folders}\n</project>`
      const before = `<hinacode>\nBe brief.\n</hinacode>\n\n<devices>\nTap.\n</devices>\n\n${project("web")}`
      const after = `<hinacode>\nBe brief.\n</hinacode>\n\n${project("web, api")}`
      const resumed = (prompt: string) => input({ prompt, instructions: after, resumeSessionId: "ses_1" })
      yield* runToEnd(provider, input({ instructions: before }))
      const held = yield* startTurn(provider, resumed("hold"))
      yield* held.until((event) => event.type === "tool_call_started")
      yield* provider.interrupt("t1")
      yield* Fiber.join(held.fiber)
      yield* runToEnd(provider, resumed("malformed")).pipe(Effect.flip)
      yield* runToEnd(provider, resumed("[HinaCode] @thread:w1 ended its turn."))
      yield* runToEnd(provider, resumed("known"))
      const told = received()
        .filter((message) => message.method === "session/prompt")
        .map((message) => (message.params?.prompt ?? []).slice(0, -1).map(({ text }) => text))
      const everything = [instructionsUpdate("<devices>\n</devices>", after)]
      expect(everything[0]).toContain("<devices>\nNo longer applies.\n</devices>")
      expect(told).toStrictEqual([[before], [instructionsUpdate(before, after)], everything, everything, []])
    }).pipe(Effect.scoped),
  )

  it.live("asks before a supervised edit, then finishes the tool call it approved", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const provider = yield* make
      const turn = yield* startTurn(provider, input({ prompt: "ask" }))
      const requested = yield* turn.until((event) => event.type === "approval_requested")
      if (requested.type !== "approval_requested") throw new Error("expected an approval")
      expect(requested.request).toStrictEqual({
        id: expect.any(String),
        threadId: "t1",
        provider: "opencode",
        callId: "call_write",
        kind: "patch",
        title: "Edit file",
        detail: "--- /fake/hello.txt\n+++ /fake/hello.txt\n+hi\n",
        input: { filePath: "/fake/hello.txt", content: "hi" },
      })
      yield* provider.respondApproval(requested.request.id, "allow")
      yield* Fiber.join(turn.fiber)

      expect(types(turn.events)).toStrictEqual([
        "session_bound",
        "tool_call_started",
        "approval_requested",
        "approval_resolved",
        "tool_call_finished",
        "file_changed",
        "text_delta",
        "turn_completed",
      ])
      expect(turn.events).toContainEqual({ type: "file_changed", path: "/fake/hello.txt" })
      const answers = received().filter((message) => message.id === 1 && message.method === undefined)
      expect(answers.map((message) => message.result)).toStrictEqual([
        { outcome: { outcome: "selected", optionId: "once" } },
      ])
      expect(received().find((message) => message.answered === "fs/write_text_file")?.error?.code).toBe(-32601)
    }).pipe(Effect.scoped),
  )

  it.live("answers a command itself in full mode", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const provider = yield* make
      const events = yield* runToEnd(provider, input({ prompt: "ask to run", accessMode: "full" }))
      expect(types(events)).not.toContain("approval_requested")
      expect(events).toContainEqual({
        type: "tool_call_finished",
        callId: "call_run",
        output: "Removed build.",
        isError: false,
      })
      const answer = received().find((message) => message.id === 0 && message.method === undefined)
      expect(answer?.result).toStrictEqual({ outcome: { outcome: "selected", optionId: "once" } })
    }).pipe(Effect.scoped),
  )

  it.live("asks before a command in auto mode", () =>
    Effect.gen(function* () {
      const { provider: make } = setup()
      const provider = yield* make
      const turn = yield* startTurn(provider, input({ prompt: "ask to run", accessMode: "auto" }))
      const requested = yield* turn.until((event) => event.type === "approval_requested")
      if (requested.type !== "approval_requested") throw new Error("expected an approval")
      expect(requested.request).toMatchObject({ kind: "command", title: "Run command", detail: "rm -rf build" })
      yield* provider.respondApproval(requested.request.id, "deny")
      yield* Fiber.join(turn.fiber)
      expect(turn.events).toContainEqual({
        type: "tool_call_finished",
        callId: "call_run",
        output: "Rejected",
        isError: true,
      })
    }).pipe(Effect.scoped),
  )

  it.live("interrupts a turn, closing its open tool call and its pending approval", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const provider = yield* make
      const held = yield* startTurn(provider, input({ prompt: "hold" }))
      yield* held.until((event) => event.type === "tool_call_started")
      yield* provider.interrupt("t1")
      yield* Fiber.join(held.fiber)
      expect(held.events.slice(1)).toStrictEqual([
        { type: "tool_call_started", callId: "call_sleep", name: "Bash", input: { command: "sleep 60" } },
        { type: "tool_call_finished", callId: "call_sleep", output: "Interrupted", isError: true },
        { type: "turn_failed", message: "Turn interrupted" },
      ])

      const asking = yield* startTurn(provider, input({ prompt: "ask", resumeSessionId: "ses_1" }))
      yield* asking.until((event) => event.type === "approval_requested")
      yield* provider.interrupt("t1")
      yield* Fiber.join(asking.fiber)
      expect(asking.events.at(-2)).toStrictEqual({
        type: "tool_call_finished",
        callId: "call_write",
        output: "Interrupted",
        isError: true,
      })
      expect(asking.events.at(-1)).toStrictEqual({ type: "turn_failed", message: "Turn interrupted" })
      expect(received().filter((message) => message.method === "session/cancel")).toHaveLength(2)
      const answer = received().find((message) => message.id === 1 && message.method === undefined)
      expect(answer?.result).toStrictEqual({ outcome: { outcome: "cancelled" } })
    }).pipe(Effect.scoped),
  )

  it.live("resumes with session/load and drops the history it replays", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const provider = yield* make
      const events = yield* runToEnd(provider, input({ resumeSessionId: "ses_old", model: "fake/other" }))
      expect(events[0]).toStrictEqual({ type: "session_bound", providerSessionId: "ses_old" })
      expect(events.filter((event) => event.type === "text_delta")).toStrictEqual([
        { type: "text_delta", text: "echo: hello" },
      ])
      expect(received().find((message) => message.method === "session/load")?.params).toMatchObject({
        sessionId: "ses_old",
        cwd: tmpdir(),
      })
      expect(received().find((message) => message.method === "session/set_config_option")?.params).toStrictEqual({
        sessionId: "ses_old",
        configId: "model",
        value: "fake/other",
      })
      const prompt = received().find((message) => message.method === "session/prompt")?.params?.prompt
      expect(prompt).toStrictEqual([
        {
          type: "text",
          text: instructionsUpdate("", "You run inside HinaCode."),
          annotations: { audience: ["assistant"] },
        },
        { type: "text", text: "hello" },
      ])
    }).pipe(Effect.scoped),
  )

  it.live("fails the turn rather than start a session without the thread's history", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const provider = yield* make
      const error = yield* runToEnd(provider, input({ resumeSessionId: "ses_missing" })).pipe(Effect.flip)
      expect(error.message).toBe("opencode session/load failed: Session not found")
      expect(received().filter((message) => message.method === "session/new")).toStrictEqual([])
    }).pipe(Effect.scoped),
  )

  it.live("lists models from configOptions with the agent's default first", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const provider = yield* make
      const models = yield* provider.listModels
      expect(models.map((model) => [model.id, model.label, model.efforts])).toStrictEqual([
        ["fake/default", "Fake Default", []],
        ["fake/other", "Fake Other", ["low", "high"]],
      ])
      yield* provider.listModels
      expect(received().filter((message) => message.method === "session/new")).toHaveLength(1)
    }).pipe(Effect.scoped),
  )

  it.effect("probes models again after an empty list, then once per ten minutes, for all pickers at once", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup({ FAKE_ACP_MODELS: "after-first-session" })
      const provider = yield* make
      const probes = () => received().filter((message) => message.method === "session/new").length

      expect(yield* provider.listModels).toStrictEqual([])
      const [first, second] = yield* Effect.all([provider.listModels, provider.listModels], { concurrency: 2 })
      expect([ids(first), ids(second)]).toStrictEqual([
        ["fake/default", "fake/other"],
        ["fake/default", "fake/other"],
      ])
      expect(probes()).toBe(2)

      yield* TestClock.adjust("9 minutes")
      yield* provider.listModels
      expect(probes()).toBe(2)
    }).pipe(Effect.scoped),
  )

  it.effect("answers with the last models at once after ten minutes, and probes again in the background", () =>
    Effect.gen(function* () {
      const { provider: make, logPath } = setup({ FAKE_ACP_MODELS: "stall-after-first-session" })
      const provider = yield* make
      const models = yield* provider.listModels

      yield* TestClock.adjust("11 minutes")
      expect(yield* provider.listModels).toStrictEqual(models)
      yield* logged(logPath, "session/new", 2)
    }).pipe(Effect.scoped),
  )

  it.effect("replaces the last models with the list a background probe brings back", () =>
    Effect.gen(function* () {
      const { provider: make, logPath } = setup({ FAKE_ACP_MODELS: "new-after-first-session" })
      const provider = yield* make
      expect(ids(yield* provider.listModels)).toStrictEqual(["fake/default", "fake/other"])

      yield* TestClock.adjust("11 minutes")
      expect(ids(yield* provider.listModels)).toStrictEqual(["fake/default", "fake/other"])
      yield* logged(logPath, "session/new", 2)
      const refreshed = yield* provider.listModels.pipe(
        Effect.tap(() => Effect.yieldNow),
        Effect.repeat({ until: (models) => models.length === 3 }),
      )
      expect(ids(refreshed)).toStrictEqual(["fake/default", "fake/other", "fake/new"])
    }).pipe(Effect.scoped),
  )

  it.effect("drops the last models once a background probe finds the agent signed out", () =>
    Effect.gen(function* () {
      const { provider: make } = setup({ FAKE_ACP_AUTH: "after-first-session" })
      const provider = yield* make
      const models = yield* provider.listModels

      yield* TestClock.adjust("11 minutes")
      expect(yield* provider.listModels).toStrictEqual(models)
      const error = yield* provider.listModels.pipe(
        Effect.tap(() => Effect.yieldNow),
        Effect.forever,
        Effect.flip,
      )
      expect(error.message).toBe("opencode is not signed in")
    }).pipe(Effect.scoped),
  )

  it.live("shares one failed probe among pickers that open at once, and probes again on the next open", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup({ FAKE_ACP_AUTH: "required" })
      const provider = yield* make
      const probes = () => received().filter((message) => message.method === "session/new").length

      const failures = yield* Effect.all(
        Array.from({ length: 3 }, () => Effect.flip(provider.listModels)),
        {
          concurrency: 3,
        },
      )
      expect(failures.map((error) => error.message)).toStrictEqual(Array(3).fill(failures[0]!.message))
      expect(failures[0]!.message).toBe("opencode is not signed in")
      expect(probes()).toBe(1)

      yield* Effect.flip(provider.listModels)
      expect(probes()).toBe(2)
    }).pipe(Effect.scoped),
  )

  it.live("forgets the sessions its model and command probes open once their agent has exited", () =>
    Effect.gen(function* () {
      const forgotten = yield* Queue.unbounded<{ sessionId: string; exitedAgents: number }>()
      const { provider: make, received } = setup({ FAKE_ACP_EXIT_DELAY_MS: "300" }, (sessionId) =>
        Queue.offer(forgotten, {
          sessionId,
          exitedAgents: received().filter((message) => message.exited === true).length,
        }).pipe(Effect.asVoid),
      )
      const provider = yield* make
      yield* provider.listModels
      expect(yield* Queue.size(forgotten)).toBe(0)
      expect(yield* Queue.take(forgotten)).toStrictEqual({ sessionId: "ses_1", exitedAgents: 1 })
      yield* provider.listCommands({ threadId: "t1", cwd: mkdtempSync(join(tmpdir(), "kk-acp-project-")), home: null })
      expect(yield* Queue.take(forgotten)).toStrictEqual({ sessionId: "ses_2", exitedAgents: 2 })
    }).pipe(Effect.scoped),
  )

  it.live("lists a new thread's commands from a session opened in its cwd, once per cwd", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const provider = yield* make
      const cwd = mkdtempSync(join(tmpdir(), "kk-acp-project-"))
      const review = { trigger: "/", name: "review", description: "Review the diff", argumentHint: "branch" }
      expect(yield* provider.listCommands({ threadId: "t1", cwd, home: null })).toStrictEqual([review])
      expect(yield* provider.listCommands({ threadId: "t2", cwd, home: null })).toStrictEqual([review])
      expect(received().filter((message) => message.method === "session/new")).toMatchObject([
        { params: { cwd, mcpServers: [] } },
      ])
    }).pipe(Effect.scoped),
  )

  it.live("lists commands again after a failed probe", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup({ FAKE_ACP_AUTH: "required" })
      const provider = yield* make
      const cwd = mkdtempSync(join(tmpdir(), "kk-acp-project-"))
      yield* provider.listCommands({ threadId: "t1", cwd, home: null }).pipe(Effect.flip)
      yield* provider.listCommands({ threadId: "t1", cwd, home: null }).pipe(Effect.flip)
      expect(received().filter((message) => message.method === "session/new")).toHaveLength(2)
    }).pipe(Effect.scoped),
  )

  it.live("sets the effort a turn asks for, and refuses one the model does not offer", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const provider = yield* make
      yield* runToEnd(provider, input({ model: "fake/other", effort: "high" }))
      yield* runToEnd(provider, input({ model: "fake/other", effort: null, resumeSessionId: "ses_1" }))
      const efforts = received()
        .filter(
          (message) => message.method === "session/set_config_option" && message.params?.["configId"] === "effort",
        )
        .map((message) => message.params?.["value"])
      expect(efforts).toStrictEqual(["high"])

      const refused = yield* runToEnd(provider, input({ model: "fake/other", effort: "max" })).pipe(Effect.flip)
      expect(refused.message).toBe("fake/other has no max effort. Its levels: low, high.")
      const none = yield* runToEnd(provider, input({ effort: "high" })).pipe(Effect.flip)
      expect(none.message).toBe("fake/default has no high effort. Its levels: none.")
    }).pipe(Effect.scoped),
  )

  it.live("lists models from the older models field and picks one with set_model", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup({ FAKE_ACP_MODELS: "legacy" })
      const provider = yield* make
      expect((yield* provider.listModels).map((model) => model.id)).toStrictEqual(["legacy-default", "legacy-other"])
      yield* runToEnd(provider, input({ model: "legacy-other" }))
      yield* runToEnd(provider, input({ model: "legacy-other", resumeSessionId: "ses_2" }))
      expect(received().filter((message) => message.method === "session/set_model")).toMatchObject([
        { params: { sessionId: "ses_2", modelId: "legacy-other" } },
        { params: { sessionId: "ses_2", modelId: "legacy-other" } },
      ])
    }).pipe(Effect.scoped),
  )

  it.live("tells the developer how to sign in when the agent requires it", () =>
    Effect.gen(function* () {
      const { provider: make } = setup({ FAKE_ACP_AUTH: "required" })
      const provider = yield* make
      const error = yield* runToEnd(provider, input()).pipe(Effect.flip)
      expect(error).toMatchObject({ message: "opencode is not signed in", loginCommand: "fake login" })
    }).pipe(Effect.scoped),
  )

  it.live("starts the agent in the thread's folder", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const provider = yield* make
      const cwd = realpathSync(mkdtempSync(join(tmpdir(), "kk-acp-project-")))
      yield* runToEnd(provider, input({ cwd }))
      expect(received().flatMap((message) => message.startedIn ?? [])).toStrictEqual([cwd])
    }).pipe(Effect.scoped),
  )

  it.live("reads the auth_required error code as signed out whatever its message", () =>
    Effect.gen(function* () {
      const { provider: make } = setup({ FAKE_ACP_AUTH: "code-only" })
      const provider = yield* make
      const error = yield* runToEnd(provider, input()).pipe(Effect.flip)
      expect(error).toMatchObject({ message: "opencode is not signed in", loginCommand: "fake login" })
    }).pipe(Effect.scoped),
  )

  it.live("leaves out steering and refuses an added account", () =>
    Effect.gen(function* () {
      const { provider: make } = setup()
      const provider = yield* make
      expect(provider.steer).toBeUndefined()
      const account = yield* provider.account({ dir: "/tmp/x", binary: "opencode" }).pipe(Effect.flip)
      expect(account.message).toBe("opencode runs on its CLI login only")
      expect(yield* provider.account(null)).toStrictEqual({ type: "external", service: "fake" })
    }).pipe(Effect.scoped),
  )

  it.live("runs each turn in its own agent process, so threads never share MCP credentials", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const provider = yield* make
      const waiting = yield* startTurn(provider, input({ prompt: "ask" }))
      yield* waiting.until((event) => event.type === "approval_requested")
      const other = { url: "http://127.0.0.1:9/mcp", headers: { authorization: "Bearer other" } }
      yield* runToEnd(provider, input({ threadId: "t2", mcpServer: other }))
      yield* provider.interrupt("t1")
      yield* Fiber.join(waiting.fiber)

      expect(received().filter((message) => message.method === "initialize")).toHaveLength(2)
      const credentials = received()
        .filter((message) => message.method === "session/new")
        .map((message) => message.params?.["mcpServers"])
      expect(credentials).toMatchObject([
        [{ headers: [{ name: "authorization", value: "Bearer test" }] }],
        [{ headers: [{ name: "authorization", value: "Bearer other" }] }],
      ])
    }).pipe(Effect.scoped),
  )

  it.live("runs the turn's agent with the thread's tmp folder as its temp directory", () =>
    Effect.gen(function* () {
      const { provider: make } = setup()
      const provider = yield* make
      const threadTmp = mkdtempSync(join(tmpdir(), "hc-thread-"))
      const events = yield* runToEnd(provider, input({ prompt: "tmp", tmpDirectory: threadTmp }))
      expect(events).toContainEqual({ type: "text_delta", text: `${threadTmp} ${threadTmp} ${threadTmp}` })
    }).pipe(Effect.scoped),
  )
})

describe("an ACP agent that fails", () => {
  it.live("fails the turn when the agent exits mid-turn, with its last words, and closes its open tool call", () =>
    Effect.gen(function* () {
      const agents = yield* agentProcesses
      const { provider: make } = setup({ FAKE_ACP_LIFELINE: agents.path })
      const provider = yield* make
      const turn = yield* startTurn(provider, input({ prompt: "crash" }))
      const error = yield* Fiber.join(turn.fiber).pipe(Effect.flip)
      expect(error.message).toMatch(/exited \(code 3/)
      expect(error.message).toContain("fatal: out of memory")
      expect(turn.events.at(-1)).toStrictEqual({
        type: "tool_call_finished",
        callId: "call_build",
        output: "Turn failed",
        isError: true,
      })
      yield* agents.allExited

      const next = yield* runToEnd(provider, input({ threadId: "t2" }))
      expect(next.at(-1)?.type).toBe("turn_completed")
    }).pipe(Effect.scoped),
  )

  it.live("skips stdout lines that are not JSON-RPC and notifications it cannot read", () =>
    Effect.gen(function* () {
      const { provider: make } = setup()
      const provider = yield* make
      const events = yield* runToEnd(provider, input({ prompt: "noise" }))
      expect(events.filter((event) => event.type === "text_delta")).toStrictEqual([
        { type: "text_delta", text: "echo: noise" },
      ])
      expect(events.at(-1)?.type).toBe("turn_completed")
    }).pipe(Effect.scoped),
  )

  it.live("fails a turn whose prompt answer it cannot read, and stops the agent", () =>
    Effect.gen(function* () {
      const agents = yield* agentProcesses
      const { provider: make } = setup({ FAKE_ACP_LIFELINE: agents.path })
      const provider = yield* make
      const error = yield* runToEnd(provider, input({ prompt: "malformed" })).pipe(Effect.flip)
      expect(error.message).toBe("opencode sent an invalid session/prompt response")
      yield* agents.allExited
    }).pipe(Effect.scoped),
  )

  it.live("stops the agent process when the user stops the turn", () =>
    Effect.gen(function* () {
      const agents = yield* agentProcesses
      const { provider: make } = setup({ FAKE_ACP_LIFELINE: agents.path })
      const provider = yield* make
      const held = yield* startTurn(provider, input({ prompt: "hold" }))
      yield* held.until((event) => event.type === "tool_call_started")
      yield* provider.interrupt("t1")
      yield* Fiber.join(held.fiber)
      yield* agents.allExited
    }).pipe(Effect.scoped),
  )

  it.live("registers the turn's agent process with its thread, so the ports it opens show there", () =>
    Effect.gen(function* () {
      const { provider: make } = setup()
      const provider = yield* make
      const held = yield* startTurn(provider, input({ threadId: "ports", prompt: "hold" }))
      yield* held.until((event) => event.type === "tool_call_started")
      const agentPids = [...agentPidsOf("ports")]
      expect(agentPids).toHaveLength(1)
      expect(agentPids[0]).not.toBe(process.pid)
      yield* provider.interrupt("ports")
      yield* Fiber.join(held.fiber)
      expect([...agentPidsOf("ports")]).toStrictEqual([])
    }).pipe(Effect.scoped),
  )

  it.effect("gives up on an agent that never answers initialize, and stops it", () =>
    Effect.gen(function* () {
      const agents = yield* agentProcesses
      const { provider: make, logPath } = setup({ FAKE_ACP_LIFELINE: agents.path, FAKE_ACP_SILENT_INITIALIZE: "1" })
      const provider = yield* make
      const turn = yield* startTurn(provider, input())
      yield* logged(logPath, "initialize")
      yield* TestClock.adjust("31 seconds")
      const error = yield* Fiber.join(turn.fiber).pipe(Effect.flip)
      expect(error.message).toMatch(/did not answer initialize/)
      expect(turn.events).toStrictEqual([])
      yield* agents.allExited
    }).pipe(Effect.scoped),
  )
})

describe("an ACP permission request sent after Stop", () => {
  it.live("is refused, even with full access", () =>
    Effect.gen(function* () {
      const { provider: make, received } = setup()
      const provider = yield* make
      const turn = yield* startTurn(provider, input({ prompt: "ask after cancel", accessMode: "full" }))
      yield* turn.until((event) => event.type === "text_delta")
      yield* provider.interrupt("t1")
      yield* Fiber.join(turn.fiber)
      const answers = received().flatMap(({ method, result }) => (method === undefined && result ? [result] : []))
      expect(answers).toStrictEqual([{ outcome: { outcome: "cancelled" } }])
    }),
  )
})

describe("an ACP agent that asks with forms", () => {
  const withForms = () => setup({}, undefined, undefined, true)

  const ask = (provider: Provider) =>
    Effect.gen(function* () {
      const turn = yield* startTurn(provider, input({ prompt: "form" }))
      const asked = yield* turn.until((event) => event.type === "question_requested")
      if (asked.type !== "question_requested") throw new Error("no question")
      return { turn, request: asked.request }
    })

  it.live("answers inside the running turn and records the answer on the tool call", () =>
    Effect.gen(function* () {
      const { provider: make, received } = withForms()
      const provider = yield* make
      const { turn, request } = yield* ask(provider)
      yield* provider.respondQuestion(request.id, { q1: ["Red"] })
      yield* Fiber.join(turn.fiber)
      expect(received().find(({ method }) => method === "initialize")?.params?.["clientCapabilities"]).toMatchObject({
        elicitation: { form: {} },
      })
      expect(received().filter(({ method }) => method === "session/prompt")).toHaveLength(1)
      expect(turn.events).toContainEqual({
        type: "tool_call_finished",
        callId: "call_ask",
        output: "Which colour?\nRed",
        isError: false,
      })
      expect(JSON.parse(textOf(turn.events))).toStrictEqual({ action: "accept", content: { q1: "1" } })
      expect(turn.events.at(-1)?.type).toBe("turn_completed")
    }),
  )

  it.live("resolves the open question when the turn is stopped", () =>
    Effect.gen(function* () {
      const provider = yield* withForms().provider
      const { turn } = yield* ask(provider)
      yield* provider.interrupt("t1")
      yield* Fiber.join(turn.fiber)
      expect(types(turn.events)).toContain("question_resolved")
    }),
  )

  it.live("refuses a form it cannot show instead of leaving the agent waiting", () =>
    Effect.gen(function* () {
      const provider = yield* withForms().provider
      const events = yield* runToEnd(provider, input({ prompt: "unreadable form" }))
      expect(types(events)).not.toContain("question_requested")
      expect(JSON.parse(textOf(events))).toMatchObject({ code: -32601 })
    }),
  )
})

describe("an ACP agent with its own dialect", () => {
  const onGrok = (env: Record<string, string> = {}) =>
    setup({ FAKE_ACP_DIALECT: "grok", ...env }, undefined, grokDialect)

  const approval = (event: AgentEvent) => event.type === "approval_requested"

  const approvalIn = (event: AgentEvent) => {
    if (event.type !== "approval_requested") throw new Error("not an approval")
    return event.request
  }

  const permissionAnswers = (received: () => Array<Logged>) =>
    received().flatMap(({ method, result }) => (method === undefined && result !== undefined ? [result] : []))

  it.live("blocks on the agent's question and reports the tokens it counted", () =>
    Effect.gen(function* () {
      const provider = yield* onGrok().provider
      const turn = yield* startTurn(provider, input({ prompt: "question", model: "fake/other" }))
      const asked = yield* turn.until((event) => event.type === "question_requested")
      if (asked.type !== "question_requested") throw new Error("no question")
      yield* provider.respondQuestion(asked.request.id, { "Which colour?": ["Red"] })
      yield* Fiber.join(turn.fiber)
      expect(JSON.parse(textOf(turn.events))).toMatchObject({
        outcome: "accepted",
        answers: { "Which colour?": ["Red"] },
      })
      expect(types(turn.events)).toContain("question_resolved")
      expect(turn.events.at(-1)).toStrictEqual({
        type: "turn_completed",
        usage: { inputTokens: 9000, outputTokens: 70, context: { usedTokens: 4200, maxTokens: 256000 } },
      })
    }),
  )

  it.live("cancels a question a sub-agent's session asks, instead of leaving it waiting", () =>
    Effect.gen(function* () {
      const provider = yield* onGrok().provider
      const events = yield* runToEnd(provider, input({ prompt: "child question" }))
      expect(textOf(events)).toBe('{"outcome":"cancelled"}')
    }),
  )

  it.live("shows a plan for approval and sends the note back with a denial", () =>
    Effect.gen(function* () {
      const provider = yield* onGrok().provider
      const turn = yield* startTurn(provider, input({ prompt: "plan" }))
      const { id, detail } = approvalIn(yield* turn.until(approval))
      expect(detail).toBe("Add a README")
      expect(yield* provider.respondApproval(id, "deny", "Shorter")).toBe(true)
      yield* Fiber.join(turn.fiber)
      expect(JSON.parse(textOf(turn.events))).toStrictEqual({ outcome: "request_changes", feedback: "Shorter" })
    }),
  )

  it.live("tells the agent why a command was denied", () =>
    Effect.gen(function* () {
      const { provider: make, received } = onGrok()
      const provider = yield* make
      const turn = yield* startTurn(provider, input({ prompt: "ask to run" }))
      const { id } = approvalIn(yield* turn.until(approval))
      expect(yield* provider.respondApproval(id, "deny", "Keep the build")).toBe(true)
      yield* Fiber.join(turn.fiber)
      expect(permissionAnswers(received)).toStrictEqual([
        {
          outcome: { outcome: "selected", optionId: "reject" },
          _meta: { followup_message: "The user denied this tool call and said: Keep the build" },
        },
      ])
    }),
  )

  it.live("remembers a command allowed for the session in the next turn, without the agent's lasting option", () =>
    Effect.gen(function* () {
      const { provider: make, received } = onGrok()
      const provider = yield* make
      const turn = yield* startTurn(provider, input({ prompt: "ask to run" }))
      const { id, sessionScope } = approvalIn(yield* turn.until(approval))
      expect(sessionScope).toStrictEqual({ tool: "Bash", kind: "command", value: "rm -rf build" })
      yield* provider.respondApproval(id, "allow_for_session")
      yield* Fiber.join(turn.fiber)

      const next = yield* runToEnd(provider, input({ prompt: "ask to run", resumeSessionId: "ses_1" }))
      expect(types(next)).not.toContain("approval_requested")
      const once = { outcome: { outcome: "selected", optionId: "once" } }
      expect(permissionAnswers(received)).toStrictEqual([once, once])

      const fresh = yield* startTurn(provider, input({ prompt: "ask to run" }))
      const { id: freshId } = approvalIn(yield* fresh.until(approval))
      yield* provider.respondApproval(freshId, "deny")
      yield* Fiber.join(fresh.fiber)
    }),
  )

  it.live("grants nothing for the session when another answer came first", () =>
    Effect.gen(function* () {
      const provider = yield* onGrok().provider
      const turn = yield* startTurn(provider, input({ prompt: "ask to run" }))
      const { id } = approvalIn(yield* turn.until(approval))
      yield* Effect.all([provider.respondApproval(id, "deny"), provider.respondApproval(id, "allow_for_session")])
      yield* Fiber.join(turn.fiber)

      const next = yield* startTurn(provider, input({ prompt: "ask to run", resumeSessionId: "ses_1" }))
      const { id: nextId } = approvalIn(yield* next.until(approval))
      yield* provider.respondApproval(nextId, "deny")
      yield* Fiber.join(next.fiber)
    }),
  )

  it.live("asks again for the next script, even after an allow for session", () =>
    Effect.gen(function* () {
      const { provider: make, received } = onGrok()
      const provider = yield* make
      const script = input({ prompt: "ask to script" })
      const turn = yield* startTurn(provider, script)
      const { id, allowForSession, sessionScope } = approvalIn(yield* turn.until(approval))
      expect({ allowForSession, sessionScope }).toStrictEqual({ allowForSession: false, sessionScope: undefined })
      yield* provider.respondApproval(id, "allow_for_session")
      yield* Fiber.join(turn.fiber)
      expect(permissionAnswers(received)).toStrictEqual([{ outcome: { outcome: "selected", optionId: "once" } }])

      const next = yield* startTurn(provider, { ...script, resumeSessionId: "ses_1" })
      const { id: nextId } = approvalIn(yield* next.until(approval))
      yield* provider.respondApproval(nextId, "allow")
      yield* Fiber.join(next.fiber)
    }),
  )

  it.live("resolves an open question when the turn is stopped", () =>
    Effect.gen(function* () {
      const provider = yield* onGrok().provider
      const turn = yield* startTurn(provider, input({ prompt: "question" }))
      yield* turn.until((event) => event.type === "question_requested")
      yield* provider.interrupt("t1")
      yield* Fiber.join(turn.fiber)
      expect(types(turn.events)).toContain("question_resolved")
    }),
  )

  it.live("puts a model back on its own default effort when the thread names none", () =>
    Effect.gen(function* () {
      const { provider: make, received } = onGrok()
      const provider = yield* make
      yield* runToEnd(provider, input({ model: "fake/other" }))
      const efforts = received().filter(
        ({ method, params }) => method === "session/set_config_option" && params?.["configId"] === "effort",
      )
      expect(efforts.map(({ params }) => params?.["value"])).toStrictEqual(["high"])
      const models = yield* provider.listModels
      expect(models.find(({ id }) => id === "fake/other")?.defaultEffort).toBe("high")
    }),
  )

  it.live("signs in with an API key only when the agent offers no saved login", () =>
    Effect.gen(function* () {
      const inherited = process.env["XAI_API_KEY"]
      process.env["XAI_API_KEY"] = "xai-test"
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (inherited === undefined) delete process.env["XAI_API_KEY"]
          else process.env["XAI_API_KEY"] = inherited
        }),
      )
      const { provider: make, received } = onGrok()
      yield* runToEnd(yield* make, input())
      const signIn = received().find(({ method }) => method === "authenticate")
      expect(signIn?.params).toStrictEqual({ methodId: "xai.api_key" })
      expect(grokDialect.authMethod(["cached_token", "grok.com"])).toBeNull()
    }),
  )
})

describe("AntigravityProvider", () => {
  const onAntigravity = Effect.gen(function* () {
    const binary = join(mkdtempSync(join(tmpdir(), "kk-fake-agy-")), "agy")
    writeFileSync(binary, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}"\n`, { mode: 0o755 })
    const binaries = { configured: Effect.succeed({ antigravity: binary }), simulated: new Set<never>() }
    const context = yield* Layer.build(AntigravityProvider.layer).pipe(Effect.provideService(AgentBinaries, binaries))
    const provider = Context.get(context, AntigravityProvider)
    return {
      ...provider,
      runTurn: (turn: RunTurnInput) => provider.runTurn(turn).pipe(Stream.provideService(AgentBinaries, binaries)),
    }
  })

  const approvalIn = (event: AgentEvent) => {
    if (event.type !== "approval_requested") throw new Error("not an approval")
    return event.request
  }

  it.live("shows the image HinaCode returned for a screenshot call", () =>
    Effect.gen(function* () {
      const provider = yield* onAntigravity
      const turn = yield* startTurn(provider, input({ prompt: "take a screenshot" }))
      const { id } = approvalIn(yield* turn.until((event) => event.type === "approval_requested"))
      const conversation = "ses_1"
      keepResultImages(
        {
          "antigravity.google/artifacts_dir": `/home/dev/brain/${conversation}`,
          "antigravity.google/conversation_id": conversation,
          progressToken: "client:7",
        },
        { tool: "vm_screenshot", input: {} },
        [{ type: "image", data: Buffer.from("screen"), mimeType: "image/png" }],
      )
      yield* provider.respondApproval(id, "allow")
      yield* Fiber.join(turn.fiber)
      expect(turn.events).toContainEqual({
        type: "tool_call_started",
        callId: "call_mcp",
        name: "mcp__hinacode__vm_screenshot",
        input: {},
      })
      expect(turn.events).toContainEqual({
        type: "tool_call_finished",
        callId: "call_mcp",
        output: [{ type: "image", data: Buffer.from("screen").toString("base64"), mimeType: "image/png" }],
        isError: false,
      })
    }),
  )

  it.live("asks for every HinaCode tool in auto mode, and never remembers an answer", () =>
    Effect.gen(function* () {
      const provider = yield* onAntigravity
      let resumeSessionId: string | null = null
      for (const [tool, remembers] of [
        ["vm_exec", undefined],
        ["vm_exec", undefined],
        ["run_script", false],
      ] as const) {
        const turn = yield* startTurn(
          provider,
          input({ prompt: `ask to call ${tool}`, accessMode: "auto", resumeSessionId }),
        )
        const request = approvalIn(yield* turn.until((event) => event.type === "approval_requested"))
        expect(request).toMatchObject({ kind: "tool", input: { command: "ls" } })
        expect(request.allowForSession).toBe(remembers)
        expect(request.sessionScope).toBeUndefined()
        yield* provider.respondApproval(request.id, "allow_for_session")
        yield* Fiber.join(turn.fiber)
        resumeSessionId = "ses_1"
      }
    }),
  )
})

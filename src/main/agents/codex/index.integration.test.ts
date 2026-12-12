import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  watch,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeEach, describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Option, PubSub, Queue, Stream } from "effect"
import { TestClock } from "effect/testing"
import type { AccountHome, AgentEvent, RunTurnInput } from "../../../shared/agent.ts"
import { AGENT_INSTRUCTIONS, instructionsUpdate } from "../instructions.ts"
import type { BackgroundTasksChange } from "../provider.ts"
import { CodexProvider, TerminalPollInterval } from "./index.ts"
import fruitShop from "./fixtures/fruit-shop-thread.json" with { type: "json" }

const bin = mkdtempSync(join(tmpdir(), "kk-fake-codex-"))
writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec node ${join(import.meta.dirname, "fakeAppServer.mjs")} "$@"\n`)
chmodSync(join(bin, "codex"), 0o755)
process.env.PATH = `${bin}:${process.env.PATH}`
delete process.env.CODEX_HOME

type Control = {
  accountResponse?: unknown
  rateLimitsResponse?: unknown
  stall?: Array<string>
  release?: boolean
  holdTurn?: boolean
  question?: Array<import("./protocol.ts").ToolRequestUserInputQuestion>
  postedQuestions?: Array<import("./protocol.ts").AsyncUserInputQuestion>
  cancelQuestion?: boolean
  mcpToolApproval?: boolean
  accountFromHome?: boolean
  unauthorized?: boolean
  subagent?: boolean
  subagentPending?: boolean
  finishSubagent?: boolean
  subagentEndsWithTurn?: boolean
  plan?: boolean
  compaction?: boolean
  backgroundTerminal?: boolean
  sessions?: { list: unknown; read: unknown; turnPages: ReadonlyArray<unknown> }
  skills?: import("./protocol.ts").SkillsListResponse["data"]
  skillsFail?: boolean
  crashOn?: string
  crashMidTurn?: boolean
  noise?: boolean
}
type Received = {
  method?: string
  params?: {
    turnId?: string
    input?: Array<import("./protocol.ts").UserInput>
    config?: {
      model_auto_compact_token_limit?: number
      shell_environment_policy?: unknown
      default_permissions?: string
    }
    approvalPolicy?: unknown
    sandbox?: unknown
    sandboxPolicy?: unknown
  }
  id?: number
  result?: import("./protocol.ts").ToolRequestUserInputResponse
}

let logPath = ""
let controlPath = ""

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "kk-fake-codex-run-"))
  logPath = join(dir, "log.jsonl")
  controlPath = join(dir, "control.json")
  writeFileSync(logPath, "")
  setControl({})
  process.env.FAKE_CODEX_LOG = logPath
  process.env.FAKE_CODEX_CONTROL = controlPath
})

const setControl = (control: Control) => writeFileSync(controlPath, JSON.stringify(control))

const received = (): Array<Received> =>
  readFileSync(logPath, "utf8")
    .split("\n")
    .slice(0, -1)
    .filter(Boolean)
    .map((line) => JSON.parse(line))

const waitFor = (predicate: () => boolean) =>
  Effect.callback<void>((resume) => {
    let done = false
    const check = () => {
      if (done || !predicate()) return
      done = true
      watcher.close()
      resume(Effect.void)
    }
    const watcher = watch(logPath, check)
    check()
    return Effect.sync(() => watcher.close())
  })

const sent = (method: string) => received().filter((message) => message.method === method)
const countOf = (method: string) => sent(method).length

const input = (threadId: string, home: AccountHome | null = null): RunTurnInput => ({
  threadId,
  prompt: "hello",
  attachments: [],
  cwd: tmpdir(),
  tmpDirectory: tmpdir(),
  model: "gpt-6-astra",
  effort: null,
  fastMode: false,
  autoCompactTokens: null,
  accessMode: "auto",
  unreadablePaths: ["/data/hinacode.sqlite*", "/data/scratch/other-thread/**"],
  environment: {},
  resumeSessionId: null,
  forkAt: null,
  home,
  mcpServer: { url: "http://127.0.0.1:1/mcp", headers: { authorization: "Bearer test" } },
  instructions: AGENT_INSTRUCTIONS,
})

const environment = (branch: string) => `<environment>\n  git branch: \`${branch}\`\n</environment>`

const startTurn = (threadId: string, home: AccountHome | null = null) =>
  Effect.gen(function* () {
    const provider = yield* CodexProvider
    const events: Array<AgentEvent> = []
    const arrived = yield* PubSub.unbounded<AgentEvent>()
    const fiber = yield* provider.runTurn(input(threadId, home)).pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => events.push(event)).pipe(Effect.andThen(PubSub.publish(arrived, event))),
      ),
      Effect.forkChild,
    )
    return { fiber, events, arrived }
  })

type Turn = Effect.Success<ReturnType<typeof startTurn>>

const untilEvent = (turn: Turn, predicate: (event: AgentEvent) => boolean) =>
  Effect.gen(function* () {
    const updates = yield* PubSub.subscribe(turn.arrived)
    if (turn.events.some(predicate)) return
    while (!predicate(yield* PubSub.take(updates))) continue
  }).pipe(Effect.scoped)

const finishesSoon = <A, E>(fiber: Fiber.Fiber<A, E>) => Fiber.join(fiber)

const withProvider = <A, E>(effect: Effect.Effect<A, E, CodexProvider>) =>
  effect.pipe(Effect.provide(CodexProvider.layer))

const withFastTerminalPolls = <A, E>(effect: Effect.Effect<A, E, CodexProvider>) =>
  effect.pipe(Effect.provide(CodexProvider.layer), Effect.provideService(TerminalPollInterval, "10 millis"))

describe("Codex fork", () => {
  it.live("forks the thread through the given turn and offers each completed turn as a fork point", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({})
        const events = yield* provider
          .runTurn({ ...input("fork"), resumeSessionId: "codex-thread", forkAt: "turn-1" })
          .pipe(Stream.runCollect)
        const forked = received().find((message) => message.method === "thread/fork")
        expect(forked?.params).toMatchObject({ threadId: "codex-thread", lastTurnId: "turn-1" })
        expect(countOf("thread/resume")).toBe(0)
        expect(events.find((event) => event.type === "session_bound")).toStrictEqual({
          type: "session_bound",
          providerSessionId: "codex-fork",
        })
        const completed = events.find((event) => event.type === "turn_completed")
        expect(completed?.type === "turn_completed" && completed.forkPoint?.sessionId).toBe("codex-fork")
      }),
    ),
  )
})

describe("Codex temp directory", () => {
  it.live("points the commands Codex runs for a thread at that thread's tmp folder", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({})
        yield* provider.runTurn({ ...input("tmp"), tmpDirectory: "/tmp/hc-tmp" }).pipe(Stream.runCollect)
        const started = received().find((message) => message.method === "thread/start")
        expect(started?.params?.config?.shell_environment_policy).toStrictEqual({
          set: { TMPDIR: "/tmp/hc-tmp", TMP: "/tmp/hc-tmp", TEMP: "/tmp/hc-tmp" },
        })
      }),
    ),
  )
})

describe("Codex project environment variables", () => {
  it.live("sets the project's variables for the commands Codex runs, under its tmp folder", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        yield* provider
          .runTurn({
            ...input("variables"),
            tmpDirectory: "/tmp/hc-tmp",
            environment: { API_TOKEN: "tok_123", TMP: "/x" },
          })
          .pipe(Stream.runCollect)
        const started = received().find((message) => message.method === "thread/start")
        expect(started?.params?.config?.shell_environment_policy).toStrictEqual({
          set: { API_TOKEN: "tok_123", TMPDIR: "/tmp/hc-tmp", TMP: "/tmp/hc-tmp", TEMP: "/tmp/hc-tmp" },
        })
      }),
    ),
  )

  it.live("unloads a loaded thread before resuming it with changed variables", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({})
        const turn = (variables: Readonly<Record<string, string>>) =>
          provider
            .runTurn({ ...input("variables-change"), resumeSessionId: "codex-thread", environment: variables })
            .pipe(Stream.runDrain)
        yield* turn({ API_TOKEN: "tok_old" })
        yield* turn({ API_TOKEN: "tok_old" })
        yield* turn({ API_TOKEN: "tok_new" })
        yield* turn({})
        const methods = received()
          .map((message) => message.method)
          .filter((method) => method === "thread/unsubscribe" || method === "thread/resume")
        expect(methods).toStrictEqual([
          "thread/resume",
          "thread/resume",
          "thread/unsubscribe",
          "thread/resume",
          "thread/unsubscribe",
          "thread/resume",
        ])
      }),
    ),
  )
})

describe("Codex auto-compact", () => {
  it.live("passes the threshold to Codex and shows the compaction it runs", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ compaction: true })
        const events = yield* provider
          .runTurn({ ...input("auto-compact"), autoCompactTokens: 200_000 })
          .pipe(Stream.runCollect)
        const started = received().find((message) => message.method === "thread/start")
        expect(started?.params?.config?.model_auto_compact_token_limit).toBe(200_000)
        expect(events.filter((event) => event.type === "compaction_updated")).toStrictEqual([
          { type: "compaction_updated", compaction: { status: "running" } },
          {
            type: "compaction_updated",
            compaction: { status: "done", trigger: "auto", preTokens: null, postTokens: null },
          },
        ])
      }),
    ),
  )

  it.live("unloads a loaded thread before resuming it with a new threshold", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({})
        const turn = (autoCompactTokens: number | null) =>
          provider
            .runTurn({ ...input("threshold-change"), resumeSessionId: "codex-thread", autoCompactTokens })
            .pipe(Stream.runDrain)
        yield* turn(500_000)
        yield* turn(500_000)
        expect(countOf("thread/unsubscribe")).toBe(0)
        yield* turn(200_000)
        yield* turn(null)
        const methods = received()
          .map((message) => message.method)
          .filter((method) => method === "thread/unsubscribe" || method === "thread/resume")
        expect(methods).toStrictEqual([
          "thread/resume",
          "thread/resume",
          "thread/unsubscribe",
          "thread/resume",
          "thread/unsubscribe",
          "thread/resume",
        ])
      }),
    ),
  )

  it.live("unloads a loaded thread that leaves full access, so the permission profile applies", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({})
        const turn = (accessMode: "full" | "auto") =>
          provider
            .runTurn({ ...input("access-change"), resumeSessionId: "codex-thread", accessMode })
            .pipe(Stream.runDrain)
        yield* turn("full")
        yield* turn("auto")
        yield* turn("auto")
        const methods = received()
          .map((message) => message.method)
          .filter((method) => method === "thread/unsubscribe" || method === "thread/resume")
        expect(methods).toStrictEqual(["thread/resume", "thread/unsubscribe", "thread/resume", "thread/resume"])
        expect(sent("thread/resume").at(-1)?.params?.config?.default_permissions).toBe("hinacode")
      }),
    ),
  )

  it.live("tells a loaded thread about changed instructions with a developer message", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({})
        const turn = (instructions: string) =>
          provider
            .runTurn({ ...input("instructions-change"), resumeSessionId: "codex-thread", instructions })
            .pipe(Stream.runDrain)
        yield* turn(environment("main"))
        yield* turn(environment("main"))
        expect(countOf("thread/inject_items")).toBe(0)

        yield* turn(environment("fix/restart"))
        yield* turn(environment("fix/restart"))
        expect(sent("thread/inject_items").map((message) => message.params)).toStrictEqual([
          {
            threadId: "codex-thread",
            items: [
              {
                type: "message",
                role: "developer",
                content: [
                  { type: "input_text", text: instructionsUpdate(environment("main"), environment("fix/restart")) },
                ],
              },
            ],
          },
        ])
        expect(countOf("thread/unsubscribe")).toBe(0)
      }),
    ),
  )

  it.live("compacts the thread when the prompt is /compact", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({})
        const commands = yield* provider.listCommands({ threadId: "manual-compact", cwd: tmpdir(), home: null })
        expect(commands.map((command) => command.trigger + command.name)).toContain("/compact")

        const events = yield* provider
          .runTurn({ ...input("manual-compact"), prompt: "/compact" })
          .pipe(Stream.runCollect)
        expect(countOf("turn/start")).toBe(0)
        expect(countOf("thread/compact/start")).toBe(1)
        expect(events.filter((event) => event.type === "compaction_updated")).toStrictEqual([
          { type: "compaction_updated", compaction: { status: "running" } },
          {
            type: "compaction_updated",
            compaction: { status: "done", trigger: "manual", preTokens: null, postTokens: null },
          },
        ])
        expect(events.at(-1)?.type).toBe("turn_completed")
      }),
    ),
  )

  it.live("leaves Codex's own threshold alone by default", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({})
        yield* provider.runTurn(input("default-compact")).pipe(Stream.runDrain)
        const started = received().find((message) => message.method === "thread/start")
        expect(started?.params?.config).not.toHaveProperty("model_auto_compact_token_limit")
      }),
    ),
  )
})

describe("Codex sandbox", () => {
  it.live("starts a sandboxed thread on a permission profile that denies the unreadable paths", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        yield* provider.runTurn(input("sandboxed")).pipe(Stream.runDrain)
        const params = sent("thread/start")[0]?.params
        expect(params).not.toHaveProperty("sandbox")
        expect(params?.config).toMatchObject({
          default_permissions: "hinacode",
          permissions: {
            hinacode: {
              extends: ":workspace",
              network: { enabled: true },
              filesystem: { "/data/hinacode.sqlite*": "deny", "/data/scratch/other-thread/**": "deny" },
            },
          },
        })
      }),
    ),
  )
})

describe("Codex full access", () => {
  it.live("starts a full access thread and turn that never ask for approval", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        const events = yield* provider.runTurn({ ...input("full"), accessMode: "full" }).pipe(Stream.runCollect)
        expect(sent("thread/start")[0]?.params).toMatchObject({
          approvalPolicy: "never",
          sandbox: "danger-full-access",
        })
        expect(sent("turn/start")[0]?.params).toMatchObject({ approvalPolicy: "never" })
        expect(events.filter((event) => event.type === "approval_requested")).toStrictEqual([])
        expect(events.at(-1)?.type).toBe("turn_completed")
      }),
    ),
  )

  it.live("lifts the sandbox of a loaded thread switched from supervised to full", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        yield* provider.runTurn({ ...input("switch"), accessMode: "supervised" }).pipe(Stream.runDrain)
        yield* provider
          .runTurn({ ...input("switch"), accessMode: "full", resumeSessionId: "codex-thread" })
          .pipe(Stream.runDrain)
        expect(sent("turn/start").map((message) => message.params?.approvalPolicy)).toStrictEqual([
          "untrusted",
          "never",
        ])
        expect(countOf("thread/unsubscribe")).toBe(1)
        expect(sent("thread/resume").at(-1)?.params).toMatchObject({ sandbox: "danger-full-access" })
        expect(sent("turn/start").at(-1)?.params?.sandboxPolicy).toBeUndefined()
      }),
    ),
  )
})

describe("Codex attachments", () => {
  it.live("sends only image types Codex accepts as local images", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        const image = (name: string, mime: string) => ({
          id: name,
          name,
          path: `/attachments/${name}`,
          mime,
          kind: "image" as const,
          bytes: 100,
        })
        yield* provider
          .runTurn({
            ...input("attachments"),
            prompt: "",
            attachments: [image("shot.png", "image/png"), image("logo.svg", "image/svg+xml")],
          })
          .pipe(Stream.runDrain)
        const started = received().find((message) => message.method === "turn/start")
        expect(started?.params?.input).toStrictEqual([
          { type: "localImage", path: "/attachments/shot.png" },
          { type: "text", text: "Attached file: /attachments/logo.svg", text_elements: [] },
        ])
      }),
    ),
  )
})

describe("Codex skills", () => {
  it.live("runs a turn whose prompt has a dollar sign when the skills cannot be listed", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ skillsFail: true })
        const events = yield* provider
          .runTurn({ ...input("skills-fail"), prompt: "echo $HOME" })
          .pipe(Stream.runCollect)
        expect(countOf("skills/list")).toBe(1)
        expect(countOf("turn/start")).toBe(1)
        expect(events.at(-1)?.type).toBe("turn_completed")
      }),
    ),
  )
})

describe("Codex Stop during startup", () => {
  for (const phase of ["initialize", "thread/start", "turn/start"]) {
    it.live(`ends the run while ${phase} is pending and leaves the thread usable`, () =>
      withProvider(
        Effect.gen(function* () {
          const provider = yield* CodexProvider
          setControl({ stall: [phase] })
          const stopped = yield* startTurn("thread-a")
          yield* waitFor(() => countOf(phase) === 1)

          yield* provider.interrupt("thread-a")
          yield* finishesSoon(stopped.fiber)
          expect(stopped.events.at(-1)).toStrictEqual({ type: "turn_failed", message: "Turn interrupted" })

          setControl({})
          const next = yield* startTurn("thread-a")
          yield* finishesSoon(next.fiber)
          expect(next.events.at(-1)?.type).toBe("turn_completed")
        }),
      ),
    )
  }

  it.live("interrupts a turn whose turn/start reply arrives after Stop", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ stall: ["turn/start"], holdTurn: true })
        const stopped = yield* startTurn("thread-a")
        yield* waitFor(() => countOf("turn/start") === 1)
        yield* provider.interrupt("thread-a")
        yield* finishesSoon(stopped.fiber)

        setControl({ stall: ["turn/start"], holdTurn: true, release: true })
        yield* waitFor(() =>
          received().some((message) => message.method === "turn/interrupt" && message.params?.turnId === "turn-1"),
        )
      }),
    ),
  )

  it.effect("fails with an actionable error when initialize never answers", () =>
    withProvider(
      Effect.gen(function* () {
        setControl({ stall: ["initialize"] })
        const { fiber, events } = yield* startTurn("thread-a")
        yield* waitFor(() => countOf("initialize") === 1)
        yield* TestClock.adjust("5 minutes")
        const error = yield* finishesSoon(fiber).pipe(Effect.flip)
        expect(error.message).toMatch(/initialize.*did not respond/)
        expect(events.length).toBe(0)
      }),
    ),
  )
})

describe("Codex steer while the turn starts", () => {
  it.live("declines a steer until turn/start answers, then opens the turn and takes the next one", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        const opened = yield* Deferred.make<void>()
        setControl({ stall: ["turn/start"], holdTurn: true })
        const fiber = yield* provider
          .runTurn({ ...input("thread-a"), onOpen: Deferred.succeed(opened, undefined) })
          .pipe(Stream.runDrain, Effect.forkChild)
        yield* waitFor(() => countOf("turn/start") === 1)

        expect(yield* provider.steer!("thread-a", "too early", [], "now")).toBe(false)
        expect(yield* Deferred.isDone(opened)).toBe(false)

        setControl({ stall: ["turn/start"], holdTurn: true, release: true })
        yield* Deferred.await(opened)
        expect(yield* provider.steer!("thread-a", "in time", [], "now")).toBe(true)
        expect(sent("turn/steer").map((message) => message.params?.input)).toStrictEqual([
          [{ type: "text", text: "in time", text_elements: [] }],
        ])

        yield* provider.interrupt("thread-a")
        yield* Fiber.join(fiber)
      }),
    ),
  )
})

describe("Codex Stop on a running turn", () => {
  it.live("sends turn/interrupt and leaves other threads running", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ holdTurn: true })
        const running = yield* startTurn("thread-b")
        yield* untilEvent(running, (event) => event.type === "text_delta")

        setControl({ holdTurn: true, stall: ["thread/start"] })
        const stopped = yield* startTurn("thread-a")
        yield* waitFor(() => countOf("thread/start") === 2)
        yield* provider.interrupt("thread-a")
        yield* finishesSoon(stopped.fiber)
        expect(running.fiber.pollUnsafe()).toBe(undefined)

        yield* provider.interrupt("thread-b")
        yield* finishesSoon(running.fiber)
        expect(countOf("turn/interrupt")).toBe(1)
        expect(running.events.at(-1)).toStrictEqual({ type: "turn_failed", message: "Turn interrupted" })
      }),
    ),
  )
})

describe("Codex app-server failures", () => {
  it.live("fails a turn whose app-server crashes, with its last words, and starts a new one for the next turn", () =>
    withProvider(
      Effect.gen(function* () {
        setControl({ crashMidTurn: true })
        const crashed = yield* startTurn("thread-a")
        const error = yield* finishesSoon(crashed.fiber).pipe(Effect.flip)
        expect(error.message).toMatch(/exited \(code 101/)
        expect(error.message).toContain("panicked")

        setControl({})
        const next = yield* startTurn("thread-a")
        yield* finishesSoon(next.fiber)
        expect(next.events.at(-1)?.type).toBe("turn_completed")
        expect(countOf("initialize")).toBe(2)
      }),
    ),
  )

  it.live("says why the app-server would not start and how to see it", () =>
    withProvider(
      Effect.gen(function* () {
        setControl({ crashOn: "initialize" })
        const { fiber, events } = yield* startTurn("thread-a")
        const error = yield* finishesSoon(fiber).pipe(Effect.flip)
        expect(error.message).toMatch(/exited \(code 1/)
        expect(error.message).toContain("panicked")
        expect(error.message).toMatch(/Run `.*codex app-server` in a terminal/)
        expect(events).toStrictEqual([])
      }),
    ),
  )

  it.live("skips lines on stdout that are not JSON-RPC messages", () =>
    withProvider(
      Effect.gen(function* () {
        setControl({ noise: true })
        const turn = yield* startTurn("thread-a")
        yield* finishesSoon(turn.fiber)
        expect(turn.events.at(-1)?.type).toBe("turn_completed")
      }),
    ),
  )

  it.live("fails the turn without starting an app-server when the account's CLI is missing", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        const missing: AccountHome = { dir: mkdtempSync(join(tmpdir(), "kk-codex-home-")), binary: "/nowhere/codex" }
        const error = yield* provider.runTurn(input("thread-a", missing)).pipe(Stream.runCollect, Effect.flip)
        expect(error).toMatchObject({ _tag: "AgentError", provider: "codex" })
        expect(countOf("initialize")).toBe(0)
      }),
    ),
  )
})

describe("Codex token usage", () => {
  it.live("sums the turn's requests and reports the last one against the context window", () =>
    withProvider(
      Effect.gen(function* () {
        const turn = yield* startTurn("thread-a")
        yield* finishesSoon(turn.fiber)
        expect(turn.events.at(-1)).toStrictEqual({
          type: "turn_completed",
          usage: { inputTokens: 3200, outputTokens: 80, context: { usedTokens: 2230, maxTokens: 258400 } },
          forkPoint: { sessionId: "codex-thread", checkpoint: "turn-1" },
        })
      }),
    ),
  )
})

describe("Codex sign-in", () => {
  it.live("tells the developer which command signs the account back in", () =>
    withProvider(
      Effect.gen(function* () {
        setControl({ unauthorized: true })
        const turn = yield* startTurn("thread-a", { dir: "/tmp/codex work", binary: "codex" })
        yield* finishesSoon(turn.fiber)
        expect(turn.events.at(-1)).toStrictEqual({
          type: "turn_failed",
          message: "Your access token could not be refreshed",
          signedOut: true,
          loginCommand: "CODEX_HOME='/tmp/codex work' codex login",
        })
      }),
    ),
  )
})

describe("Codex plan", () => {
  it.live("stores a plan update as an update_plan tool call", () =>
    withProvider(
      Effect.gen(function* () {
        setControl({ plan: true })
        const turn = yield* startTurn("plan-thread")
        yield* finishesSoon(turn.fiber)
        expect(turn.events.filter((event) => event.type.startsWith("tool_call"))).toStrictEqual([
          {
            type: "tool_call_started",
            callId: "plan-turn-1-1",
            name: "update_plan",
            input: {
              explanation: "Two steps",
              plan: [
                { step: "Read the code", status: "completed" },
                { step: "Write the fix", status: "inProgress" },
              ],
            },
          },
          { type: "tool_call_finished", callId: "plan-turn-1-1", output: "Plan updated", isError: false },
        ])
      }),
    ),
  )
})

describe("Codex sub-agents", () => {
  it.live("stops a sub-agent before its first item starts", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ subagent: true, subagentPending: true, holdTurn: true })
        const turn = yield* startTurn("subagent-thread")
        yield* untilEvent(turn, (event) => event.type === "text_delta")

        yield* (provider.stopSubagent ?? (() => Effect.die("stopSubagent is missing")))(
          "subagent-thread",
          "codex-child-thread",
        )
        expect(received().filter((message) => message.method === "turn/interrupt")).toMatchObject([
          { params: { threadId: "codex-child-thread", turnId: "child-turn" } },
        ])

        yield* provider.interrupt("subagent-thread")
        yield* finishesSoon(turn.fiber)
      }),
    ),
  )

  it.live("reports a sub-agent that finishes after its parent turn ends", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        const changes = provider.subagentChanges ?? Stream.die("subagentChanges is missing")
        setControl({ subagent: true })
        const turn = yield* startTurn("subagent-thread")
        yield* finishesSoon(turn.fiber)
        const finished = yield* changes.pipe(
          Stream.filter(({ subagent }) => subagent.status !== "running"),
          Stream.runHead,
          Effect.forkChild,
        )

        setControl({ subagent: true, finishSubagent: true })

        expect(yield* Fiber.join(finished)).toMatchObject(
          Option.some({
            threadId: "subagent-thread",
            subagent: { id: "codex-child-thread", status: "completed", summary: "218 lines" },
          }),
        )
      }),
    ),
  )

  it.live("reports a sub-agent whose turn ends in the same breath as its parent's", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        const changes = provider.subagentChanges ?? Stream.die("subagentChanges is missing")
        const finished = yield* changes.pipe(
          Stream.filter(({ subagent }) => subagent.status !== "running"),
          Stream.runHead,
          Effect.forkChild,
        )
        setControl({ subagent: true, subagentEndsWithTurn: true })
        const turn = yield* startTurn("subagent-thread")
        yield* finishesSoon(turn.fiber)

        expect(yield* Fiber.join(finished)).toMatchObject(
          Option.some({
            threadId: "subagent-thread",
            subagent: { id: "codex-child-thread", status: "completed", summary: "218 lines" },
          }),
        )
      }),
    ),
  )

  it.live("stops a sub-agent that outlives its parent turn", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        const changes = provider.subagentChanges ?? Stream.die("subagentChanges is missing")
        setControl({ subagent: true })
        const turn = yield* startTurn("subagent-thread")
        yield* finishesSoon(turn.fiber)
        const stopped = yield* changes.pipe(Stream.runHead, Effect.forkChild)

        yield* (provider.stopSubagent ?? (() => Effect.die("stopSubagent is missing")))(
          "subagent-thread",
          "codex-child-thread",
        )

        expect(received().filter((message) => message.method === "turn/interrupt")).toMatchObject([
          { params: { threadId: "codex-child-thread", turnId: "child-turn" } },
        ])
        expect(yield* Fiber.join(stopped)).toMatchObject(
          Option.some({ subagent: { id: "codex-child-thread", status: "stopped" } }),
        )
      }),
    ),
  )

  it.live("puts the sub-agent's tool calls in the transcript tagged with its thread id", () =>
    withProvider(
      Effect.gen(function* () {
        setControl({ subagent: true })
        const turn = yield* startTurn("subagent-thread")
        yield* finishesSoon(turn.fiber)
        const subagent = turn.events.find((event) => event.type === "subagent_updated")
        expect(subagent).toMatchObject({ subagent: { id: "codex-child-thread", callId: "codex-child-thread" } })
        expect(turn.events.filter((event) => event.type.startsWith("tool_call"))).toStrictEqual([
          {
            type: "tool_call_started",
            callId: "child-exec",
            name: "Bash",
            input: expect.objectContaining({ command: "wc -l" }),
            parentCallId: "codex-child-thread",
          },
          { type: "tool_call_finished", callId: "child-exec", output: "218\n", isError: false },
        ])
      }),
    ),
  )

  it.live("marks a sub-agent completed when its turn ends during the parent turn", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ subagent: true, holdTurn: true })
        const turn = yield* startTurn("subagent-thread")
        yield* untilEvent(turn, (event) => event.type === "tool_call_finished")

        setControl({ subagent: true, holdTurn: true, finishSubagent: true })
        yield* untilEvent(turn, (event) => event.type === "subagent_updated" && event.subagent.summary === "218 lines")
        yield* provider.interrupt("subagent-thread")
        yield* finishesSoon(turn.fiber)

        const statuses = turn.events.flatMap((event) =>
          event.type === "subagent_updated" ? [event.subagent.status] : [],
        )
        expect(statuses.at(-1)).toBe("completed")
      }),
    ),
  )

  it.live("stops one sub-agent by interrupting its own turn, and keeps the parent's", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ subagent: true, holdTurn: true })
        const turn = yield* startTurn("subagent-thread")
        yield* untilEvent(turn, (event) => event.type === "tool_call_finished")

        yield* (provider.stopSubagent ?? (() => Effect.die("stopSubagent is missing")))(
          "subagent-thread",
          "codex-child-thread",
        )
        const interrupts = received().flatMap((message) =>
          message.method === "turn/interrupt" ? [message.params] : [],
        )
        expect(interrupts).toStrictEqual([{ threadId: "codex-child-thread", turnId: "child-turn" }])
        expect(turn.fiber.pollUnsafe()).toBe(undefined)

        yield* provider.interrupt("subagent-thread")
        yield* finishesSoon(turn.fiber)
      }),
    ),
  )
})

const question = {
  id: "color",
  header: "Color",
  question: "Which color?",
  isOther: true,
  isSecret: false,
  options: [{ label: "blue", description: "Cool" }],
} satisfies import("./protocol.ts").ToolRequestUserInputQuestion

const pendingQuestion = (turn: Turn) => {
  const requested = turn.events.find((event) => event.type === "question_requested")
  if (requested?.type !== "question_requested") throw new Error("No pending question")
  return requested.request
}

describe("Codex background terminals", () => {
  it.live("lists a command left running after the turn, stops it, and empties the set", () =>
    withFastTerminalPolls(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        const backgroundTasks = provider.backgroundTasks ?? (yield* Effect.die("backgroundTasks is missing"))
        const changes = yield* Queue.unbounded<BackgroundTasksChange>()
        yield* backgroundTasks.changes.pipe(
          Stream.runForEach((change) => Queue.offer(changes, change)),
          Effect.forkChild,
        )
        setControl({ backgroundTerminal: true })
        const turn = yield* startTurn("terminal-thread")
        yield* finishesSoon(turn.fiber)
        expect(turn.events).toContainEqual({
          type: "tool_call_finished",
          callId: "dev-server",
          output: "Running in the background",
          isError: false,
        })

        expect(yield* Queue.take(changes)).toMatchObject({
          threadId: "terminal-thread",
          tasks: [{ id: "1001", kind: "shell", label: "pnpm dev", startedAt: expect.any(String) }],
        })

        yield* backgroundTasks.stop("terminal-thread", "1001")
        expect(received().filter((message) => message.method === "thread/backgroundTerminals/terminate")).toMatchObject(
          [{ params: { threadId: "codex-thread", processId: "1001" } }],
        )
        expect(yield* Queue.take(changes)).toStrictEqual({ threadId: "terminal-thread", tasks: [] })
      }),
    ),
  )
})

describe("Codex closed sessions", () => {
  it.live("terminates the background terminals of a session the thread leaves, and empties the set", () =>
    withFastTerminalPolls(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        const backgroundTasks = provider.backgroundTasks ?? (yield* Effect.die("backgroundTasks is missing"))
        const changes = yield* Queue.unbounded<BackgroundTasksChange>()
        yield* backgroundTasks.changes.pipe(
          Stream.runForEach((change) => Queue.offer(changes, change)),
          Effect.forkChild,
        )
        setControl({ backgroundTerminal: true })
        const turn = yield* startTurn("leaving-thread")
        yield* finishesSoon(turn.fiber)
        expect(yield* Queue.take(changes)).toMatchObject({ threadId: "leaving-thread", tasks: [{ id: "1001" }] })

        yield* (provider.closeSession ?? (() => Effect.die("closeSession is missing")))("leaving-thread", null)
        expect(received().filter((message) => message.method === "thread/backgroundTerminals/terminate")).toMatchObject(
          [{ params: { threadId: "codex-thread", processId: "1001" } }],
        )
        expect(yield* Queue.take(changes)).toStrictEqual({ threadId: "leaving-thread", tasks: [] })
        yield* backgroundTasks.stop("leaving-thread", "1001")
        expect(received().filter((message) => message.method === "thread/backgroundTerminals/terminate")).toHaveLength(
          1,
        )
      }),
    ),
  )
})

describe("Codex closed idle sessions", () => {
  it.live("unloads an idle session from the app-server once, even with no background work", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        const closeSession = provider.closeSession ?? (yield* Effect.die("closeSession is missing"))
        const turn = yield* startTurn("idle-thread")
        yield* finishesSoon(turn.fiber)

        yield* closeSession("idle-thread", null)
        yield* closeSession("idle-thread", null)

        expect(received().filter((message) => message.method === "thread/unsubscribe")).toMatchObject([
          { params: { threadId: "codex-thread" } },
        ])
      }),
    ),
  )
})

describe("Codex closed sessions, sub-agents", () => {
  it.live("interrupts a sub-agent turn that outlived its parent when the thread leaves the session", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ subagent: true, subagentPending: true })
        const turn = yield* startTurn("leaving-parent-thread")
        yield* finishesSoon(turn.fiber)
        expect(received().filter((message) => message.method === "turn/interrupt")).toStrictEqual([])

        yield* (provider.closeSession ?? (() => Effect.die("closeSession is missing")))("leaving-parent-thread", null)
        expect(received().filter((message) => message.method === "turn/interrupt")).toMatchObject([
          { params: { threadId: "codex-child-thread", turnId: "child-turn" } },
        ])
      }),
    ),
  )
})

describe("Codex questions", () => {
  it.live("maps blocking questions and returns option and typed answers on the request id", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ question: [question] })
        const turn = yield* startTurn("question-thread")
        yield* untilEvent(turn, (event) => event.type === "question_requested")
        const request = pendingQuestion(turn)
        expect(request.questions).toMatchObject([{ id: "color", allowsText: true, multiSelect: false, secret: false }])
        yield* provider.respondQuestion(request.id, { color: ["green"] })
        yield* finishesSoon(turn.fiber)
        expect(received().find((message) => message.id === 901)).toStrictEqual({
          id: 901,
          result: { answers: { color: { answers: ["green"] } } },
        })
        expect(turn.events.some((event) => event.type === "question_resolved" && event.requestId === request.id)).toBe(
          true,
        )
      }),
    ),
  )

  it.live("Stop cancels a pending question with empty answers and leaves the next turn usable", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ question: [question] })
        const turn = yield* startTurn("question-thread")
        yield* untilEvent(turn, (event) => event.type === "question_requested")
        const request = pendingQuestion(turn)
        yield* provider.interrupt("question-thread")
        yield* finishesSoon(turn.fiber)
        yield* waitFor(() => received().some((message) => message.id === 901))
        expect(received().find((message) => message.id === 901)).toStrictEqual({ id: 901, result: { answers: {} } })
        yield* provider.respondQuestion(request.id, { color: ["late"] })
        setControl({})
        const next = yield* startTurn("question-thread")
        yield* finishesSoon(next.fiber)
        expect(next.events.at(-1)?.type).toBe("turn_completed")
      }),
    ),
  )

  it.live("server cancellation removes the pending card without sending a stale answer", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ question: [question] })
        const turn = yield* startTurn("question-thread")
        yield* untilEvent(turn, (event) => event.type === "question_requested")
        const request = pendingQuestion(turn)
        setControl({ cancelQuestion: true })
        yield* finishesSoon(turn.fiber)
        yield* provider.respondQuestion(request.id, { color: ["late"] })
        expect(turn.events.some((event) => event.type === "question_resolved" && event.requestId === request.id)).toBe(
          true,
        )
        expect(received().filter((message) => message.id === 901)).toStrictEqual([])
      }),
    ),
  )

  it.live("keeps asynchronous questions in the transcript after turn completion", () =>
    withProvider(
      Effect.gen(function* () {
        setControl({ postedQuestions: [{ title: "Which color?", options: ["blue", "green"] }] })
        const turn = yield* startTurn("posted-thread")
        yield* finishesSoon(turn.fiber)
        expect(turn.events.find((event) => event.type === "questions_posted")).toMatchObject({
          type: "questions_posted",
          text: "Posted question",
          questions: [{ id: "Which color?", allowsText: true }],
        })
      }),
    ),
  )
})

describe("Codex MCP tool approvals", () => {
  it.live("Stop cancels a pending MCP tool approval with an elicitation reply", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ mcpToolApproval: true })
        const turn = yield* startTurn("mcp-approval-thread")
        yield* untilEvent(turn, (event) => event.type === "approval_requested")
        yield* provider.interrupt("mcp-approval-thread")
        yield* finishesSoon(turn.fiber)
        yield* waitFor(() => received().some((message) => message.id === 951))
        expect(received().find((message) => message.id === 951)).toStrictEqual({
          id: 951,
          result: { action: "cancel", content: null, _meta: null },
        })
      }),
    ),
  )
})

describe("Codex account boundary", () => {
  it.live("rejects malformed account responses", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        for (const response of [
          {},
          { account: { type: "futureAccount", apiKey: "synthetic-secret" }, requiresOpenaiAuth: true },
          { account: { type: "chatgpt", email: "dev@example.com" }, requiresOpenaiAuth: true },
          { account: { type: "chatgpt", email: 123, planType: "pro" }, requiresOpenaiAuth: true },
        ]) {
          setControl({ accountResponse: response })
          const error = yield* provider.account(null).pipe(Effect.flip)
          expect(error._tag, JSON.stringify(response)).toBe("AgentError")
          expect(error.message).toMatch(/invalid.*account|account.*invalid/i)
          expect(error.message).not.toContain("synthetic-secret")
        }
      }),
    ),
  )

  it.live("normalizes account metadata and drops credentials", () =>
    withProvider(
      Effect.gen(function* () {
        setControl({
          accountResponse: {
            account: { type: "chatgpt", email: "dev@example.com", planType: "pro", accessToken: "synthetic-secret" },
            requiresOpenaiAuth: true,
            refreshToken: "synthetic-secret",
          },
        })
        const provider = yield* CodexProvider
        expect(yield* provider.account(null)).toStrictEqual({
          type: "subscription",
          email: "dev@example.com",
          plan: "ChatGPT Pro",
          organization: null,
        })
        expect(countOf("turn/start")).toBe(0)
      }),
    ),
  )
})

const snapshot = (limitId: string, primary: unknown, secondary: unknown) => ({
  limitId,
  limitName: null,
  normalModelSlug: null,
  primary,
  secondary,
  credits: { hasCredits: false, unlimited: false, balance: "0" },
  individualLimit: null,
  spendControlReached: false,
  planType: "prolite",
  rateLimitReachedType: null,
})

describe("Codex plan limits", () => {
  it.live("reads the codex bucket and names windows by their length", () =>
    withProvider(
      Effect.gen(function* () {
        const weekly = { usedPercent: 69, windowDurationMins: 10080, resetsAt: 1792335112 }
        setControl({
          rateLimitsResponse: {
            ordinaryUsageAllowed: true,
            rateLimits: snapshot("codex", weekly, null),
            rateLimitsByLimitId: {
              codex: snapshot(
                "codex",
                { usedPercent: 12.5, windowDurationMins: 300, resetsAt: 1792000000 },
                { usedPercent: 40, windowDurationMins: 60, resetsAt: null },
              ),
              codex_other: snapshot("codex_other", weekly, null),
            },
            rateLimitResetCredits: null,
            accountId: "account-1",
            rateLimitUpsell: null,
          },
        })
        const provider = yield* CodexProvider
        expect(yield* provider.planLimits(null)).toStrictEqual({
          windows: [
            { window: { kind: "session" }, usedPercent: 12.5, resetsAt: "2026-10-14T17:46:40.000Z" },
            { window: { kind: "minutes", minutes: 60 }, usedPercent: 40, resetsAt: null },
          ],
          readAt: expect.any(String),
        })

        setControl({
          rateLimitsResponse: { rateLimits: snapshot("codex", weekly, null), rateLimitsByLimitId: null },
        })
        expect((yield* provider.planLimits(null))?.windows).toStrictEqual([
          { window: { kind: "weekly" }, usedPercent: 69, resetsAt: "2026-10-18T14:51:52.000Z" },
        ])
      }),
    ),
  )

  it.live("fails on a malformed answer", () =>
    withProvider(
      Effect.gen(function* () {
        setControl({ rateLimitsResponse: { rateLimits: { primary: { usedPercent: "lots" } } } })
        const provider = yield* CodexProvider
        expect((yield* provider.planLimits(null).pipe(Effect.flip)).message).toMatch(/plan limits/)
      }),
    ),
  )
})

const homes = () => {
  const root = mkdtempSync(join(tmpdir(), "kk-codex-homes-"))
  const home = (name: string): AccountHome => ({ dir: join(root, name), binary: "codex" })
  return { work: home("work"), personal: home("personal") }
}

describe("Codex accounts", () => {
  it.live("runs one app-server per home, each with its own CODEX_HOME", () =>
    withProvider(
      Effect.gen(function* () {
        const { work, personal } = homes()
        setControl({ accountFromHome: true })
        const provider = yield* CodexProvider
        expect(yield* provider.account(work)).toMatchObject({ email: "work@example.com" })
        expect(yield* provider.account(personal)).toMatchObject({ email: "personal@example.com" })
        expect(yield* provider.account(null)).toStrictEqual({ type: "signedOut" })
        expect(yield* provider.account(work)).toMatchObject({ email: "work@example.com" })
        expect(countOf("initialize")).toBe(3)
      }),
    ),
  )

  it.live("reads a thread's tokens from the rollouts in its account's home", () =>
    withProvider(
      Effect.gen(function* () {
        const { work, personal } = homes()
        const threadId = "01a0c6f7-8e77-75b1-9d6a-f583fa33e0da"
        const day = join(work.dir, "sessions", "2026", "10", "12")
        mkdirSync(day, { recursive: true })
        const lines = [
          { type: "session_meta", payload: { session_id: threadId, id: threadId } },
          { type: "turn_context", payload: { model: "gpt-6-astra" } },
          {
            type: "event_msg",
            payload: {
              type: "token_count",
              info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 7 } },
            },
          },
        ]
        writeFileSync(
          join(day, `rollout-2026-10-12T09-00-00-${threadId}.jsonl`),
          lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
        )
        const provider = yield* CodexProvider
        expect((yield* provider.usage(threadId, work))?.models).toStrictEqual([
          { model: "gpt-6-astra", inputTokens: 60, cacheWriteTokens: 0, cacheReadTokens: 40, outputTokens: 7 },
        ])
        expect(yield* provider.usage(threadId, personal)).toBeNull()
      }),
    ),
  )

  it.live("interrupts a thread's turn on its own account's app-server", () =>
    withProvider(
      Effect.gen(function* () {
        const { work, personal } = homes()
        setControl({ holdTurn: true })
        const provider = yield* CodexProvider
        const onWork = yield* startTurn("thread-work", work)
        const onPersonal = yield* startTurn("thread-personal", personal)
        yield* waitFor(() => countOf("turn/start") === 2)

        yield* provider.interrupt("thread-work")
        yield* finishesSoon(onWork.fiber)
        expect(onWork.events.at(-1)).toStrictEqual({ type: "turn_failed", message: "Turn interrupted" })
        expect(onPersonal.events.some((event) => event.type === "turn_failed")).toBe(false)

        yield* provider.interrupt("thread-personal")
        yield* finishesSoon(onPersonal.fiber)
        yield* waitFor(() => countOf("turn/interrupt") === 2)
      }),
    ),
  )
})

describe("Codex session import", () => {
  const sessionId = fruitShop.read.thread.id
  const cwd = "/work/fruit-shop"

  it.live("lists the sessions recorded in the folder, whoever started them", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ sessions: fruitShop })
        const sessions = yield* provider.listSessions!(cwd, null)
        expect(sessions).toStrictEqual([
          {
            sessionId,
            title: "Append the line 'papaya' to stock.txt using a shell command, then reply with just: added",
            preview: "Append the line 'papaya' to stock.txt using a shell command, then reply with just: added",
            branch: "main",
            updatedAt: new Date(fruitShop.list.data[0]!.updatedAt * 1000).toISOString(),
          },
        ])
        const listed = received().find((message) => message.method === "thread/list")
        expect(listed?.params).toMatchObject({ cwd, sourceKinds: ["cli", "vscode", "exec", "appServer"] })
        expect(yield* provider.listSessions!("/work/other", null)).toStrictEqual([])
      }),
    ),
  )

  it.live("reads every turn across pages, with tool calls and fork points", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ sessions: fruitShop })
        const history = yield* provider.readSession!(sessionId, cwd, null)
        expect(countOf("thread/turns/list")).toBe(2)
        expect(history.model).toBe("gpt-6.1-sol")
        const messages = history.messages ?? []
        expect(messages.map((message) => message.role)).toStrictEqual(["user", "assistant", "user", "assistant"])
        expect(messages[0]?.parts).toStrictEqual([
          {
            type: "text",
            text: "Append the line 'papaya' to stock.txt using a shell command, then reply with just: added",
          },
        ])
        const reply = messages[1]!
        expect(reply.parts.map((part) => part.type)).toStrictEqual(["text", "tool_call", "text"])
        expect(reply.parts[1]).toMatchObject({ type: "tool_call", name: "Bash", status: "done" })
        expect(reply.forkPoint).toStrictEqual({ sessionId, checkpoint: fruitShop.turnPages[0]!.data[0]!.id })
        expect(messages[3]?.parts.at(-1)).toStrictEqual({ type: "text", text: "4" })
      }),
    ),
  )

  it.live("fails for a session that is gone or ran in another folder", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        setControl({ sessions: fruitShop })
        const gone = yield* Effect.flip(provider.readSession!("00000000-0000-4000-8000-000000000000", cwd, null))
        expect(gone.message).toContain("no longer there")
        const elsewhere = yield* Effect.flip(provider.readSession!(sessionId, "/work/other", null))
        expect(elsewhere.message).toContain("another folder")
      }),
    ),
  )

  it.live("finds a session recorded at the real path of a folder opened through a symlink", () =>
    withProvider(
      Effect.gen(function* () {
        const provider = yield* CodexProvider
        const root = mkdtempSync(join(tmpdir(), "kk-codex-symlink-"))
        const folder = join(realpathSync(root), "fruit-shop")
        const link = join(root, "linked-fruit-shop")
        mkdirSync(folder)
        symlinkSync(folder, link)
        const atFolder = <T extends { cwd: string }>(thread: T) => ({ ...thread, cwd: folder })
        setControl({
          sessions: {
            ...fruitShop,
            list: { ...fruitShop.list, data: fruitShop.list.data.map(atFolder) },
            read: { ...fruitShop.read, thread: atFolder(fruitShop.read.thread) },
          },
        })

        const sessions = yield* provider.listSessions!(link, null)
        expect(sessions.map((session) => session.sessionId)).toStrictEqual([sessionId])
        const history = yield* provider.readSession!(sessionId, link, null)
        expect(history.model).toBe("gpt-6.1-sol")
      }),
    ),
  )
})

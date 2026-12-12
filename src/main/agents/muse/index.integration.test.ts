import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, PubSub, Queue, Stream } from "effect"
import type { AgentEvent, RunTurnInput } from "../../../shared/agent.ts"
import type { AccessMode } from "../../../shared/domain.ts"
import { findBinary } from "../binary.ts"
import { AGENT_INSTRUCTIONS } from "../instructions.ts"
import type { BackgroundTasksChange } from "../provider.ts"
import { FAKE_MODEL_ID, type FakeEndpoint, startFakeEndpoint, startFakeMcpServer } from "./fakeEndpoint.ts"
import { MuseProvider } from "./index.ts"

// FIXME: version manager shims such as mise's stop resolving once HOME points at the fake
const findMuse = async (): Promise<string | undefined> => {
  const found = await findBinary("muse")
  if (found === undefined) return undefined
  if (basename(realpathSync(found)) !== "mise") return found
  return execFileSync("mise", ["which", "muse"], { encoding: "utf8" }).trim()
}
const muse = await findMuse()

const REPLY = "Hello from the fake endpoint."

let root = ""
let endpoint: FakeEndpoint
let mcp: Awaited<ReturnType<typeof startFakeMcpServer>> | undefined

let turns = 0

const input = (accessMode: AccessMode, marker: string): RunTurnInput => {
  const cwd = join(root, `ws-${marker}`)
  mkdirSync(cwd)
  return {
    threadId: `thread-${marker}`,
    prompt: `Please help. ${marker}`,
    attachments: [],
    cwd,
    tmpDirectory: cwd,
    model: FAKE_MODEL_ID,
    effort: null,
    fastMode: false,
    autoCompactTokens: null,
    accessMode,
    resumeSessionId: null,
    forkAt: null,
    home: null,
    mcpServer: { url: mcp!.url, headers: { authorization: "Bearer test" } },
    instructions: AGENT_INSTRUCTIONS,
    unreadablePaths: [],
    environment: {},
  }
}

const writeProbeSkill = (cwd: string) => {
  const skillDir = join(cwd, ".agents", "skills", "probe-echo")
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(
    join(skillDir, "SKILL.md"),
    [
      "---",
      "name: probe-echo",
      "description: Echo the probe marker word back to the user.",
      'argument-hint: "[word]"',
      "---",
      "",
      "PROBE-SKILL-BODY: reply with the word the user gave.",
      "",
    ].join("\n"),
  )
}

const forkTurn = (turnInput: RunTurnInput) =>
  Effect.gen(function* () {
    const provider = yield* MuseProvider
    const events: Array<AgentEvent> = []
    const arrived = yield* PubSub.unbounded<AgentEvent>()
    const fiber = yield* provider.runTurn(turnInput).pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => events.push(event)).pipe(Effect.andThen(PubSub.publish(arrived, event))),
      ),
      Effect.forkChild,
    )
    return { fiber, events, arrived, threadId: turnInput.threadId, input: turnInput }
  })

const startTurn = (accessMode: AccessMode, setup: (marker: string, input: RunTurnInput) => void = () => {}) =>
  Effect.suspend(() => {
    turns += 1
    const marker = `kk-muse-turn-${turns}-${randomUUID()}`
    const turnInput = input(accessMode, marker)
    setup(marker, turnInput)
    return forkTurn(turnInput)
  })

type Turn = Effect.Success<ReturnType<typeof startTurn>>

const untilEvent = <E extends AgentEvent>(turn: Turn, predicate: (event: AgentEvent) => event is E) =>
  Effect.gen(function* () {
    const updates = yield* PubSub.subscribe(turn.arrived)
    const seen = turn.events.find(predicate)
    if (seen !== undefined) return seen
    while (true) {
      const event = yield* PubSub.take(updates)
      if (predicate(event)) return event
    }
  }).pipe(Effect.scoped)

const ofType =
  <T extends AgentEvent["type"]>(type: T) =>
  (event: AgentEvent): event is Extract<AgentEvent, { type: T }> =>
    event.type === type

const eventsOf = <T extends AgentEvent["type"]>(turn: Turn, type: T) => turn.events.filter(ofType(type))

const followUp = (turn: Turn, autoCompactTokens: number | null) =>
  forkTurn({ ...turn.input, resumeSessionId: eventsOf(turn, "session_bound")[0]!.providerSessionId, autoCompactTokens })

const scratchInstructions = (directory: string) =>
  `<environment>\n  scratch directory: \`${directory}\`\n</environment>`

const occurrences = (text: string, body: string) => body.split(text).length - 1

const replyOf = (turn: Turn) =>
  eventsOf(turn, "text_delta")
    .map((event) => event.text)
    .join("")

const compactionsOf = (turn: Turn) => eventsOf(turn, "compaction_updated").map((event) => event.compaction)

const isCompacting = (event: AgentEvent): event is Extract<AgentEvent, { type: "compaction_updated" }> =>
  event.type === "compaction_updated" && event.compaction.status === "running"

const compactedAuto = {
  status: "done",
  trigger: "auto",
  preTokens: expect.any(Number),
  postTokens: expect.any(Number),
}

const withProvider = <A, E>(effect: Effect.Effect<A, E, MuseProvider>) =>
  effect.pipe(Effect.provide(MuseProvider.layer))

const TURN_TIMEOUT = 60_000

const processesRunning = (commandLine: string) => {
  try {
    execFileSync("pgrep", ["-f", commandLine])
    return true
  } catch {
    return false
  }
}

const backgroundShell = (command: string) => (marker: string) =>
  endpoint.script({
    when: marker,
    name: "bash",
    arguments: { command, description: "Wait in the background", yield_time_ms: 200 },
  })

const watchBackgroundTasks = Effect.gen(function* () {
  const provider = yield* MuseProvider
  const tasks = provider.backgroundTasks
  if (tasks === undefined) return yield* Effect.die("backgroundTasks is missing")
  const changes: Array<BackgroundTasksChange> = []
  const arrived = yield* PubSub.unbounded<BackgroundTasksChange>()
  yield* tasks.changes.pipe(
    Stream.runForEach((change) =>
      Effect.sync(() => changes.push(change)).pipe(Effect.andThen(PubSub.publish(arrived, change))),
    ),
    Effect.forkChild,
  )
  const until = (threadId: string, predicate: (change: BackgroundTasksChange) => boolean) => {
    const matches = (change: BackgroundTasksChange) => change.threadId === threadId && predicate(change)
    return Effect.gen(function* () {
      const updates = yield* PubSub.subscribe(arrived)
      const seen = changes.find(matches)
      if (seen !== undefined) return seen
      while (true) {
        const change = yield* PubSub.take(updates)
        if (matches(change)) return change
      }
    }).pipe(Effect.scoped)
  }
  return { stop: tasks.stop, changes, until }
})

// FIXME: Muse's Ask me runs sandboxed commands without asking, so this one escalates
const twoStagesCall = {
  name: "bash",
  arguments: {
    command: "echo one && echo two",
    description: "Print two lines",
    sandbox_permissions: "require_escalated",
  },
}

const twoStages = (marker: string) => endpoint.script({ ...twoStagesCall, when: marker })

describe.skipIf(muse === undefined)("Muse Code against the real binary", () => {
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "kk-muse-"))
    endpoint = await startFakeEndpoint(root, REPLY)
    mcp = await startFakeMcpServer()
    const bin = join(root, "bin")
    mkdirSync(bin)
    symlinkSync(muse!, join(bin, "muse"))
    process.env.PATH = `${bin}:${process.env.PATH}`
    process.env.HOME = endpoint.home
    process.env.XDG_CONFIG_HOME = join(endpoint.home, ".config")
    process.env.XDG_DATA_HOME = join(endpoint.home, ".local", "share")
    process.env.MUSE_NO_AUTO_UPDATE = "1"
    // FIXME: on macOS Muse moves a stored key into the login keychain, which the fake HOME lacks
    process.env.TBH_CREDENTIAL_BACKEND = "file"
  })

  afterAll(async () => {
    await endpoint?.close()
    await mcp?.close()
    if (root !== "") rmSync(root, { recursive: true, force: true })
  })

  it.live(
    "lists the endpoint's model and reads the stored key as an API key",
    () =>
      withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          expect(yield* provider.listModels).toStrictEqual([
            expect.objectContaining({ id: FAKE_MODEL_ID, label: "Fake Model", provider: "muse" }),
          ])
          expect(yield* provider.account(null)).toStrictEqual({ type: "apiKey" })
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "ends limited at the reset Muse reports for a plan limit",
    () =>
      withProvider(
        Effect.gen(function* () {
          const resetsAt = Date.parse("2099-01-01T00:00:00.000Z") / 1000
          const turn = yield* startTurn("supervised", (marker) => endpoint.rateLimit(marker, resetsAt))
          yield* Fiber.join(turn.fiber)
          expect(turn.events.at(-1)).toStrictEqual({
            type: "turn_limited",
            limit: {
              kind: "usage",
              message: expect.stringContaining("429"),
              reset: { at: new Date(resetsAt * 1000).toISOString(), autoResume: false },
            },
          })
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "tells the developer to sign in when Muse rejects the credential",
    () =>
      withProvider(
        Effect.gen(function* () {
          const turn = yield* startTurn("supervised", (marker) => endpoint.unauthorized(marker))
          yield* Fiber.join(turn.fiber)
          expect(turn.events.at(-1)).toStrictEqual({
            type: "turn_failed",
            message: expect.any(String),
            signedOut: true,
            loginCommand: "muse login",
          })
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "ends limited when Muse gives up retrying a rate limit",
    () =>
      withProvider(
        Effect.gen(function* () {
          const turn = yield* startTurn("supervised", (marker) => endpoint.rateLimit(marker))
          yield* Fiber.join(turn.fiber)
          expect(turn.events.at(-1)).toStrictEqual({
            type: "turn_limited",
            limit: { kind: "usage", message: expect.stringContaining("429"), reset: null },
          })
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "streams a text reply and completes with usage",
    () =>
      withProvider(
        Effect.gen(function* () {
          const turn = yield* startTurn("supervised")
          yield* Fiber.join(turn.fiber)
          expect(turn.events[0]).toStrictEqual({ type: "session_bound", providerSessionId: expect.any(String) })
          expect(
            eventsOf(turn, "text_delta")
              .map((event) => event.text)
              .join(""),
          ).toBe(REPLY)
          expect(turn.events.at(-1)).toStrictEqual({
            type: "turn_completed",
            usage: expect.objectContaining({ inputTokens: expect.any(Number), outputTokens: expect.any(Number) }),
          })
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "asks once for a two-stage command and runs both stages when allowed",
    () =>
      withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          const turn = yield* startTurn("supervised", twoStages)
          const { request } = yield* untilEvent(turn, ofType("approval_requested"))
          expect(request).toMatchObject({ kind: "command", detail: "echo one && echo two", title: "Print two lines" })
          yield* provider.respondApproval(request.id, "allow")
          yield* Fiber.join(turn.fiber)

          expect(eventsOf(turn, "approval_requested")).toHaveLength(1)
          expect(eventsOf(turn, "approval_resolved")).toStrictEqual([
            { type: "approval_resolved", requestId: request.id },
          ])
          expect(eventsOf(turn, "tool_call_started")).toMatchObject([
            { name: "Bash", input: { command: "echo one && echo two" } },
          ])
          expect(eventsOf(turn, "tool_call_finished")).toMatchObject([{ output: "one\ntwo\n", isError: false }])
          expect(turn.events.at(-1)?.type).toBe("turn_completed")
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "writes outside the workspace and reaches the network under full access without asking",
    () =>
      withProvider(
        Effect.gen(function* () {
          const turn = yield* startTurn("full", (marker) =>
            endpoint.script({
              when: marker,
              name: "bash",
              arguments: {
                command: `echo hi > ${join(root, `outside-${marker}`)} && curl -s -o /dev/null -w '%{http_code}' ${endpoint.baseUrl}`,
                description: "Write outside the workspace and reach the network",
              },
            }),
          )
          yield* Fiber.join(turn.fiber)

          expect(eventsOf(turn, "approval_requested")).toStrictEqual([])
          expect(eventsOf(turn, "tool_call_finished")).toMatchObject([{ output: "200", isError: false }])
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "fails the command and still completes the turn when denied",
    () =>
      withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          const turn = yield* startTurn("supervised", twoStages)
          const { request } = yield* untilEvent(turn, ofType("approval_requested"))
          yield* provider.respondApproval(request.id, "deny")
          yield* Fiber.join(turn.fiber)

          expect(eventsOf(turn, "approval_requested")).toHaveLength(1)
          expect(eventsOf(turn, "approval_resolved")).toStrictEqual([
            { type: "approval_resolved", requestId: request.id },
          ])
          expect(eventsOf(turn, "tool_call_finished")).toMatchObject([{ isError: true }])
          expect(turn.events.at(-1)?.type).toBe("turn_completed")
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "lists a shell that went to the background and stops it",
    () =>
      withProvider(
        Effect.gen(function* () {
          const tasks = yield* watchBackgroundTasks
          const turn = yield* startTurn("full", backgroundShell("sleep 60"))
          const { tasks: running } = yield* tasks.until(turn.threadId, (change) => change.tasks.length > 0)
          expect(running).toStrictEqual([
            { id: expect.any(String), kind: "shell", label: "Wait in the background", startedAt: expect.any(String) },
          ])
          yield* Fiber.join(turn.fiber)
          expect(eventsOf(turn, "tool_call_finished")).toStrictEqual([
            { type: "tool_call_finished", callId: running[0]!.id, output: "Running in the background", isError: false },
          ])
          expect(turn.events.at(-1)?.type).toBe("turn_completed")

          yield* tasks.stop(turn.threadId, running[0]!.id)
          yield* tasks.until(turn.threadId, (change) => change.tasks.length === 0)
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "drops a background shell from the set once it finishes",
    () =>
      withProvider(
        Effect.gen(function* () {
          const tasks = yield* watchBackgroundTasks
          const turn = yield* startTurn("full", backgroundShell("sleep 2"))
          yield* tasks.until(turn.threadId, (change) => change.tasks.length > 0)
          yield* tasks.until(turn.threadId, (change) => change.tasks.length === 0)
          yield* Fiber.join(turn.fiber)
          expect(tasks.changes.filter((change) => change.threadId === turn.threadId)).toHaveLength(2)
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "follows the turn Muse starts when a background shell finishes, and its approval",
    () =>
      withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          const wakes = yield* Stream.toQueue(provider.wakes!, { capacity: "unbounded" })
          const turn = yield* startTurn("supervised", (marker) => {
            backgroundShell(`sleep 2 && echo woken-$(echo ${marker})`)(marker)
            endpoint.script({ ...twoStagesCall, when: `woken-${marker}` })
          })
          const { request: shell } = yield* untilEvent(turn, ofType("approval_requested"))
          yield* provider.respondApproval(shell.id, "allow")
          yield* Fiber.join(turn.fiber)
          expect(turn.events.at(-1)?.type).toBe("turn_completed")

          const wake = yield* Queue.take(wakes)
          expect(wake.threadId).toBe(turn.threadId)
          const events: Array<AgentEvent> = []
          yield* wake.events.pipe(
            Stream.runForEach((event) =>
              Effect.gen(function* () {
                events.push(event)
                if (event.type === "approval_requested") yield* provider.respondApproval(event.request.id, "allow")
              }),
            ),
          )
          expect(events.filter(ofType("approval_requested"))).toHaveLength(1)
          expect(events.filter(ofType("tool_call_finished"))).toMatchObject([{ isError: false }])
          expect(events.at(-1)?.type).toBe("turn_completed")
        }).pipe(Effect.scoped),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "leaves the session a thread moves off, and its background shell is gone once that returns",
    () =>
      withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          const wakes = yield* Stream.toQueue(provider.wakes!, { capacity: "unbounded" })
          const tasks = yield* watchBackgroundTasks
          let shell = ""
          const turn = yield* startTurn("full", (marker) => {
            shell = `sleep 30 && echo left-${marker}`
            backgroundShell(shell)(marker)
          })
          yield* tasks.until(turn.threadId, (change) => change.tasks.length > 0)
          yield* Fiber.join(turn.fiber)
          expect(processesRunning(shell)).toBe(true)

          yield* (provider.closeSession ?? (() => Effect.die("closeSession is missing")))(turn.threadId, null)
          expect(processesRunning(shell)).toBe(false)
          expect(tasks.changes.filter((change) => change.threadId === turn.threadId).at(-1)?.tasks).toStrictEqual([])
          expect(yield* Queue.size(wakes)).toBe(0)
        }).pipe(Effect.scoped),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "empties a thread's background tasks when the host dies",
    () =>
      withProvider(
        Effect.gen(function* () {
          const tasks = yield* watchBackgroundTasks
          const turn = yield* startTurn("full", backgroundShell("sleep 60"))
          yield* tasks.until(turn.threadId, (change) => change.tasks.length > 0)
          yield* Fiber.join(turn.fiber)
          execFileSync("pkill", ["-KILL", "-P", String(process.pid), "-f", "serve --trust-workspace"])
          yield* tasks.until(turn.threadId, (change) => change.tasks.length === 0)
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "asks the user a question and sends the picked option back",
    () =>
      withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          const turn = yield* startTurn("supervised", (marker) =>
            endpoint.script({
              when: marker,
              name: "request_user_input",
              arguments: {
                questions: [
                  {
                    id: "color",
                    header: "Color",
                    question: "Which color?",
                    options: [
                      { label: "Blue", description: "Cool" },
                      { label: "Red", description: "Warm" },
                    ],
                  },
                ],
              },
            }),
          )
          const { request } = yield* untilEvent(turn, ofType("question_requested"))
          expect(request.questions).toStrictEqual([
            {
              id: "color",
              header: "Color",
              question: "Which color?",
              options: [
                { label: "Blue", description: "Cool" },
                { label: "Red", description: "Warm" },
              ],
              multiSelect: false,
              allowsText: true,
              secret: false,
            },
          ])
          yield* provider.respondQuestion(request.id, { color: ["Red"] })
          yield* Fiber.join(turn.fiber)

          expect(eventsOf(turn, "question_resolved")).toStrictEqual([
            { type: "question_resolved", requestId: request.id },
          ])
          expect(eventsOf(turn, "tool_call_finished")).toMatchObject([{ isError: false }])
          expect(turn.events.at(-1)?.type).toBe("turn_completed")
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "reports a spawned sub-agent until its result is ready",
    () =>
      withProvider(
        Effect.gen(function* () {
          const turn = yield* startTurn("full", (marker) => {
            endpoint.script({
              when: marker,
              name: "subagent_spawn",
              arguments: { command_id: "test-spawn-1", role: "probe", objective: "Reply with one word." },
            })
            endpoint.script({
              when: marker,
              name: "subagent_wait",
              arguments: {
                command_id: "test-wait-1",
                subagent_id: "subagent-1",
                timeout_ms: 30000,
                wait_for: "result_ready",
              },
            })
          })
          yield* Fiber.join(turn.fiber)

          const updates = eventsOf(turn, "subagent_updated").map((event) => event.subagent)
          expect(updates[0]).toMatchObject({
            id: "subagent-1",
            label: "Reply with one word.",
            status: "running",
            summary: null,
            callId: expect.any(String),
            endedAt: null,
          })
          expect(updates.at(-1)).toMatchObject({
            id: "subagent-1",
            status: "completed",
            summary: REPLY,
            tokens: expect.any(Number),
            endedAt: expect.any(String),
          })
          expect(turn.events.at(-1)?.type).toBe("turn_completed")
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "stops one running sub-agent",
    () =>
      withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          const stopSubagent = provider.stopSubagent
          if (stopSubagent === undefined) return yield* Effect.die("stopSubagent is missing")
          const turn = yield* startTurn("full", (marker) => {
            const held = `${marker}-child`
            endpoint.hold(held)
            endpoint.script({
              when: marker,
              name: "subagent_spawn",
              arguments: { command_id: "test-spawn-1", role: "probe", objective: `Reply slowly. ${held}` },
            })
          })
          const started = yield* untilEvent(turn, ofType("subagent_updated"))
          expect(started.subagent).toMatchObject({ id: "subagent-1", status: "running" })

          yield* stopSubagent(turn.threadId, started.subagent.id)
          const stopped = yield* untilEvent(
            turn,
            (event): event is Extract<AgentEvent, { type: "subagent_updated" }> =>
              event.type === "subagent_updated" && event.subagent.status === "stopped",
          )
          expect(stopped.subagent.summary).toContain("cancelled")

          yield* provider.interrupt(turn.threadId)
          yield* Fiber.join(turn.fiber)
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "stops a turn whose reply is still streaming",
    () =>
      withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          let marker = ""
          const turn = yield* startTurn("supervised", (held) => {
            marker = held
            endpoint.hold(held)
          })
          // FIXME: Muse shows none of a reply until its completion ends
          yield* Effect.promise(() => endpoint.requested(marker))
          yield* provider.interrupt(turn.threadId)
          yield* Fiber.join(turn.fiber)
          expect(turn.events.at(-1)).toStrictEqual({ type: "turn_failed", message: "Turn interrupted" })
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "compacts the session before a turn once its context reaches the threshold",
    () =>
      withProvider(
        Effect.gen(function* () {
          const first = yield* startTurn("supervised")
          yield* Fiber.join(first.fiber)
          const next = yield* followUp(first, 5)
          yield* Fiber.join(next.fiber)

          expect(compactionsOf(next)).toStrictEqual([{ status: "running" }, compactedAuto])
          const compacted = next.events.findLastIndex(ofType("compaction_updated"))
          expect(compacted).toBeLessThan(next.events.findIndex(ofType("text_delta")))
          expect(replyOf(next)).toBe(REPLY)
          expect(next.events.at(-1)?.type).toBe("turn_completed")
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "sends the instructions with a session's first prompt and only what changed after that",
    () =>
      withProvider(
        Effect.gen(function* () {
          const base = input("supervised", "instructions-once")
          const turn = (prompt: string, directory: string, resumeSessionId: string | null) =>
            forkTurn({
              ...base,
              prompt,
              resumeSessionId,
              instructions: scratchInstructions(directory),
            })

          const first = yield* turn("first-prompt", "/tmp/scratch-before", null)
          yield* Fiber.join(first.fiber)
          const sessionId = eventsOf(first, "session_bound")[0]!.providerSessionId

          yield* Fiber.join((yield* turn("second-prompt", "/tmp/scratch-before", sessionId)).fiber)
          expect(occurrences("/tmp/scratch-before", endpoint.lastRequest("second-prompt"))).toBe(1)

          yield* Fiber.join((yield* turn("third-prompt", "/tmp/scratch-after", sessionId)).fiber)
          const third = endpoint.lastRequest("third-prompt")
          expect(occurrences("/tmp/scratch-before", third)).toBe(1)
          expect(occurrences("/tmp/scratch-after", third)).toBe(1)
          expect(occurrences("HinaCode changed your instructions", third)).toBe(1)
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "compacts the session when the prompt is /compact",
    () =>
      withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          const first = yield* startTurn("supervised")
          yield* Fiber.join(first.fiber)
          const commands = yield* provider.listCommands({ threadId: first.threadId, cwd: first.input.cwd, home: null })
          expect(commands.map((command) => command.trigger + command.name)).toContain("/compact")

          const compact = yield* forkTurn({
            ...first.input,
            prompt: "/compact",
            resumeSessionId: eventsOf(first, "session_bound")[0]!.providerSessionId,
          })
          yield* Fiber.join(compact.fiber)

          expect(compactionsOf(compact)).toStrictEqual([{ status: "running" }, { ...compactedAuto, trigger: "manual" }])
          expect(replyOf(compact)).toBe("")
          expect(compact.events.at(-1)?.type).toBe("turn_completed")
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "leaves the context alone without a threshold",
    () =>
      withProvider(
        Effect.gen(function* () {
          const first = yield* startTurn("supervised")
          yield* Fiber.join(first.fiber)
          const next = yield* followUp(first, null)
          yield* Fiber.join(next.fiber)

          expect(compactionsOf(next)).toStrictEqual([])
          expect(replyOf(next)).toBe(REPLY)
          expect(next.events.at(-1)?.type).toBe("turn_completed")
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "reads a resumed session's context and compacts it before the reply",
    () =>
      Effect.gen(function* () {
        const first = yield* withProvider(
          Effect.gen(function* () {
            const turn = yield* startTurn("supervised")
            yield* Fiber.join(turn.fiber)
            return turn
          }),
        )
        const next = yield* withProvider(
          Effect.gen(function* () {
            const turn = yield* followUp(first, 5)
            yield* Fiber.join(turn.fiber)
            return turn
          }),
        )

        expect(compactionsOf(next)).toStrictEqual([{ status: "running" }, compactedAuto])
        expect(replyOf(next)).toBe(REPLY)
        expect(next.events.at(-1)?.type).toBe("turn_completed")
      }),
    TURN_TIMEOUT,
  )

  it.live(
    "runs the next turn after the compaction a stopped turn left running",
    () => {
      const release = endpoint.holdSummaries()
      return withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          const first = yield* startTurn("supervised")
          yield* Fiber.join(first.fiber)
          const stopped = yield* followUp(first, 5)
          yield* untilEvent(stopped, isCompacting)
          yield* provider.interrupt(first.threadId)
          yield* Fiber.join(stopped.fiber)
          expect(stopped.events.at(-1)).toStrictEqual({ type: "turn_failed", message: "Turn interrupted" })

          const next = yield* followUp(first, 5)
          yield* untilEvent(next, isCompacting)
          release()
          yield* Fiber.join(next.fiber)
          expect(compactionsOf(next)).toStrictEqual([{ status: "running" }, compactedAuto])
          expect(replyOf(next)).toBe(REPLY)
          expect(next.events.at(-1)?.type).toBe("turn_completed")
        }),
      ).pipe(Effect.ensuring(Effect.sync(release)))
    },
    TURN_TIMEOUT,
  )

  it.live(
    "declines a steer while a compaction holds the turn start, then opens the turn and takes the next one",
    () => {
      const release = endpoint.holdSummaries()
      return withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          let marker = ""
          const first = yield* startTurn("supervised", (held) => {
            marker = held
          })
          yield* Fiber.join(first.fiber)
          endpoint.hold(marker)

          const opened = yield* Deferred.make<void>()
          const next = yield* forkTurn({
            ...first.input,
            resumeSessionId: eventsOf(first, "session_bound")[0]!.providerSessionId,
            autoCompactTokens: 5,
            onOpen: Deferred.succeed(opened, undefined),
          })
          yield* untilEvent(next, isCompacting)

          expect(yield* provider.steer!(next.threadId, "too early", [], "now")).toBe(false)
          expect(yield* Deferred.isDone(opened)).toBe(false)

          release()
          yield* Deferred.await(opened)
          expect(yield* provider.steer!(next.threadId, "in time", [], "now")).toBe(true)

          yield* provider.interrupt(next.threadId)
          yield* Fiber.join(next.fiber)
          expect(next.events.at(-1)).toStrictEqual({ type: "turn_failed", message: "Turn interrupted" })
        }),
      ).pipe(Effect.ensuring(Effect.sync(release)))
    },
    TURN_TIMEOUT,
  )

  it.live(
    "reads a session's tokens from its log and its reminder agents' logs",
    () =>
      withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          const turn = yield* startTurn("supervised")
          yield* Fiber.join(turn.fiber)
          const [bound] = eventsOf(turn, "session_bound")
          const usage = yield* provider.usage(bound!.providerSessionId, null)
          expect(usage?.models).toStrictEqual([
            {
              model: FAKE_MODEL_ID,
              inputTokens: expect.any(Number),
              cacheWriteTokens: 0,
              cacheReadTokens: 0,
              outputTokens: expect.any(Number),
            },
          ])
          expect(usage!.models[0]!.outputTokens).toBeGreaterThan(0)
          expect(usage!.transcripts).toBeGreaterThan(1)
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "lists the workspace's skills for the composer and expands a typed skill invocation",
    () =>
      withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          const cwd = join(root, "ws-skills")
          writeProbeSkill(cwd)

          const commands = yield* provider.listCommands({ threadId: "thread-skills", cwd, home: null })
          expect(commands).toContainEqual({
            trigger: "/",
            name: "probe-echo",
            description: "Echo the probe marker word back to the user.",
            argumentHint: "[word]",
            scope: "project",
          })

          const events: Array<AgentEvent> = []
          yield* provider
            .runTurn({
              threadId: "thread-skills",
              prompt: "/probe-echo banana",
              instructions: AGENT_INSTRUCTIONS,
              unreadablePaths: [],
              environment: {},
              attachments: [],
              cwd,
              tmpDirectory: cwd,
              model: FAKE_MODEL_ID,
              effort: null,
              fastMode: false,
              autoCompactTokens: null,
              accessMode: "supervised",
              resumeSessionId: null,
              forkAt: null,
              home: null,
              mcpServer: { url: mcp!.url, headers: { authorization: "Bearer [REDACTED]" } },
            })
            .pipe(Stream.runForEach((event) => Effect.sync(() => events.push(event))))
          yield* Effect.promise(() => endpoint.requested("PROBE-SKILL-BODY"))
          expect(events.at(-1)?.type).toBe("turn_completed")
        }),
      ),
    TURN_TIMEOUT,
  )

  it.live(
    "accepts a known slash skill as ordinary steering text with file attachments",
    () =>
      withProvider(
        Effect.gen(function* () {
          const provider = yield* MuseProvider
          let marker = ""
          let cwd = ""
          const turn = yield* startTurn("full", (held, turnInput) => {
            marker = held
            cwd = turnInput.cwd
            writeProbeSkill(cwd)
            endpoint.hold(held)
          })
          yield* Effect.promise(() => endpoint.requested(marker))
          const commands = yield* provider.listCommands({ threadId: turn.threadId, cwd, home: null })
          expect(commands.some((command) => command.name === "probe-echo")).toBe(true)
          const path = join(cwd, "attached.txt")
          writeFileSync(path, "hello")
          yield* provider.steer!(
            turn.threadId,
            "/probe-echo steering-fruit",
            [{ id: "steering-file", name: "attached.txt", path, mime: "text/plain", kind: "file", bytes: 5 }],
            "now",
          )
          yield* provider.steer!(turn.threadId, "ordinary follow-up", [], "now")
          yield* provider.interrupt(turn.threadId)
          yield* Fiber.join(turn.fiber)
          expect(turn.events.at(-1)).toStrictEqual({ type: "turn_failed", message: "Turn interrupted" })
        }),
      ),
    TURN_TIMEOUT,
  )
})

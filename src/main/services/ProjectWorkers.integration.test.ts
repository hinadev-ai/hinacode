import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, expect, layer } from "@effect/vitest"
import { Effect, Layer, Queue, Stream } from "effect"
import { type AgentEvent, unlistedModel } from "../../shared/agent.ts"
import type { PushEvent } from "../../shared/contract.ts"
import { MEMORY_FILE, threadAuthor } from "../../shared/domain.ts"
import { AgentBinaries } from "../agents/binary.ts"
import { ClaudeProvider } from "../agents/claude/index.ts"
import { CodexProvider } from "../agents/codex/index.ts"
import { MuseProvider } from "../agents/muse/index.ts"
import { MagpieProvider } from "../agents/magpie/index.ts"
import { OpencodeProvider } from "../agents/opencode/index.ts"
import { PiProvider } from "../agents/pi/index.ts"
import { AntigravityProvider } from "../agents/antigravity/index.ts"
import { SakanaProvider } from "../agents/sakana/index.ts"
import { GrokProvider } from "../agents/grok/index.ts"
import type { AgentProvider } from "../agents/provider.ts"
import { seedThread } from "../db/testing.ts"
import { makeTestAppLayer } from "../testing.ts"
import { AgentRunner } from "./AgentRunner.ts"
import { Events, PushBroadcast, WindowPush } from "./Events.ts"
import { Projects } from "./Projects.ts"
import { Threads } from "./Threads.ts"

const base = mkdtempSync(join(tmpdir(), "kk-project-workers-"))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const delivered = Effect.runSync(Queue.unbounded<{ readonly threadId: string; readonly text: string }>())
const receive = (threadId: string, text: string) => Queue.offer(delivered, { threadId, text }).pipe(Effect.asVoid)

const listeners = new Set<(event: typeof PushEvent.Type) => void>()
const publish = (event: typeof PushEvent.Type) => Effect.sync(() => listeners.forEach((listener) => listener(event)))

const provider = (id: AgentProvider["id"]): AgentProvider => ({
  id,
  listModels: Effect.succeed([unlistedModel(`${id}-model`, id)]),
  account: () => Effect.succeed({ type: "signedOut" }),
  planLimits: () => Effect.succeed(null),
  usage: () => Effect.succeed(null),
  listCommands: () => Effect.succeed([]),
  runTurn: (input) =>
    Stream.fromEffect(receive(input.threadId, input.prompt)).pipe(
      Stream.drain,
      Stream.concat(Stream.succeed<AgentEvent>({ type: "turn_completed" })),
    ),
  steer: (threadId, text) => receive(threadId, text).pipe(Effect.as(true)),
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

const installedAgents = Layer.succeed(AgentBinaries, {
  configured: Effect.succeed({}),
  simulated: new Set<AgentProvider["id"]>(["claude", "codex"]),
})

const recordedEvents = Layer.mergeAll(
  Layer.succeed(Events, Events.of({ publish })),
  Layer.succeed(WindowPush, WindowPush.of({ send: () => Effect.void })),
  Layer.succeed(
    PushBroadcast,
    PushBroadcast.of({ subscribe: (listener) => Effect.sync(() => void listeners.add(listener)) }),
  ),
)

const seedBot = Effect.suspend(() => seedThread({ rootPath: mkdtempSync(join(base, "bot-")), kind: "bot" }))

const appLayer = makeTestAppLayer(join(base, "hinacode.sqlite"), { providers, events: recordedEvents }).pipe(
  Layer.provideMerge(installedAgents),
)

layer(appLayer, { excludeTestServices: true })("ProjectWorkers", (it) => {
  const quiet = Effect.gen(function* () {
    yield* Effect.sleep("150 millis")
    expect(yield* Queue.size(delivered)).toBe(0)
  })

  const startWorker = (
    owner: { readonly projectId: string; readonly threadId: string },
    fields: { readonly createdBy?: string } = {},
  ) =>
    Effect.gen(function* () {
      const { projectId } = yield* seedThread({ rootPath: mkdtempSync(join(base, "repo-")) })
      const worker = yield* Threads.use((threads) =>
        threads.create({
          projectId,
          title: "Add changelog",
          provider: "claude",
          model: "claude-model",
          createdBy: threadAuthor(owner.threadId),
          ownerProjectId: owner.projectId,
          ...fields,
        }),
      )
      return worker.id
    })

  const runWorker = (worker: string, stop: "idle" | "awaiting_approval" | "limited" = "idle") =>
    Effect.gen(function* () {
      const threads = yield* Threads
      yield* threads.update({ id: worker, status: "running" })
      yield* Effect.sleep("5 millis")
      yield* threads.update({ id: worker, status: stop })
    })

  it.effect("tells the conversation when a thread it started stops", () =>
    Effect.gen(function* () {
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      for (const [stop, says] of [
        ["idle", "ended its turn"],
        ["awaiting_approval", "waits for an approval or an answer"],
        ["limited", "hit its usage limit"],
      ] as const) {
        yield* runWorker(worker, stop)
        const wake = yield* Queue.take(delivered)
        expect(wake.threadId).toBe(owner.threadId)
        expect(wake.text.endsWith(`[HinaCode] @thread:${worker} "Add changelog" ${says}.`)).toBe(true)
      }
    }),
  )

  it.effect("tells the project's new conversation once the old one is archived", () =>
    Effect.gen(function* () {
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* Threads.use((threads) => threads.archive(owner.threadId))
      yield* runWorker(worker)
      const wake = yield* Queue.take(delivered)
      expect(wake.threadId).not.toBe(owner.threadId)
      expect((yield* Threads.use((threads) => threads.get(wake.threadId))).projectId).toBe(owner.projectId)
    }),
  )

  it.effect("a reset keeps a project's notes, settings and threads, and their reports still arrive", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const runner = yield* AgentRunner
      const owner = yield* seedBot
      const project = yield* Projects.use((projects) => projects.get(owner.projectId))
      writeFileSync(join(project.rootPath, MEMORY_FILE), "- keep this\n")
      const worker = yield* startWorker(owner)
      yield* runner.send(owner.threadId, "old conversation", [])
      yield* Queue.take(delivered)
      yield* runner.turnEnded(owner.threadId)
      const before = yield* threads.get(owner.threadId)

      const { thread, archived } = yield* runner.reset(owner.threadId)

      expect(thread).toMatchObject({ id: before.id, model: before.model, accessMode: before.accessMode })
      expect(archived?.projectId).toBe(owner.projectId)
      expect(yield* threads.latestActive(owner.projectId)).toMatchObject({ value: { id: owner.threadId } })
      expect(yield* Projects.use((projects) => projects.get(owner.projectId))).toStrictEqual(project)
      expect(readFileSync(join(project.rootPath, MEMORY_FILE), "utf8")).toBe("- keep this\n")
      expect((yield* threads.get(worker)).ownerProjectId).toBe(owner.projectId)

      yield* runWorker(worker)
      const wake = yield* Queue.take(delivered)
      expect(wake.threadId).toBe(owner.threadId)
      expect(wake.text).toContain(`@thread:${worker}`)
      expect(wake.text).not.toContain("old conversation")
    }),
  )

  it.effect("starts the new conversation with the model of the last one", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* threads.update({ id: owner.threadId, provider: "codex", model: "codex-large", effort: "high" })
      yield* threads.archive(owner.threadId)
      yield* runWorker(worker)
      const wake = yield* Queue.take(delivered)
      expect(yield* threads.get(wake.threadId)).toMatchObject({
        provider: "codex",
        model: "codex-large",
        effort: "high",
      })
    }),
  )

  it.effect("holds a stop while the project is archived and tells it once when it is restored", () =>
    Effect.gen(function* () {
      const projects = yield* Projects
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* projects.update({ id: owner.projectId, archived: true })
      yield* runWorker(worker)
      yield* quiet

      yield* projects.update({ id: owner.projectId, archived: false })
      expect((yield* Queue.take(delivered)).text).toContain(`@thread:${worker}`)
      yield* quiet
    }),
  )

  it.effect("stays quiet about threads the user or another thread started", () =>
    Effect.gen(function* () {
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* runWorker(yield* startWorker(owner, { createdBy: "user" }))
      yield* runWorker(yield* startWorker(owner, { createdBy: threadAuthor(worker) }))
      yield* quiet
    }),
  )

  it.effect("stays quiet about a thread the user stopped, also when it asks something on the way down", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* threads.update({ id: worker, status: "running" })
      yield* Effect.sleep("5 millis")
      yield* threads.askStop(worker, "user")
      yield* threads.update({ id: worker, status: "awaiting_approval" })
      yield* quiet
      yield* threads.update({ id: worker, status: "idle" })
      yield* quiet
    }),
  )

  it.effect("tells a paused project about a finished thread, also after a message to it was stopped", () =>
    Effect.gen(function* () {
      const projects = yield* Projects
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* projects.update({ id: owner.projectId, paused: true })
      yield* runWorker(worker)
      yield* quiet
      yield* Threads.use((threads) => threads.stopBeforeStart(worker, "user"))

      yield* projects.update({ id: owner.projectId, paused: false })
      expect((yield* Queue.take(delivered)).text).toContain(`@thread:${worker}`)
    }),
  )

  it.effect("stays quiet about a thread the user stopped before its first turn", () =>
    Effect.gen(function* () {
      const projects = yield* Projects
      const threads = yield* Threads
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* threads.promoteDraft(worker)
      yield* Effect.sleep("5 millis")
      yield* threads.update({ id: worker, title: "Stopped before it began" })
      yield* threads.stopBeforeStart(worker, "user")
      yield* projects.update({ id: owner.projectId, paused: true })
      yield* projects.update({ id: owner.projectId, paused: false })
      yield* quiet
    }),
  )

  it.effect("holds a stop while the project is paused and tells it once when it resumes", () =>
    Effect.gen(function* () {
      const projects = yield* Projects
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* projects.update({ id: owner.projectId, paused: true })
      yield* runWorker(worker)
      yield* quiet

      yield* projects.update({ id: owner.projectId, paused: false })
      expect((yield* Queue.take(delivered)).text).toContain(`@thread:${worker}`)
      yield* quiet

      yield* projects.update({ id: owner.projectId, paused: true })
      yield* projects.update({ id: owner.projectId, paused: false })
      yield* quiet
    }),
  )
})

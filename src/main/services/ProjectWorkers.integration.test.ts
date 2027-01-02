import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it as test, layer, vi } from "@effect/vitest"
import { Deferred, Effect, Fiber, Layer, Queue, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { type AgentEvent, unlistedModel } from "../../shared/agent.ts"
import type { PushEvent } from "../../shared/contract.ts"
import { parseCoordinatorEvent } from "../../shared/coordinatorEvents.ts"
import { type Thread, MEMORY_FILE, threadAuthor } from "../../shared/domain.ts"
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
import botConnector from "../db/migrations/0066_bot_connector.ts"
import { seedThread } from "../db/testing.ts"
import { makeTestAppLayer } from "../testing.ts"
import { AgentRunner } from "./AgentRunner.ts"
import { Events, PushBroadcast, WindowPush } from "./Events.ts"
import { Projects } from "./Projects.ts"
import { Threads } from "./Threads.ts"
import { Environments } from "./Environments.ts"
import { reportLine, stopToReport } from "./ProjectWorkers.ts"

const base = mkdtempSync(join(tmpdir(), "kk-project-workers-"))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const delivered = Effect.runSync(Queue.unbounded<{ readonly threadId: string; readonly text: string }>())
const receive = (threadId: string, text: string) => Queue.offer(delivered, { threadId, text }).pipe(Effect.asVoid)

const listeners = new Set<(event: typeof PushEvent.Type) => void>()
const publish = (event: typeof PushEvent.Type) => Effect.sync(() => listeners.forEach((listener) => listener(event)))

const held = Effect.runSync(Queue.unbounded<void>())

const provider = (id: AgentProvider["id"]): AgentProvider => ({
  id,
  listModels: Effect.succeed([unlistedModel(`${id}-model`, id)]),
  account: () => Effect.succeed({ type: "signedOut" }),
  planLimits: () => Effect.succeed(null),
  usage: () => Effect.succeed(null),
  listCommands: () => Effect.succeed([]),
  runTurn: (input) =>
    Stream.fromEffect(input.prompt === "hold" ? Queue.take(held) : receive(input.threadId, input.prompt)).pipe(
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

const quiet = Effect.gen(function* () {
  yield* Effect.sleep("700 millis")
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

layer(appLayer, { excludeTestServices: true })("ProjectWorkers", (it) => {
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

  it.effect("tells a restored project about a finished thread, also after a message to it was stopped", () =>
    Effect.gen(function* () {
      const projects = yield* Projects
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* projects.update({ id: owner.projectId, archived: true })
      yield* runWorker(worker)
      yield* quiet
      yield* Threads.use((threads) => threads.stopBeforeStart(worker, "user"))

      yield* projects.update({ id: owner.projectId, archived: false })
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
      yield* projects.update({ id: owner.projectId, archived: true })
      yield* projects.update({ id: owner.projectId, archived: false })
      yield* quiet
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

      yield* projects.update({ id: owner.projectId, archived: true })
      yield* projects.update({ id: owner.projectId, archived: false })
      yield* quiet
    }),
  )

  it.effect("tells one message for the threads that stop while the conversation is busy", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const owner = yield* seedBot
      const [first, second] = [yield* startWorker(owner), yield* startWorker(owner)]
      yield* threads.update({ id: owner.threadId, status: "running" })
      yield* runWorker(first)
      yield* threads.update({ id: second, status: "running" })
      yield* threads.update({ id: second, status: "idle", stop: "failed" })
      yield* quiet

      yield* threads.update({ id: owner.threadId, status: "idle" })
      const { text } = yield* Queue.take(delivered)
      expect(text.split("\n").slice(-2).toSorted()).toEqual(
        [
          `[HinaCode] @thread:${first} "Add changelog" ended its turn.`,
          `[HinaCode] @thread:${second} "Add changelog" failed.`,
        ].toSorted(),
      )
      yield* quiet
    }),
  )

  it.effect("holds reports after Stop on the conversation, then tells the latest state once", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* threads.update({ id: owner.threadId, status: "running" })
      yield* threads.askStop(owner.threadId, "user")
      yield* threads.update({ id: owner.threadId, status: "idle" })
      yield* runWorker(worker)
      yield* runWorker(worker, "limited")
      yield* quiet

      yield* threads.update({ id: owner.threadId, status: "running" })
      yield* threads.update({ id: owner.threadId, status: "idle" })
      const { text } = yield* Queue.take(delivered)
      expect(text).toContain("hit its usage limit")
      expect(text).not.toContain("ended its turn")
      yield* quiet
    }),
  )

  const stopConversation = (threadId: string) =>
    Effect.gen(function* () {
      const threads = yield* Threads
      yield* threads.update({ id: threadId, status: "running" })
      yield* threads.askStop(threadId, "user")
      yield* threads.update({ id: threadId, status: "idle" })
    })

  it.effect("tells held reports to the new conversation when the stopped one is archived", () =>
    Effect.gen(function* () {
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* stopConversation(owner.threadId)
      yield* runWorker(worker)
      yield* quiet
      yield* Threads.use((threads) => threads.archive(owner.threadId))
      const wake = yield* Queue.take(delivered)
      expect(wake.threadId).not.toBe(owner.threadId)
      expect(wake.text).toContain(`@thread:${worker}`)
      yield* quiet
    }),
  )

  it.effect("tells that a thread waits once a message lifts the user's Stop", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* stopConversation(worker)
      yield* threads.update({ id: worker, status: "running", startsItself: true })
      yield* threads.update({ id: worker, status: "awaiting_approval" })
      yield* quiet
      const before = (yield* threads.get(worker)).lastStop!.seq
      yield* threads.liftStop(worker)
      expect((yield* threads.get(worker)).lastStop!.seq).toBeGreaterThan(before)
      expect((yield* Queue.take(delivered)).text).toContain("waits for an approval")
      yield* quiet
    }),
  )

  it.effect("tells held reports to the newest conversation when the stopped one is deleted", () =>
    Effect.gen(function* () {
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* stopConversation(owner.threadId)
      yield* runWorker(worker)
      yield* quiet
      yield* Threads.use((threads) => threads.remove(owner.threadId))
      yield* publish({ type: "thread.removed", id: owner.threadId })
      expect((yield* Queue.take(delivered)).text).toContain(`@thread:${worker}`)
      yield* quiet
    }),
  )

  it.effect("stays quiet about a thread whose author was a thread of the project, also once that is deleted", () =>
    Effect.gen(function* () {
      const owner = yield* seedBot
      const author = yield* startWorker(owner)
      yield* runWorker(author)
      expect((yield* Queue.take(delivered)).text).toContain(`@thread:${author}`)
      const helper = yield* startWorker(owner, { createdBy: threadAuthor(author) })
      yield* runWorker(helper)
      yield* quiet
      yield* Threads.use((threads) => threads.remove(author))
      yield* publish({ type: "thread.removed", id: author })
      yield* quiet
    }),
  )

  it.effect("a stopped conversation that was archived and reopened still waits for the user", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* stopConversation(owner.threadId)
      yield* threads.archive(owner.threadId)
      yield* threads.unarchive(owner.threadId)
      yield* runWorker(worker)
      yield* quiet
      yield* threads.update({ id: owner.threadId, status: "running" })
      yield* threads.update({ id: owner.threadId, status: "idle" })
      expect((yield* Queue.take(delivered)).text).toContain(`@thread:${worker}`)
    }),
  )

  it.effect("keeps a claimed report while the runner still holds the thread, then tells it", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const runner = yield* AgentRunner
      const sql = yield* SqlClient.SqlClient
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* threads.update({ id: owner.threadId, status: "running" })
      yield* runner.send(worker, "hold", [])
      const { lastStop } = yield* threads.update({ id: worker, status: "idle" })
      yield* sql`INSERT INTO worker_report ${sql.insert({
        threadId: worker,
        projectId: owner.projectId,
        authorId: owner.threadId,
        environmentId: null,
        stopSeq: lastStop!.seq,
        line: "claimed line",
        messageId: "bot-worker-held",
        sentAt: null,
      })}`
      yield* threads.update({ id: owner.threadId, status: "idle" })
      yield* quiet
      yield* Queue.offer(held, undefined)
      expect((yield* Queue.take(delivered)).text).toContain("claimed line")
      yield* quiet
    }),
  )

  it.effect("tells each conversation of a project about its own threads, and Stop on one holds only that one", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const first = yield* seedBot
      const { id: secondId } = yield* threads.create({
        projectId: first.projectId,
        title: "From Slack",
        provider: "claude",
        model: "claude-model",
      })
      const second = { projectId: first.projectId, threadId: secondId }
      const [ofFirst, ofSecond] = [yield* startWorker(first), yield* startWorker(second)]
      yield* runWorker(ofFirst)
      const wake = yield* Queue.take(delivered)
      expect(wake.threadId).toBe(first.threadId)
      yield* quiet

      yield* stopConversation(first.threadId)
      yield* runWorker(ofFirst)
      yield* runWorker(ofSecond)
      const other = yield* Queue.take(delivered)
      expect(other.threadId).toBe(secondId)
      expect(other.text).not.toContain(ofFirst)
      yield* quiet
    }),
  )

  it.effect.each([0, 1])("tells the other conversation when conversation %s cannot take its report", (failing) =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const runner = yield* AgentRunner
      const owner = yield* seedBot
      const { id: second } = yield* threads.create({
        projectId: owner.projectId,
        title: "Second",
        provider: "claude",
        model: "claude-model",
      })
      const chats = [owner.threadId, second]
      const workers = yield* Effect.forEach(chats, (threadId) => startWorker({ ...owner, threadId }))
      const { steerWhen } = runner
      const spy = vi
        .spyOn(runner, "steerWhen")
        .mockImplementation((input) =>
          input.threadId === chats[failing] ? Effect.die("cannot take it") : steerWhen(input),
        )
      yield* Effect.forEach(workers, (worker) => runWorker(worker))
      const told = yield* Queue.take(delivered)
      expect(told.threadId).toBe(chats[1 - failing])
      expect(told.text).toContain(`@thread:${workers[1 - failing]}`)
      yield* quiet
      yield* runWorker(workers[1 - failing]!)
      expect((yield* Queue.take(delivered)).threadId).toBe(chats[1 - failing])
      yield* quiet
      expect(spy.mock.calls.filter(([input]) => input.threadId === chats[failing])).toHaveLength(1)
      yield* threads.archive(workers[failing]!)
    }).pipe(Effect.ensuring(Effect.sync(() => vi.restoreAllMocks()))),
  )

  it.effect("a turn the agent opens by itself does not lift the user's Stop", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const owner = yield* seedBot
      const [ended, stopped] = [yield* startWorker(owner), yield* startWorker(owner)]
      yield* stopConversation(owner.threadId)
      yield* runWorker(ended)
      yield* threads.update({ id: owner.threadId, status: "running", startsItself: true })
      yield* threads.update({ id: owner.threadId, status: "idle" })
      yield* quiet
      yield* stopConversation(stopped)
      yield* threads.update({ id: stopped, status: "running", startsItself: true })
      yield* threads.update({ id: stopped, status: "idle" })
      yield* threads.update({ id: owner.threadId, status: "running" })
      yield* threads.update({ id: owner.threadId, status: "idle" })
      const { text } = yield* Queue.take(delivered)
      expect(text).toContain(ended)
      expect(text).not.toContain(stopped)
      yield* quiet
    }),
  )

  it.effect("says nothing about an archived thread, or one that works again before the conversation is free", () =>
    Effect.gen(function* () {
      const threads = yield* Threads
      const owner = yield* seedBot
      const [archived, again] = [yield* startWorker(owner), yield* startWorker(owner)]
      yield* threads.update({ id: owner.threadId, status: "running" })
      yield* runWorker(archived)
      yield* threads.archive(archived)
      yield* runWorker(again)
      yield* threads.update({ id: again, status: "running" })
      yield* threads.update({ id: owner.threadId, status: "idle" })
      yield* quiet
    }),
  )

  it.effect("tells once about a thread that goes on with a queued message", () =>
    Effect.gen(function* () {
      const runner = yield* AgentRunner
      const owner = yield* seedBot
      const worker = yield* startWorker(owner)
      yield* runner.send(worker, "First", [])
      yield* runner.queue(worker, "Second", [])
      const texts: Array<string> = []
      while (!texts.some((text) => text.includes("ended its turn"))) {
        const { threadId, text } = yield* Queue.take(delivered)
        texts.push(threadId === worker ? "worker" : text)
      }
      expect(texts.filter((text) => text === "worker")).toHaveLength(2)
      yield* quiet
    }),
  )
})

describe("ProjectWorkers across restarts", () => {
  const appOn = (database: string) =>
    makeTestAppLayer(database, { providers, events: recordedEvents }).pipe(Layer.provideMerge(installedAgents))
  type App = Layer.Success<ReturnType<typeof appOn>>
  const starts = () => {
    const database = join(mkdtempSync(join(base, "restart-")), "hinacode.sqlite")
    return <A, E>(run: Effect.Effect<A, E, App>) =>
      Effect.runPromise(run.pipe(Effect.provide(appOn(database))) as Effect.Effect<A, unknown>)
  }
  const setUp = (count: number) =>
    Effect.gen(function* () {
      const owner = yield* seedBot
      const workers = yield* Effect.forEach(Array.from({ length: count }), () => startWorker(owner))
      return { owner, workers }
    })
  const work = (ids: ReadonlyArray<string>) =>
    Effect.forEach(ids, (id) => Threads.use((threads) => threads.update({ id, status: "running" })))

  test("one restart that cuts three threads gives one message, once", async () => {
    const app = starts()
    const { owner, workers } = await app(setUp(3).pipe(Effect.tap(({ workers: ids }) => work(ids))))
    await app(
      Effect.gen(function* () {
        const { threadId, text } = yield* Queue.take(delivered)
        expect(threadId).toBe(owner.threadId)
        for (const id of workers) expect(text).toContain(`@thread:${id} "Add changelog" was interrupted by a restart.`)
        yield* quiet
      }),
    )
    await app(quiet)
  })

  test("a thread on which Stop was pressed before the crash is not reported", async () => {
    const app = starts()
    await app(
      Effect.gen(function* () {
        const { workers } = yield* setUp(1)
        yield* work(workers)
        yield* Threads.use((threads) => threads.askStop(workers[0]!, "user"))
      }),
    )
    await app(quiet)
  })

  test("an interrupted conversation waits for the user", async () => {
    const app = starts()
    const { owner } = await app(
      setUp(1).pipe(Effect.tap(({ owner: bot, workers }) => work([...workers, bot.threadId]))),
    )
    await app(
      Effect.gen(function* () {
        yield* quiet
        yield* Threads.use((threads) => threads.update({ id: owner.threadId, status: "running" }))
        yield* Threads.use((threads) => threads.update({ id: owner.threadId, status: "idle" }))
        expect((yield* Queue.take(delivered)).text).toContain("was interrupted by a restart")
      }),
    )
  })

  test("an archived project hears once when it is restored, also after a restart", async () => {
    const app = starts()
    const { owner, workers } = await app(
      Effect.gen(function* () {
        const seeded = yield* setUp(2)
        yield* Projects.use((projects) => projects.update({ id: seeded.owner.projectId, archived: true }))
        yield* runWorker(seeded.workers[0]!)
        yield* work([seeded.workers[1]!])
        yield* quiet
        return seeded
      }),
    )
    await app(
      Effect.gen(function* () {
        yield* quiet
        yield* Projects.use((projects) => projects.update({ id: owner.projectId, archived: false }))
        const { text } = yield* Queue.take(delivered)
        for (const id of workers) expect(text).toContain(`@thread:${id}`)
        yield* quiet
      }),
    )
  })

  const beforeProjectUnpause = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`ALTER TABLE project DROP COLUMN default_account`
    yield* sql`DROP TABLE remote_service`
    yield* botConnector
    yield* sql`ALTER TABLE routine DROP COLUMN webhook_filter`
    yield* sql`DROP TABLE routine_delivery`
    yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 81`
  })

  test("a project paused before the update stays quiet until the user writes, then hears once", async () => {
    const app = starts()
    const { owner, workers } = await app(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const seeded = yield* setUp(2)
        const id = seeded.owner.projectId
        yield* Projects.use((projects) => projects.update({ id, archived: true }))
        yield* Effect.forEach(seeded.workers, (worker) => runWorker(worker))
        yield* quiet
        const at = "2026-12-01T00:00:00.000Z"
        yield* sql`INSERT INTO routine ${sql.insert({
          id: "overdue",
          projectId: id,
          name: "Triage",
          enabled: 1,
          prompt: "Triage",
          provider: "claude",
          model: "",
          workspace: "local",
          schedule: JSON.stringify({ cron: "0 9 * * *", timezone: "UTC" }),
          nextRunAt: at,
          createdAt: at,
          updatedAt: at,
        })}`
        yield* sql`UPDATE project SET archived_at = NULL, paused = 1 WHERE id = ${id}`
        yield* beforeProjectUnpause
        return seeded
      }),
    )
    await app(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* quiet
        expect(yield* sql`SELECT paused FROM project WHERE id = ${owner.projectId}`).toEqual([{ paused: 0 }])
        expect(yield* sql`SELECT next_run_at FROM routine`).toEqual([{ nextRunAt: null }])

        yield* AgentRunner.use((runner) => runner.send(owner.threadId, "Go on", []))
        expect(yield* Queue.take(delivered)).toEqual({ threadId: owner.threadId, text: "Go on" })
        const { text } = yield* Queue.take(delivered)
        for (const id of workers) expect(text).toContain(`@thread:${id}`)
        yield* quiet
      }),
    )
    await app(quiet)
  })

  const pausedBefore = (put: (conversation: string) => Effect.Effect<unknown, unknown, App>) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const seeded = yield* setUp(1)
      const { projectId, threadId } = seeded.owner
      yield* Projects.use((projects) => projects.update({ id: projectId, archived: true }))
      yield* runWorker(seeded.workers[0]!)
      yield* put(threadId)
      yield* sql`UPDATE project SET archived_at = NULL, paused = 1 WHERE id = ${projectId}`
      yield* beforeProjectUnpause
      return { projectId, conversation: threadId, worker: seeded.workers[0]! }
    })
  const writesThenHears = (conversation: string, worker: string) =>
    Effect.gen(function* () {
      yield* AgentRunner.use((runner) => runner.send(conversation, "Go on", []))
      expect(yield* Queue.take(delivered)).toEqual({ threadId: conversation, text: "Go on" })
      const report = yield* Queue.take(delivered)
      expect(report).toEqual({ threadId: conversation, text: expect.stringContaining(`@thread:${worker}`) })
      yield* quiet
    })
  const conversationsOf = (projectId: string) =>
    Effect.map(
      Threads.use((threads) => threads.list),
      (all) => all.filter((thread) => thread.projectId === projectId),
    )

  test("a paused project with only archived conversations reopens the newest one and waits there", async () => {
    const app = starts()
    const { projectId, conversation, worker } = await app(
      pausedBefore((id) =>
        Effect.gen(function* () {
          const threads = yield* Threads
          const older = yield* threads.create({
            projectId: (yield* threads.get(id)).projectId,
            title: "Earlier",
            provider: "claude",
            model: "claude-model",
          })
          yield* (yield* SqlClient.SqlClient)`
            UPDATE thread SET status = 'archived', created_at = '2026-01-01T00:00:00.000Z' WHERE id = ${older.id}
          `
          yield* threads.archive(id)
        }),
      ),
    )
    await app(
      Effect.gen(function* () {
        yield* quiet
        const conversations = yield* conversationsOf(projectId)
        expect(conversations.map(({ id, status }) => [id === conversation, status]).toSorted()).toEqual([
          [false, "archived"],
          [true, "idle"],
        ])
        yield* writesThenHears(conversation, worker)
      }),
    )
    await app(quiet)
  })

  test("a paused project whose current conversation is an unused draft waits in that draft", async () => {
    const app = starts()
    const { projectId, conversation, worker } = await app(
      pausedBefore((id) =>
        Effect.gen(function* () {
          const threads = yield* Threads
          const { projectId: owner } = yield* threads.get(id)
          yield* threads.archive(id)
          yield* threads.draft({ projectId: owner, title: "Billing", provider: "claude", model: "claude-model" })
        }),
      ),
    )
    await app(
      Effect.gen(function* () {
        yield* quiet
        const conversations = yield* conversationsOf(projectId)
        expect(conversations.find(({ id }) => id === conversation)?.status).toBe("archived")
        const current = conversations.find(({ id }) => id !== conversation)!
        expect(current.status).toBe("idle")
        yield* writesThenHears(current.id, worker)
      }),
    )
    await app(quiet)
  })

  test("a crash after the claim sends it, and one after the message does not repeat it", async () => {
    const app = starts()
    const forgetSent = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`UPDATE worker_report SET sent_at = NULL`
    })
    const { owner, workers } = await app(
      Effect.gen(function* () {
        const seeded = yield* setUp(1)
        yield* runWorker(seeded.workers[0]!)
        yield* Queue.take(delivered)
        yield* Effect.sleep("300 millis")
        yield* forgetSent
        return seeded
      }),
    )
    await app(quiet)
    await app(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`UPDATE worker_report SET sent_at = NULL, message_id = 'bot-worker-claimed' WHERE thread_id = ${workers[0]!}`
      }),
    )
    await app(
      Effect.gen(function* () {
        expect(yield* Queue.take(delivered)).toMatchObject({ threadId: owner.threadId })
        yield* quiet
      }),
    )
  })

  test("the first start after the update says nothing about the past", async () => {
    const app = starts()
    await app(
      Effect.gen(function* () {
        const { workers } = yield* setUp(2)
        const sql = yield* SqlClient.SqlClient
        yield* sql`UPDATE thread SET last_stop = NULL WHERE id = ${workers[0]!}`
        yield* sql`UPDATE thread SET last_stop = '{"seq":5,"reason":"failed","askedBy":null}' WHERE id = ${workers[1]!}`
      }),
    )
    await app(quiet)
  })
})

describe("ProjectWorkers with another machine", () => {
  const machine = () => {
    const rows = new Map<string, Thread>()
    let status: "connected" | "offline" = "connected"
    let answer: Effect.Effect<unknown> = Effect.sync(() => ({
      result: status === "connected" ? [...rows.values()] : [],
    }))
    let push: Parameters<typeof Environments.Service.onPush>[0] = () => Effect.void
    const stub = {
      list: Effect.sync(() => ({ clouds: [{ id: "m1", name: "boat", status }] })),
      forward: () => Effect.suspend(() => answer),
      onPush: (listener: typeof push) => Effect.sync(() => void (push = listener)),
    } as unknown as typeof Environments.Service
    return {
      layer: Layer.succeed(Environments, stub),
      change: (thread: Thread) =>
        Effect.suspend(() => {
          rows.set(thread.id, thread)
          return status === "connected" ? push("m1", { type: "thread.updated", thread }) : Effect.void
        }),
      answersWith: (next: typeof answer) => Effect.sync(() => void (answer = next)),
      link: (next: typeof status) =>
        Effect.suspend(() => {
          status = next
          return push("m1", { type: "environment.status", id: "m1", status: next })
        }),
    }
  }
  const remoteWorker = (owner: { readonly projectId: string; readonly threadId: string }, id: string) =>
    Effect.gen(function* () {
      const base = yield* Threads.use((threads) => threads.get(owner.threadId))
      return {
        ...base,
        id,
        title: "Remote work",
        projectId: "folder-on-boat",
        ownerProjectId: owner.projectId,
        createdBy: threadAuthor(owner.threadId),
        status: "running",
      } satisfies Thread
    })
  const ended = (thread: Thread, reason: "finished" | "interrupted"): Thread => ({
    ...thread,
    status: reason === "interrupted" ? "interrupted" : "idle",
    lastStop: { seq: Date.parse("2099-01-01T00:00:00.000Z"), reason, askedBy: null },
  })
  const onBoat = <A, E>(
    run: (
      boat: ReturnType<typeof machine>,
    ) => Effect.Effect<A, E, Threads | Projects | AgentRunner | SqlClient.SqlClient>,
  ) => {
    const boat = machine()
    const app = makeTestAppLayer(join(mkdtempSync(join(base, "boat-")), "hinacode.sqlite"), {
      providers,
      events: recordedEvents,
      machines: boat.layer,
    }).pipe(Layer.provideMerge(installedAgents))
    return Effect.runPromise(run(boat).pipe(Effect.provide(app)) as Effect.Effect<A, unknown>)
  }

  test("a machine that goes away is not a stop, and its restart gives one message when it returns", () =>
    onBoat((boat) =>
      Effect.gen(function* () {
        const owner = yield* seedBot
        const workers = [yield* remoteWorker(owner, "r1"), yield* remoteWorker(owner, "r2")]
        yield* Effect.forEach(workers, boat.change)
        yield* boat.link("offline")
        yield* quiet

        yield* Effect.forEach(workers, (worker) => boat.change(ended(worker, "interrupted")))
        yield* quiet
        yield* boat.link("connected")
        const { text } = yield* Queue.take(delivered)
        for (const id of ["r1", "r2"])
          expect(text).toContain(`@thread:${id} "Remote work" (on boat) was interrupted by a restart.`)
        yield* quiet

        yield* boat.link("offline")
        yield* boat.link("connected")
        yield* quiet
      }),
    ))

  test("stays quiet about a thread that another thread on that machine started", () =>
    onBoat((boat) =>
      Effect.gen(function* () {
        const owner = yield* seedBot
        const author = yield* remoteWorker(owner, "r1")
        const helper = { ...(yield* remoteWorker(owner, "r2")), createdBy: threadAuthor("r1") }
        yield* boat.change(author)
        yield* boat.change(ended(helper, "finished"))
        yield* quiet
      }),
    ))

  test("a stop claimed before its machine went away is still told", () =>
    onBoat((boat) =>
      Effect.gen(function* () {
        const owner = yield* seedBot
        const sql = yield* SqlClient.SqlClient
        yield* boat.link("offline")
        yield* sql`INSERT INTO worker_report ${sql.insert({
          threadId: "r1",
          projectId: owner.projectId,
          authorId: owner.threadId,
          environmentId: "m1",
          stopSeq: 5,
          line: '[HinaCode] @thread:r1 "Remote work" (on boat) failed.',
          messageId: "bot-worker-claimed",
          sentAt: null,
        })}`
        yield* Threads.use((threads) => threads.update({ id: owner.threadId, status: "running" }))
        yield* Threads.use((threads) => threads.update({ id: owner.threadId, status: "idle" }))
        expect((yield* Queue.take(delivered)).text).toContain('"Remote work" (on boat) failed.')
      }),
    ))

  test.each([
    { name: "is told when its machine does not answer", answer: { error: "timed out" }, isTold: true },
    { name: "is dropped when its machine answers without the thread", answer: { result: [] }, isTold: false },
  ])("a claimed stop $name", ({ answer, isTold }) =>
    onBoat((boat) =>
      Effect.gen(function* () {
        const owner = yield* seedBot
        const sql = yield* SqlClient.SqlClient
        yield* Threads.use((threads) => threads.update({ id: owner.threadId, status: "running" }))
        yield* boat.answersWith(Effect.succeed(answer))
        yield* boat.link("connected")
        yield* sql`INSERT INTO worker_report ${sql.insert({
          threadId: "r1",
          projectId: owner.projectId,
          authorId: owner.threadId,
          environmentId: "m1",
          stopSeq: 5,
          line: "claimed line",
          messageId: "bot-worker-claimed",
          sentAt: null,
        })}`
        yield* Threads.use((threads) => threads.update({ id: owner.threadId, status: "idle" }))
        if (isTold) expect((yield* Queue.take(delivered)).text).toContain("claimed line")
        yield* quiet
      }),
    ),
  )

  test("an older machine's thread that keeps waiting is told once, until it works again", () =>
    onBoat((boat) =>
      Effect.gen(function* () {
        const owner = yield* seedBot
        const { lastStop: _none, ...older } = yield* remoteWorker(owner, "r1")
        const waits = (updatedAt: string): Thread => ({ ...older, status: "awaiting_approval", updatedAt })
        yield* boat.change(waits("2099-01-01T00:00:00.000Z"))
        expect((yield* Queue.take(delivered)).text).toContain("waits for an approval")
        yield* boat.change(waits("2099-01-01T00:00:01.000Z"))
        yield* boat.link("connected")
        yield* quiet
        yield* boat.change({ ...older, status: "running" })
        yield* boat.change(waits("2099-01-01T00:00:02.000Z"))
        expect((yield* Queue.take(delivered)).text).toContain("waits for an approval")
      }),
    ))

  test("a list read before a stop does not hide the stop that was pushed meanwhile", () =>
    onBoat((boat) =>
      Effect.gen(function* () {
        const owner = yield* seedBot
        const worker = yield* remoteWorker(owner, "r1")
        yield* boat.change(worker)
        yield* Threads.use((threads) => threads.update({ id: owner.threadId, status: "running" }))
        const reading = yield* Deferred.make<void>()
        const release = yield* Deferred.make<void>()
        yield* boat.answersWith(
          Effect.andThen(
            Deferred.succeed(reading, undefined),
            Effect.as(Deferred.await(release), { result: [worker] }),
          ),
        )
        const linking = yield* Effect.forkChild(boat.link("connected"))
        yield* Deferred.await(reading)
        yield* boat.change(ended(worker, "finished"))
        yield* Deferred.succeed(release, undefined)
        yield* Fiber.join(linking)
        yield* Threads.use((threads) => threads.update({ id: owner.threadId, status: "idle" }))
        expect((yield* Queue.take(delivered)).text).toContain("ended its turn")
      }),
    ))
})

test("every line of a report is one that the windows and phones read", () => {
  const stops = ["finished", "failed", "interrupted", "waiting", "limited"] as const
  const title = 'Say "hi" (on time).\nTwice'
  const report = stops.flatMap((stop) => [
    reportLine({ id: `t-${stop}`, title }, stop, undefined),
    reportLine({ id: `t-${stop}`, title }, stop, "box (old)"),
  ])
  expect(parseCoordinatorEvent("bot-worker-1", report.join("\n"))).toMatchObject({
    kind: "workers",
    workers: stops.flatMap((stop) => [
      { threadId: `t-${stop}`, title, machine: null, stop },
      { threadId: `t-${stop}`, title, machine: "box (old)", stop },
    ]),
  })
})

describe("stopToReport", () => {
  const at = "2026-12-25T10:00:00.000Z"
  const older = { status: "idle", settledAt: null, turnEndedAt: at, updatedAt: at } as Thread
  const seq = Date.parse(at)
  test.each<readonly [string, Partial<Thread>, ReturnType<typeof stopToReport>]>([
    ["an older machine's idle thread", {}, { seq, reason: "finished" }],
    ["one that never ran", { turnEndedAt: null }, null],
    ["one that waits", { status: "awaiting_approval" }, { seq, reason: "waiting" }],
    ["one that was cut", { status: "interrupted" }, { seq, reason: "interrupted" }],
    ["one still running", { status: "running" }, null],
    ["a row from before the update", { lastStop: null }, null],
    [
      "one that failed and was settled",
      { settledAt: at, lastStop: { seq: 9, reason: "failed", askedBy: null } },
      { seq: 9, reason: "failed" },
    ],
    [
      "an interrupted one that was put away",
      { status: "interrupted", settledAt: at, lastStop: { seq: 9, reason: "interrupted", askedBy: null } },
      null,
    ],
    ["one the user stopped", { lastStop: { seq: 9, reason: "stopped", askedBy: "user" } }, null],
  ])("%s", (_, fields, expected) => {
    expect(stopToReport({ ...older, ...fields } as Thread)).toEqual(expected)
  })
})

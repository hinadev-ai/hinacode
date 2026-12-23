import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, expect, layer } from "@effect/vitest"
import { Deferred, Effect, Fiber, Layer, Queue, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { type AgentEvent, unlistedModel } from "../../shared/agent.ts"
import type { PushEvent } from "../../shared/contract.ts"
import type { BotItem } from "../../shared/domain.ts"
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
import { BotItems } from "./BotItems.ts"
import { Events, PushBroadcast, WindowPush } from "./Events.ts"
import { Projects } from "./Projects.ts"
import { Settle } from "./Settle.ts"
import { Threads } from "./Threads.ts"

const base = mkdtempSync(join(tmpdir(), "kk-bot-items-"))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const delivered = Effect.runSync(Queue.unbounded<{ readonly threadId: string; readonly text: string }>())
const receive = (threadId: string, text: string) => Queue.offer(delivered, { threadId, text }).pipe(Effect.asVoid)

const pushes: Array<typeof PushEvent.Type> = []
let onNextPush: Effect.Effect<void> = Effect.void
const publish = (event: typeof PushEvent.Type) =>
  Effect.suspend(() => {
    pushes.push(event)
    const next = onNextPush
    onNextPush = Effect.void
    return next
  })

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
  respondQuestion: () => Effect.void,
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

const recordedEvents = Layer.mergeAll(
  Layer.succeed(Events, Events.of({ publish })),
  Layer.succeed(WindowPush, WindowPush.of({ send: () => Effect.void })),
  Layer.succeed(PushBroadcast, PushBroadcast.of({ subscribe: () => Effect.void })),
)

const seedBot = Effect.suspend(() => seedThread({ rootPath: mkdtempSync(join(base, "bot-")), kind: "bot" }))

layer(makeTestAppLayer(join(base, "hinacode.sqlite"), { providers, events: recordedEvents }), {
  excludeTestServices: true,
})("BotItems", (it) => {
  it.effect("numbers items per bot from 1 and records the calling thread", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const first = yield* seedBot
      const second = yield* seedBot

      const one = yield* items.save({ projectId: first.projectId, threadId: first.threadId, title: "Fix login" })
      const two = yield* items.save({ projectId: first.projectId, threadId: first.threadId, title: "Ship docs" })
      const other = yield* items.save({ projectId: second.projectId, threadId: second.threadId, title: "Triage" })

      expect([one.number, two.number, other.number]).toStrictEqual([1, 2, 1])
      expect(one).toMatchObject({ threadId: first.threadId, status: "in_progress", note: null, ask: null })
      expect(pushes).toContainEqual({ type: "bot.items.changed", projectId: first.projectId })
    }),
  )

  it.effect("a question sets Needs you, and any other status clears it", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const { projectId, threadId } = yield* seedBot
      const { number } = yield* items.save({ projectId, threadId, title: "Pick a database" })

      const asked = yield* items.save({
        projectId,
        threadId,
        number,
        question: "Postgres or SQLite?",
        options: ["Postgres", "SQLite"],
      })
      expect(asked).toMatchObject({
        status: "needs_you",
        ask: { question: "Postgres or SQLite?", options: ["Postgres", "SQLite"] },
      })

      const waiting = yield* items.save({ projectId, threadId, number, status: "waiting", note: "CI on #12" })
      expect(waiting).toMatchObject({ status: "waiting", note: "CI on #12", ask: null })

      const refused = yield* Effect.flip(items.save({ projectId, threadId, number, status: "needs_you" }))
      expect(refused._tag).toBe("BotItemError")

      const done = yield* items.save({ projectId, threadId, number, status: "done" })
      expect(yield* items.list(projectId)).toStrictEqual([])
      expect(yield* items.list(projectId, { all: true })).toStrictEqual([done])
    }),
  )

  it.effect("an answer resumes the item and reaches the bot's chat", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const { projectId, threadId } = yield* seedBot
      const { number } = yield* items.save({
        projectId,
        threadId,
        title: "Pick a database",
        question: "Postgres or SQLite?",
        options: ["Postgres", "SQLite"],
      })

      const answered = yield* items.answer({ projectId, number, question: "Postgres or SQLite?", text: "SQLite" })

      expect(answered).toMatchObject({ status: "in_progress", ask: null })
      expect(yield* Queue.take(delivered)).toStrictEqual({
        threadId,
        text: `[HinaCode] Your owner answered item #${number} "Pick a database".\nQuestion: Postgres or SQLite?\nAnswer: SQLite`,
      })
      const again = yield* Effect.flip(
        items.answer({ projectId, number, question: "Postgres or SQLite?", text: "Postgres" }),
      )
      expect(again._tag).toBe("BotItemError")
    }),
  )

  it.effect("an answer goes to the chat that asked, not the one that created the item", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const { projectId, threadId: creator } = yield* seedBot
      const { threadId: asker } = yield* seedThread({ rootPath: "/unused", projectId })
      const { number } = yield* items.save({ projectId, threadId: creator, title: "Pick a host" })

      const asked = yield* items.save({ projectId, threadId: asker, number, question: "Fly or Render?" })
      yield* items.answer({ projectId, number, question: "Fly or Render?", text: "Fly" })

      expect(asked.threadId).toBe(asker)
      expect((yield* Queue.take(delivered)).threadId).toBe(asker)
    }),
  )

  it.effect("an answer opens a fresh chat after a reset", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const sql = yield* SqlClient.SqlClient
      const { projectId, threadId } = yield* seedBot
      const { number } = yield* items.save({ projectId, threadId, title: "Rename", question: "Which name?" })
      yield* sql`UPDATE thread SET status = 'archived' WHERE id = ${threadId}`

      const answered = yield* items.answer({ projectId, number, question: "Which name?", text: "Orca" })

      const received = yield* Queue.take(delivered)
      expect(received.text).toContain("Answer: Orca")
      expect(received.threadId).not.toBe(threadId)
      expect(answered.threadId).toBe(received.threadId)
      expect((yield* (yield* Threads).get(received.threadId)).projectId).toBe(projectId)
    }),
  )

  it.effect("a reset keeps the new chat out of Settled while the question is open, and the answer reaches it", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const sql = yield* SqlClient.SqlClient
      const { projectId, threadId } = yield* seedBot
      const { number } = yield* items.save({ projectId, threadId, title: "Rename", question: "Which name?" })
      yield* sql`UPDATE thread SET status = 'archived' WHERE id = ${threadId}`
      const { threadId: current } = yield* seedThread({ rootPath: "/unused", projectId })
      yield* sql`UPDATE thread SET updated_at = ${"2020-01-01T00:00:00.000Z"} WHERE id = ${current}`

      yield* Settle.use((settle) => settle.sweep)
      expect((yield* (yield* Threads).get(current)).settledAt).toBeNull()

      yield* items.answer({ projectId, number, question: "Which name?", text: "Orca" })
      expect((yield* Queue.take(delivered)).threadId).toBe(current)
    }),
  )

  it.effect("an answer to a question the bot has since replaced is refused", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const { projectId, threadId } = yield* seedBot
      const { number } = yield* items.save({ projectId, threadId, title: "Pick a region", question: "EU or US?" })
      yield* items.save({ projectId, threadId, number, question: "Frankfurt or Paris?" })

      const stale = yield* Effect.flip(items.answer({ projectId, number, question: "EU or US?", text: "EU" }))

      expect(stale._tag).toBe("BotItemError")
      expect((yield* items.list(projectId))[0]?.ask?.question).toBe("Frankfurt or Paris?")
      expect(yield* Queue.size(delivered)).toBe(0)
    }),
  )

  it.effect("a second answer while the first is on its way is refused", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const sql = yield* SqlClient.SqlClient
      const { projectId, threadId } = yield* seedBot
      const { number } = yield* items.save({ projectId, threadId, title: "Pick a color", question: "Red or blue?" })
      yield* sql`DELETE FROM thread WHERE id = ${threadId}`
      const second = yield* Deferred.make<Fiber.Fiber<BotItem, unknown>>()
      onNextPush = items.answer({ projectId, number, question: "Red or blue?", text: "Blue" }).pipe(
        Effect.forkDetach,
        Effect.flatMap((fiber) => Deferred.succeed(second, fiber)),
        Effect.andThen(Effect.sleep("50 millis")),
      )

      yield* items.answer({ projectId, number, question: "Red or blue?", text: "Red" })
      const refused = yield* Effect.flip(Fiber.join(yield* Deferred.await(second)))

      expect(refused).toMatchObject({ _tag: "BotItemError" })
      expect((yield* Queue.take(delivered)).text).toContain("Answer: Red")
      expect(yield* Queue.size(delivered)).toBe(0)
    }),
  )

  it.effect("an answer that reached the chat is not sent again when its question is still open", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const sql = yield* SqlClient.SqlClient
      const { projectId, threadId } = yield* seedBot
      const asked = yield* items.save({ projectId, threadId, title: "Pick a name", question: "Orca or Hina?" })
      const { number } = asked
      yield* items.answer({ projectId, number, question: "Orca or Hina?", text: "Orca" })
      yield* Queue.take(delivered)
      yield* sql`UPDATE bot_item SET status = 'needs_you', question = ${"Orca or Hina?"}, updated_at = ${asked.updatedAt} WHERE id = ${asked.id}`

      const retried = yield* items.answer({ projectId, number, question: "Orca or Hina?", text: "Orca" })

      expect(retried).toMatchObject({ status: "in_progress", ask: null })
      expect(yield* Queue.size(delivered)).toBe(0)
    }),
  )

  it.effect("an answer sent to a new chat keeps a question the bot asked meanwhile", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const sql = yield* SqlClient.SqlClient
      const { projectId, threadId } = yield* seedBot
      const { number } = yield* items.save({ projectId, threadId, title: "Launch", question: "Today or Monday?" })
      yield* sql`DELETE FROM thread WHERE id = ${threadId}`
      const { threadId: other } = yield* seedThread({ rootPath: "/unused", projectId })
      onNextPush = items
        .save({ projectId, threadId: other, number, question: "Morning or evening?" })
        .pipe(Effect.orDie, Effect.asVoid)

      yield* items.answer({ projectId, number, question: "Today or Monday?", text: "Monday" })
      yield* Queue.take(delivered)

      expect((yield* items.list(projectId))[0]).toMatchObject({
        status: "needs_you",
        threadId: other,
        ask: { question: "Morning or evening?" },
      })
    }),
  )

  it.effect("deleting the target thread or its project clears the link and leaves the item editable", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const { projectId, threadId } = yield* seedBot
      const worker = () => seedThread({ rootPath: mkdtempSync(join(base, "repo-")) })
      const [first, second] = [yield* worker(), yield* worker()]
      const link = (targetThreadId: string) => items.save({ projectId, threadId, title: "Work", targetThreadId })
      const [byThread, byProject] = [yield* link(first.threadId), yield* link(second.threadId)]
      yield* Threads.use((threads) => threads.remove(first.threadId))
      yield* Projects.use((projects) => projects.remove(second.projectId))
      for (const { number } of [byThread, byProject])
        expect(yield* items.save({ projectId, threadId, number, status: "done" })).toMatchObject({
          status: "done",
          targetThreadId: null,
        })
    }),
  )

  it.effect("links a target thread and persists plan steps on a bot item", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const { projectId, threadId } = yield* seedBot
      const { threadId: worker } = yield* seedThread({ rootPath: mkdtempSync(join(base, "repo-")) })

      const saved = yield* items.save({
        projectId,
        threadId,
        title: "Roll out conductor",
        targetThreadId: worker,
        steps: [
          { text: "Audit stuck threads", status: "completed" },
          { text: "Switch quota-limited accounts", status: "in_progress" },
          { text: "   ", status: "pending" },
        ],
      })
      expect(saved).toMatchObject({
        targetThreadId: worker,
        steps: [
          { text: "Audit stuck threads", status: "completed" },
          { text: "Switch quota-limited accounts", status: "in_progress" },
        ],
      })

      const kept = yield* items.save({ projectId, threadId, number: saved.number, note: "Checking limits" })
      expect(kept.targetThreadId).toBe(worker)
      expect(kept.steps).toHaveLength(2)

      const sql = yield* SqlClient.SqlClient
      yield* sql`UPDATE bot_item SET target_thread_id = ${"on-a-sleeping-machine"} WHERE id = ${saved.id}`
      const unreachable = yield* items.save({ projectId, threadId, number: saved.number, status: "done" })
      expect(unreachable).toMatchObject({ status: "done", targetThreadId: "on-a-sleeping-machine" })

      const cleared = yield* items.save({
        projectId,
        threadId,
        number: saved.number,
        targetThreadId: null,
        steps: [],
      })
      expect(cleared.targetThreadId).toBeNull()
      expect(cleared.steps).toStrictEqual([])

      const missing = yield* Effect.flip(
        items.save({ projectId, threadId, title: "Bad link", targetThreadId: "thread-missing" }),
      )
      expect(missing._tag).toBe("BotItemError")
    }),
  )

  const settled = Effect.sleep("150 millis")
  const runWorker = (worker: string, stop: "idle" | "awaiting_approval" | "limited" = "idle") =>
    Effect.gen(function* () {
      const threads = yield* Threads
      yield* threads.update({ id: worker, status: "running" })
      yield* Effect.sleep("5 millis")
      yield* threads.update({ id: worker, status: stop })
    })

  it.effect("tells the bot when the thread an open item tracks stops", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const { projectId, threadId } = yield* seedBot
      const { threadId: worker } = yield* seedThread({ rootPath: mkdtempSync(join(base, "repo-")) })
      const { number } = yield* items.save({ projectId, threadId, title: "Add changelog", targetThreadId: worker })

      for (const [stop, says] of [
        ["idle", "ended its turn"],
        ["awaiting_approval", "waits for an approval or an answer"],
        ["limited", "hit its usage limit"],
      ] as const) {
        yield* runWorker(worker, stop)
        const wake = yield* Queue.take(delivered)
        expect(wake.threadId).toBe(threadId)
        expect(
          wake.text.endsWith(
            `[HinaCode] @thread:${worker}, linked to item #${number} "Add changelog", ${says}. Read it, then update the item.`,
          ),
        ).toBe(true)
      }
    }),
  )

  it.effect("stays quiet about threads no open item tracks, and about stops the bot already recorded", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const sql = yield* SqlClient.SqlClient
      const { projectId, threadId } = yield* seedBot
      const { threadId: worker } = yield* seedThread({ rootPath: mkdtempSync(join(base, "repo-")) })
      yield* runWorker(worker)

      const item = yield* items.save({ projectId, threadId, title: "Add changelog", targetThreadId: worker })
      yield* sql`UPDATE bot_item SET updated_at = ${"2999-01-01T00:00:00.000Z"} WHERE id = ${item.id}`
      yield* runWorker(worker)

      yield* items.save({ projectId, threadId, number: item.number, status: "done" })
      yield* runWorker(worker)

      yield* settled
      expect(yield* Queue.size(delivered)).toBe(0)
    }),
  )
})

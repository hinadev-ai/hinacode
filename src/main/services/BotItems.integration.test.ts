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
import type { AgentProvider } from "../agents/provider.ts"
import { seedThread } from "../db/testing.ts"
import { makeTestAppLayer } from "../testing.ts"
import { BotItems } from "./BotItems.ts"
import { Events, PushBroadcast, WindowPush } from "./Events.ts"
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
)

const recordedEvents = Layer.mergeAll(
  Layer.succeed(Events, Events.of({ publish })),
  Layer.succeed(WindowPush, WindowPush.of({ send: () => Effect.void })),
  Layer.succeed(PushBroadcast, PushBroadcast.of({ subscribe: () => Effect.void })),
)

const seedBot = Effect.suspend(() => seedThread({ rootPath: mkdtempSync(join(base, "bot-")), kind: "bot" }))

const seedWorker = (createdBy: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const { threadId } = yield* seedThread({ rootPath: mkdtempSync(join(base, "repo-")) })
    yield* sql`UPDATE thread SET created_by = ${`thread:${createdBy}`} WHERE id = ${threadId}`
    return threadId
  })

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

  it.effect("links each worker the bot started once, and lists them oldest first", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const { projectId, threadId } = yield* seedBot
      const { threadId: otherChat } = yield* seedThread({ rootPath: "/unused", projectId })
      const first = yield* seedWorker(threadId)
      const second = yield* seedWorker(otherChat)
      const { number } = yield* items.save({ projectId, threadId, title: "Fix login", workers: [first] })
      pushes.length = 0

      const saved = yield* items.save({ projectId, threadId, number, workers: [second, first] })

      expect(saved.workers).toStrictEqual([first, second])
      expect((yield* items.list(projectId))[0]?.workers).toStrictEqual([first, second])
      expect(pushes).toContainEqual({ type: "bot.items.changed", projectId })
    }),
  )

  it.effect("refuses to link a thread this bot did not start", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const { projectId, threadId } = yield* seedBot
      const other = yield* seedBot
      const theirs = yield* seedWorker(other.threadId)
      const { threadId: unrelated } = yield* seedThread({ rootPath: mkdtempSync(join(base, "repo-")) })
      const { number } = yield* items.save({ projectId, threadId, title: "Fix login" })

      for (const worker of [theirs, unrelated, "missing"]) {
        const refused = yield* Effect.flip(items.save({ projectId, threadId, number, workers: [worker] }))
        expect(refused).toMatchObject({ _tag: "BotItemError", message: expect.stringContaining(worker) })
      }
      expect((yield* items.list(projectId))[0]?.workers).toStrictEqual([])
    }),
  )

  it.effect("deleting a worker thread drops its link", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const sql = yield* SqlClient.SqlClient
      const { projectId, threadId } = yield* seedBot
      const worker = yield* seedWorker(threadId)
      yield* items.save({ projectId, threadId, title: "Fix login", workers: [worker] })

      yield* sql`DELETE FROM thread WHERE id = ${worker}`

      expect((yield* items.list(projectId))[0]?.workers).toStrictEqual([])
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

  it.effect("an answer resumes the item and reaches the thread that asked", () =>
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

  it.effect("an answer goes to a new chat in the bot when the thread that asked is gone", () =>
    Effect.gen(function* () {
      const items = yield* BotItems
      const sql = yield* SqlClient.SqlClient
      const { projectId, threadId } = yield* seedBot
      const { number } = yield* items.save({ projectId, threadId, title: "Rename", question: "Which name?" })
      yield* sql`DELETE FROM thread WHERE id = ${threadId}`

      const answered = yield* items.answer({ projectId, number, question: "Which name?", text: "Orca" })

      const received = yield* Queue.take(delivered)
      expect(received.text).toContain("Answer: Orca")
      expect(received.threadId).not.toBe(threadId)
      expect(answered.threadId).toBe(received.threadId)
      expect((yield* (yield* Threads).get(received.threadId)).projectId).toBe(projectId)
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
})

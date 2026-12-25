import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, expect, it as vitest, layer, vi } from "@effect/vitest"
import { Deferred, Effect, Fiber, Layer, Schedule, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { type AgentEvent, unlistedModel } from "../../shared/agent.ts"
import type { RpcRequest } from "../../shared/contract.ts"
import { seenOf } from "../../shared/outbox.ts"
import { AntigravityProvider } from "../agents/antigravity/index.ts"
import { ClaudeProvider } from "../agents/claude/index.ts"
import { CodexProvider } from "../agents/codex/index.ts"
import { GrokProvider } from "../agents/grok/index.ts"
import { MagpieProvider } from "../agents/magpie/index.ts"
import { MuseProvider } from "../agents/muse/index.ts"
import { OpencodeProvider } from "../agents/opencode/index.ts"
import { PiProvider } from "../agents/pi/index.ts"
import type { AgentProvider } from "../agents/provider.ts"
import { SakanaProvider } from "../agents/sakana/index.ts"
import { seedThread } from "../db/testing.ts"
import { dispatch } from "../rpc.ts"
import { makeTestAppLayer } from "../testing.ts"
import { AgentRunner } from "./AgentRunner.ts"
import { Attachments } from "./Attachments.ts"
import { Events, PushBroadcast, WindowPush } from "./Events.ts"
import { Messages } from "./Messages.ts"
import { Placement } from "./sandboxes/Placement.ts"
import { Threads } from "./Threads.ts"

const base = mkdtempSync(join(tmpdir(), "kk-deliveries-"))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const KEEP_WORKING = "Keep working until I stop you."

const provider = (id: AgentProvider["id"]): AgentProvider => ({
  id,
  listModels: Effect.succeed([unlistedModel(`${id}-model`, id)]),
  account: () => Effect.succeed({ type: "signedOut" }),
  planLimits: () => Effect.succeed(null),
  usage: () => Effect.succeed(null),
  listCommands: () => Effect.succeed([]),
  runTurn: (input) =>
    input.prompt === KEEP_WORKING ? Stream.never : Stream.succeed<AgentEvent>({ type: "turn_completed" }),
  steer: () => Effect.succeed(true),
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

const quietEvents = Layer.mergeAll(
  Layer.succeed(Events, Events.of({ publish: () => Effect.void })),
  Layer.succeed(WindowPush, WindowPush.of({ send: () => Effect.void })),
  Layer.succeed(PushBroadcast, PushBroadcast.of({ subscribe: () => Effect.void })),
)

const appAt = (database: string) => makeTestAppLayer(database, { providers, events: quietEvents })

const newThread = Effect.suspend(() => seedThread({ rootPath: mkdtempSync(join(base, "project-")) })).pipe(
  Effect.map(({ threadId }) => threadId),
)

const deliver = (
  message: Pick<RpcRequest<"threads.deliver">, "id" | "threadId" | "text"> & Partial<RpcRequest<"threads.deliver">>,
) =>
  dispatch(
    {
      method: "threads.deliver",
      payload: { attachments: [], files: [], steer: false, seen: null, reopen: false, access: "full", ...message },
    },
    null,
  ).pipe(Effect.map((envelope) => ("error" in envelope ? envelope.error.tag : "accepted")))

const untilIdle = (threadId: string) =>
  AgentRunner.use((runner) =>
    runner.isBusy(threadId).pipe(Effect.repeat({ until: (busy) => !busy, schedule: Schedule.spaced("10 millis") })),
  )

const prompts = (threadId: string) =>
  Messages.use((messages) => messages.list(threadId)).pipe(
    Effect.map((list) =>
      list
        .filter(({ role }) => role === "user")
        .map(({ parts }) => parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")),
    ),
  )

layer(appAt(join(base, "hinacode.sqlite")), { excludeTestServices: true })("threads.deliver", (it) => {
  it.effect("accepts a message once, however often it arrives and however close together", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      const message = { id: "once-1", threadId, text: "Add a test" }
      const answers = yield* Effect.all([deliver(message), deliver(message)], { concurrency: "unbounded" })
      yield* untilIdle(threadId)
      expect([...answers, yield* deliver(message)]).toEqual(["accepted", "accepted", "accepted"])
      yield* untilIdle(threadId)
      expect(yield* prompts(threadId)).toEqual(["Add a test"])
    }),
  )

  it.effect("warns about low memory before the first turn only", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      const availableBytes = 3 * 1024 ** 3
      const spy = vi.spyOn(yield* Placement, "lowMemoryAtSend").mockReturnValue(Effect.succeed(availableBytes))
      yield* Effect.gen(function* () {
        yield* deliver({ id: "memory-1", threadId, text: "First" })
        yield* untilIdle(threadId)
        yield* deliver({ id: "memory-2", threadId, text: "Second" })
        yield* untilIdle(threadId)
      }).pipe(Effect.ensuring(Effect.sync(() => spy.mockRestore())))
      const parts = (yield* Messages.use((messages) => messages.list(threadId))).flatMap((message) => message.parts)
      expect(parts.flatMap((part) => (part.type === "text" && part.lowMemory ? [part.lowMemory] : []))).toEqual([
        { availableBytes },
      ])
    }),
  )

  it.effect("does not bring back a queued message that was removed after it arrived", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      yield* deliver({ id: "busy-1", threadId, text: KEEP_WORKING })
      yield* deliver({ id: "busy-2", threadId, text: "Then this" })
      expect((yield* Threads.use((threads) => threads.get(threadId))).queue.map(({ id }) => id)).toEqual(["busy-2"])
      yield* AgentRunner.use((runner) => runner.unqueue(threadId, "busy-2"))
      expect(yield* deliver({ id: "busy-2", threadId, text: "Then this" })).toBe("accepted")
      expect((yield* Threads.use((threads) => threads.get(threadId))).queue).toEqual([])
    }),
  )

  it.effect("steers or queues into a running turn as the message asks", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      yield* deliver({ id: "turn-1", threadId, text: KEEP_WORKING })
      yield* deliver({ id: "turn-2", threadId, text: "Steer this", steer: true })
      yield* deliver({ id: "turn-3", threadId, text: "Queue this" })
      expect(yield* prompts(threadId)).toEqual([KEEP_WORKING, "Steer this"])
      expect((yield* Threads.use((threads) => threads.get(threadId))).queue.map(({ text }) => text)).toEqual([
        "Queue this",
      ])
    }),
  )

  it.effect("refuses an archived thread until the developer sends anyway", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      yield* Threads.use((threads) => threads.archive(threadId))
      const message = { id: "archived-1", threadId, text: "Still there?" }
      expect(yield* deliver(message)).toBe("ThreadArchivedError")
      expect((yield* Threads.use((threads) => threads.get(threadId))).status).toBe("archived")
      expect(yield* deliver({ ...message, reopen: true })).toBe("accepted")
      yield* untilIdle(threadId)
      expect(yield* prompts(threadId)).toEqual(["Still there?"])
    }),
  )

  it.effect("refuses a thread whose conversation was cleared after the message was written", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      yield* deliver({ id: "reset-1", threadId, text: "First" })
      yield* untilIdle(threadId)
      const seen = (yield* Threads.use((threads) => threads.get(threadId))).turnEndedAt
      expect(seen).not.toBeNull()
      expect(yield* deliver({ id: "reset-2", threadId, text: "Second", seen })).toBe("accepted")
      yield* untilIdle(threadId)

      const sql = yield* SqlClient.SqlClient
      yield* sql`DELETE FROM message WHERE thread_id = ${threadId}`
      const late = { id: "reset-3", threadId, text: "About the old conversation", seen }
      expect(yield* deliver(late)).toBe("ThreadResetError")
      yield* deliver({ id: "reset-4", threadId, text: "New conversation" })
      yield* untilIdle(threadId)
      expect(yield* deliver(late)).toBe("ThreadResetError")
      expect(yield* prompts(threadId)).toEqual(["New conversation"])
    }),
  )

  it.effect("accepts the edited first prompt after the thread was rewound to it", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      yield* deliver({ id: "rewind-1", threadId, text: "First" })
      yield* untilIdle(threadId)
      const before = yield* Threads.use((threads) => threads.get(threadId))
      const firstReply = (yield* Messages.use((messages) => messages.list(threadId))).at(-1)
      expect(firstReply?.completedAt).toEqual(expect.any(String))
      yield* deliver({ id: "rewind-2", threadId, text: "Second", seen: seenOf(before) })
      yield* untilIdle(threadId)

      const rewind = (messageId: string) =>
        AgentRunner.use((runner) => runner.rewind({ threadId, messageId, files: "keep" }))
      expect((yield* rewind("rewind-2")).thread.turnEndedAt).toBe(firstReply?.completedAt)
      const { thread } = yield* rewind("rewind-1")
      expect(thread.turnEndedAt).toBeNull()
      expect((yield* Threads.use((threads) => threads.get(threadId))).turnEndedAt).toBeNull()
      expect(yield* deliver({ id: "rewind-3", threadId, text: "First, edited", seen: seenOf(thread) })).toBe("accepted")
      yield* untilIdle(threadId)
      expect(yield* prompts(threadId)).toEqual(["First, edited"])
    }),
  )

  it.effect("refuses messages for the old conversation that arrive while a reset runs", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      yield* deliver({ id: "resetting-1", threadId, text: KEEP_WORKING })
      const seen = seenOf(yield* Threads.use((threads) => threads.get(threadId)))
      expect(seen).not.toBeNull()
      const reset = yield* Effect.forkChild(AgentRunner.use((runner) => runner.reset(threadId)))
      yield* Effect.sleep("200 millis")
      const late = [
        { id: "resetting-2", threadId, text: "Steer the old one", steer: true, seen },
        { id: "resetting-3", threadId, text: "Queue in the old one", seen },
      ]
      expect(yield* Effect.all(late.map(deliver), { concurrency: "unbounded" })).toEqual([
        "ThreadResetError",
        "ThreadResetError",
      ])
      yield* Fiber.join(reset)
      const after = yield* Threads.use((threads) => threads.get(threadId))
      expect(after.queue).toEqual([])
      expect(yield* prompts(threadId)).toEqual([])
      expect(yield* deliver({ ...late[0]!, reopen: true })).toBe("accepted")
      expect(yield* deliver({ id: "resetting-4", threadId, text: "New start", seen: seenOf(after) })).toBe("accepted")
      yield* untilIdle(threadId)
      expect((yield* prompts(threadId))[0]).toBe("Steer the old one")
    }),
  )

  it.effect("refuses a message when a reset finishes while its files are saved", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      yield* deliver({ id: "window-1", threadId, text: "First" })
      yield* untilIdle(threadId)
      const seen = seenOf(yield* Threads.use((threads) => threads.get(threadId)))
      const attachments = yield* Attachments
      const runner = yield* AgentRunner
      const { stage } = attachments
      const spy = vi
        .spyOn(attachments, "stage")
        .mockImplementation((id, file) => runner.reset(id).pipe(Effect.orDie, Effect.andThen(stage(id, file))))
      const files = [{ name: "notes.txt", dataUrl: `data:text/plain;base64,${btoa("hello")}` }]
      const answer = yield* deliver({ id: "window-2", threadId, text: "About the old one", files, seen })
      spy.mockRestore()
      yield* untilIdle(threadId)
      expect(answer).toBe("ThreadResetError")
      expect(yield* prompts(threadId)).toEqual([])
    }),
  )

  it.effect("queues a steer that arrives while the next turn is still starting", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      yield* deliver({ id: "between-1", threadId, text: "First" })
      yield* untilIdle(threadId)
      const threads = yield* Threads
      const starting = yield* Deferred.make<void>()
      const go = yield* Deferred.make<void>()
      const { captureWorkingTree } = threads
      const spy = vi
        .spyOn(threads, "captureWorkingTree")
        .mockImplementationOnce((cwd) =>
          Deferred.succeed(starting, undefined).pipe(
            Effect.andThen(Deferred.await(go)),
            Effect.andThen(captureWorkingTree(cwd)),
          ),
        )
      const second = yield* Effect.forkChild(deliver({ id: "between-2", threadId, text: "Second" }))
      yield* Deferred.await(starting)
      const third = yield* Effect.forkChild(deliver({ id: "between-3", threadId, text: "Third", steer: true }))
      yield* Effect.sleep("50 millis")
      yield* Deferred.succeed(go, undefined)
      expect(yield* Fiber.join(second)).toBe("accepted")
      expect(yield* Fiber.join(third)).toBe("accepted")
      spy.mockRestore()
      yield* untilIdle(threadId)
      expect(yield* prompts(threadId)).toEqual(["First", "Second", "Third"])
    }),
  )

  it.effect("refuses a message once the thread has wider access than its author saw", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      const setAccess = (accessMode: "supervised" | "auto" | "full") =>
        Threads.use((threads) => threads.update({ id: threadId, accessMode }))
      yield* setAccess("full")
      const message = { id: "access-1", threadId, text: "Delete the old files", access: "supervised" as const }
      expect(yield* deliver(message)).toBe("ThreadAccessError")
      expect(yield* deliver({ ...message, reopen: true })).toBe("ThreadAccessError")
      yield* setAccess("auto")
      expect(yield* deliver(message)).toBe("ThreadAccessError")
      expect(yield* prompts(threadId)).toEqual([])
      expect(yield* deliver({ ...message, access: "auto" })).toBe("accepted")
      yield* untilIdle(threadId)
      yield* setAccess("supervised")
      expect(yield* deliver({ id: "access-2", threadId, text: "Narrower is fine", access: "full" })).toBe("accepted")
      yield* untilIdle(threadId)
      expect(yield* prompts(threadId)).toEqual(["Delete the old files", "Narrower is fine"])
    }),
  )

  it.effect("stages the files that travel with a message", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      const files = [{ name: "notes.txt", dataUrl: `data:text/plain;base64,${btoa("hello")}` }]
      yield* deliver({ id: "file-1", threadId, text: "Read this", files })
      yield* untilIdle(threadId)
      const [sent] = yield* Messages.use((messages) => messages.list(threadId))
      expect(sent?.parts.find((part) => part.type === "attachment")).toMatchObject({
        attachment: { name: "notes.txt", mime: "text/plain", bytes: 5 },
      })
    }),
  )

  it.effect("answers a deleted thread as not found", () =>
    Effect.gen(function* () {
      expect(yield* deliver({ id: "gone-1", threadId: "no-such-thread", text: "Hello" })).toBe("NotFoundError")
    }),
  )
})

vitest("still ignores a repeat after the machine restarts", async () => {
  const database = join(mkdtempSync(join(base, "restart-")), "hinacode.sqlite")
  const app = () => appAt(database)
  const message = { id: "restart-1", text: "Only once" }
  const threadId = await Effect.runPromise(
    Effect.gen(function* () {
      const threadId = yield* newThread
      yield* deliver({ ...message, threadId })
      yield* untilIdle(threadId)
      return threadId
    }).pipe(Effect.provide(app()), Effect.scoped),
  )
  const sent = await Effect.runPromise(
    Effect.gen(function* () {
      expect(yield* deliver({ ...message, threadId })).toBe("accepted")
      yield* untilIdle(threadId)
      return yield* prompts(threadId)
    }).pipe(Effect.provide(app()), Effect.scoped),
  )
  expect(sent).toEqual(["Only once"])
})

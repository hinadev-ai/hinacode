import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, expect, it as vitest, layer, vi } from "@effect/vitest"
import { Deferred, Effect, Fiber, Layer, Schedule, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { type AgentEvent, unlistedModel } from "../../shared/agent.ts"
import type { RpcRequest } from "../../shared/contract.ts"
import type { PullRequestWatch } from "../../shared/domain.ts"
import { seenOf } from "../../shared/outbox.ts"
import { pressedStop } from "../../shared/threadLifecycle.ts"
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
import { isUserMessageId, userMessageIdAt } from "../../shared/userMessageId.ts"
import { nowIso } from "./clock.ts"
import { AgentRunner } from "./AgentRunner.ts"
import { Attachments } from "./Attachments.ts"
import { Events, PushBroadcast, WindowPush } from "./Events.ts"
import { Messages } from "./Messages.ts"
import { Projects } from "./Projects.ts"
import { Placement } from "./sandboxes/Placement.ts"
import { Threads } from "./Threads.ts"

const base = mkdtempSync(join(tmpdir(), "kk-deliveries-"))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const KEEP_WORKING = "Keep working until I stop you."

const stops = new Map<string, Deferred.Deferred<void>>()
const stopOf = (threadId: string) => {
  const stop = stops.get(threadId) ?? Deferred.makeUnsafe<void>()
  stops.set(threadId, stop)
  return stop
}

const slowStops = new Map<string, Effect.Effect<void>>()

const provider = (id: AgentProvider["id"]): AgentProvider => ({
  id,
  listModels: Effect.succeed([unlistedModel(`${id}-model`, id)]),
  account: () => Effect.succeed({ type: "signedOut" }),
  planLimits: () => Effect.succeed(null),
  usage: () => Effect.succeed(null),
  listCommands: () => Effect.succeed([]),
  runTurn: (input) =>
    input.prompt === KEEP_WORKING
      ? Stream.drain(Stream.fromEffect(Deferred.await(stopOf(input.threadId))))
      : Stream.succeed<AgentEvent>({ type: "turn_completed" }),
  steer: () => Effect.succeed(true),
  interrupt: (threadId) =>
    Effect.andThen(
      slowStops.get(threadId) ?? Effect.void,
      Effect.asVoid(Deferred.succeed(stopOf(threadId), undefined)),
    ),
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
  byUser = true,
) =>
  dispatch(
    {
      method: "threads.deliver",
      payload: {
        attachments: [],
        files: [],
        steer: false,
        seen: null,
        reopen: false,
        access: "full",
        stop: null,
        ...message,
      },
    },
    null,
    byUser,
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
      const spy = vi
        .spyOn(yield* Placement, "lowMemoryAtSend")
        .mockReturnValue(Effect.succeed({ availableBytes, shortage: 1 }))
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
      expect(
        yield* Effect.all(
          late.map((message) => deliver(message)),
          { concurrency: "unbounded" },
        ),
      ).toEqual(["ThreadResetError", "ThreadResetError"])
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

  const userCounts = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const threadId = yield* newThread
    const otherThreadId = yield* newThread
    const { projectId } = yield* Threads.use((threads) => threads.get(threadId))
    const { projectId: otherId } = yield* Threads.use((threads) => threads.get(otherThreadId))
    const fill = Effect.gen(function* () {
      yield* Projects.use((projects) => projects.countPeerMessage(otherId, projectId))
      yield* sql`DELETE FROM pull_request_link WHERE thread_id = ${threadId}`
      yield* sql`INSERT INTO pull_request_link ${sql.insert({
        id: `link-${threadId}`,
        threadId,
        url: `https://github.com/acme/shop/pull/${threadId}`,
        createdAt: "2026-12-01T00:00:00.000Z",
        watch: JSON.stringify({
          generation: "one",
          events: [],
          snapshot: null,
          wakes: 0,
          failures: 0,
          lastPolledAt: null,
          lastWokeAt: null,
          ci: { failed: 1, head: null, told: [] },
        } satisfies PullRequestWatch),
      })}`
    })
    const read = Effect.gen(function* () {
      const peers =
        yield* sql`SELECT count FROM project_peer_count WHERE first_id = ${projectId} OR second_id = ${projectId}`
      const [link] = yield* sql<{ readonly failed: number }>`
        SELECT json_extract(watch, '$.ci.failed') AS failed FROM pull_request_link WHERE thread_id = ${threadId}
      `
      return { peers: peers.length, failedCi: link?.failed }
    })
    return { threadId, fill, read }
  })
  const untouched = { peers: 1, failedCi: 1 }
  const cleared = { peers: 0, failedCi: 0 }

  it.effect("counts an accepted message as the user writing, once", () =>
    Effect.gen(function* () {
      const { threadId, fill, read } = yield* userCounts
      const message = { id: "wrote-1", threadId, text: "Go on" }
      yield* fill
      yield* Threads.use((threads) => threads.archive(threadId))
      expect(yield* deliver(message)).toBe("ThreadArchivedError")
      expect(yield* read).toEqual(untouched)

      expect(yield* deliver({ ...message, reopen: true })).toBe("accepted")
      yield* untilIdle(threadId)
      expect(yield* read).toEqual(cleared)

      yield* fill
      expect(yield* deliver({ ...message, reopen: true })).toBe("accepted")
      expect(yield* read).toEqual(untouched)
    }),
  )

  it.effect.each([false, true])("counts a message into a running turn as the user writing, steer: %s", (steer) =>
    Effect.gen(function* () {
      const { threadId, fill, read } = yield* userCounts
      yield* deliver({ id: `wrote-running-${steer}`, threadId, text: KEEP_WORKING })
      yield* fill
      expect(yield* deliver({ id: `wrote-into-${steer}`, threadId, text: "Also this", steer })).toBe("accepted")
      expect(yield* read).toEqual(cleared)
    }),
  )

  it.effect("does not count a message an agent sent as the user writing", () =>
    Effect.gen(function* () {
      const { threadId, fill, read } = yield* userCounts
      yield* fill
      expect(yield* deliver({ id: "agent-1", threadId, text: KEEP_WORKING, by: "thread:boss" })).toBe("accepted")
      expect(yield* deliver({ id: "agent-2", threadId, text: "Steer", steer: true, by: "thread:boss" })).toBe(
        "accepted",
      )
      expect(yield* deliver({ id: "agent-3", threadId, text: "Queue", by: "thread:boss" })).toBe("accepted")
      expect(yield* read).toEqual(untouched)
    }),
  )

  const pressStop = (threadId: string) => dispatch({ method: "threads.interrupt", payload: { threadId } }, null)
  const lastStop = (threadId: string) =>
    Effect.map(
      Threads.use((threads) => threads.get(threadId)),
      (thread) => thread.lastStop,
    )

  it.effect("keeps a Stop pressed while a delivered message starts, until the user sends it again", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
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
      const message = { id: "stop-start-1", threadId, text: "Start the work" }
      const first = yield* Effect.forkChild(deliver(message))
      yield* Deferred.await(starting)
      yield* pressStop(threadId)
      const pressedBy = Date.parse(yield* nowIso)
      yield* Effect.sleep("20 millis")
      yield* Deferred.succeed(go, undefined)
      expect(yield* Fiber.join(first)).toBe("AgentError")
      spy.mockRestore()
      yield* untilIdle(threadId)
      expect(yield* prompts(threadId)).toEqual([])
      expect(yield* lastStop(threadId)).toMatchObject({ askedBy: "user" })
      expect((yield* lastStop(threadId))?.askedAt).toBeLessThanOrEqual(pressedBy)

      expect(yield* deliver(message)).toBe("ThreadStoppedError")
      const stop = pressedStop(yield* threads.get(threadId))
      expect(yield* deliver({ ...message, stop })).toBe("accepted")
      yield* untilIdle(threadId)
      expect(yield* prompts(threadId)).toEqual(["Start the work"])
      expect(yield* lastStop(threadId)).toMatchObject({ reason: "finished", askedBy: null })
    }),
  )

  it.effect("asks before a message written before Stop starts the thread again", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      const read = Threads.use((threads) => threads.get(threadId))
      yield* deliver({ id: "stop-other-1", threadId, text: KEEP_WORKING })
      const written = { id: "stop-other-2", threadId, text: "Written on the phone" }
      yield* pressStop(threadId)
      yield* untilIdle(threadId)
      expect(yield* deliver(written)).toBe("ThreadStoppedError")
      expect(yield* deliver({ ...written, reopen: true })).toBe("ThreadStoppedError")
      expect(yield* prompts(threadId)).toEqual([KEEP_WORKING])

      expect(yield* deliver({ ...written, stop: pressedStop(yield* read) })).toBe("accepted")
      yield* untilIdle(threadId)
      expect(yield* prompts(threadId)).toEqual([KEEP_WORKING, "Written on the phone"])
      expect(yield* deliver({ id: "stop-other-3", threadId, text: "Later" })).toBe("accepted")
    }),
  )

  it.effect("refuses only the message whose files were still being saved when Stop was pressed", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      const attachments = yield* Attachments
      const { stage } = attachments
      const services = yield* Effect.context<Effect.Services<ReturnType<typeof dispatch>>>()
      const stopDuringUpload = (by?: string) =>
        vi
          .spyOn(attachments, "stage")
          .mockImplementationOnce((id, file) =>
            dispatch({ method: "threads.interrupt", payload: { threadId, by } }, null).pipe(
              Effect.provideContext(services),
              Effect.andThen(stage(id, file)),
            ),
          )
      const files = [{ name: "notes.txt", dataUrl: `data:text/plain;base64,${btoa("hello")}` }]
      const message = { id: "stop-upload-1", threadId, text: "With a file", files }

      const pressed = stopDuringUpload()
      expect(yield* deliver(message)).toBe("ThreadStoppedError")
      pressed.mockRestore()
      expect(yield* prompts(threadId)).toEqual([])

      expect(yield* deliver({ id: "stop-upload-2", threadId, text: "The correction" })).toBe("accepted")
      yield* untilIdle(threadId)
      expect(yield* deliver(message)).toBe("accepted")
      yield* untilIdle(threadId)
      expect(yield* prompts(threadId)).toEqual(["The correction", "With a file"])

      const byAgent = stopDuringUpload("another-thread")
      expect(yield* deliver({ ...message, id: "stop-upload-3", text: "After an agent" })).toBe("accepted")
      byAgent.mockRestore()
      yield* untilIdle(threadId)
    }),
  )

  it.effect("counts as the user writing when it was written, once, and never for an agent", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      const wroteAt = Messages.use((messages) => messages.userWroteAt(threadId))
      const now = Date.parse(yield* nowIso)
      const old = { id: userMessageIdAt(now - 60_000, "old"), threadId, text: "Written offline" }
      expect(yield* deliver({ ...old, by: "thread:boss" })).toBe("AgentError")
      expect(yield* deliver({ id: "from-agent", threadId, text: "Agent", by: "thread:boss" })).toBe("accepted")
      yield* untilIdle(threadId)
      expect(yield* wroteAt).toBeNull()

      expect(yield* deliver(old)).toBe("accepted")
      yield* untilIdle(threadId)
      expect(yield* deliver(old)).toBe("accepted")
      expect(yield* wroteAt).toBe(now - 60_000)
      expect(yield* prompts(threadId)).toEqual(["Agent", "Written offline"])

      const ahead = { id: userMessageIdAt(now + 3_600_000, "ahead"), threadId, text: "From a fast clock" }
      expect(yield* deliver(ahead)).toBe("accepted")
      yield* untilIdle(threadId)
      expect(yield* wroteAt).toBeLessThan(now + 60_000)
    }),
  )

  it.effect("does not take a call without the user's mark as the user writing", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      const wroteAt = Messages.use((messages) => messages.userWroteAt(threadId))
      const now = Date.parse(yield* nowIso)
      for (const unique of ["forged", "", "\nforged"])
        expect(yield* deliver({ id: userMessageIdAt(now, unique), threadId, text: "Forged" }, false)).toBe("AgentError")
      expect(yield* deliver({ id: "from-shell", threadId, text: KEEP_WORKING }, false)).toBe("accepted")
      const text = "From a shell"
      const later = new Date(now + 3_600_000).toISOString()
      for (const byUser of [false, true]) {
        for (const call of [
          { method: "threads.queue", payload: { threadId, text } },
          { method: "threads.steer", payload: { threadId, text } },
          { method: "threads.schedule", payload: { threadId, text, sendAt: later } },
        ])
          expect(yield* dispatch(call, null, byUser)).toHaveProperty("result")
        const { queue, scheduled } = yield* Threads.use((threads) => threads.get(threadId))
        const ids = [...queue, ...(scheduled ?? [])].map(({ id }) => id)
        expect(ids.filter(isUserMessageId)).toHaveLength(byUser ? 2 : 0)
        expect((yield* wroteAt) !== null).toBe(byUser)
      }
      yield* AgentRunner.use((runner) => runner.interrupt(threadId))
      yield* untilIdle(threadId)
    }),
  )

  it.effect("holds a message written before Stop, also from a turn the agent opened by itself", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      const threads = yield* Threads
      yield* deliver({ id: "stop-wake-1", threadId, text: KEEP_WORKING })
      yield* pressStop(threadId)
      yield* untilIdle(threadId)
      yield* threads.update({ id: threadId, status: "running", startsItself: true })
      expect(yield* deliver({ id: "stop-wake-2", threadId, text: "Before the Stop", steer: true })).toBe(
        "ThreadStoppedError",
      )
      expect(yield* lastStop(threadId)).toMatchObject({ askedBy: "user" })
      yield* threads.update({ id: threadId, status: "idle" })
      expect(yield* deliver({ id: "stop-wake-3", threadId, text: "Go", by: "thread:boss" })).toBe("AgentError")
      expect(yield* prompts(threadId)).toEqual([KEEP_WORKING])
    }),
  )

  it.effect.each([false, true])(
    "queues a message the user writes while the stopped turn is ending, steer: %s",
    (steer) =>
      Effect.gen(function* () {
        const threadId = yield* newThread
        const threads = yield* Threads
        yield* deliver({ id: `stop-ending-1-${steer}`, threadId, text: KEEP_WORKING })
        const stopped = yield* Deferred.make<void>()
        const go = yield* Deferred.make<void>()
        slowStops.set(threadId, Effect.andThen(Deferred.succeed(stopped, undefined), Deferred.await(go)))
        const pressing = yield* Effect.forkChild(pressStop(threadId))
        yield* Deferred.await(stopped)
        expect(yield* deliver({ id: `stop-ending-2-${steer}`, threadId, text: "Do this instead", steer })).toBe(
          "accepted",
        )
        const seen = pressedStop(yield* threads.get(threadId))
        yield* Deferred.succeed(go, undefined)
        yield* Fiber.join(pressing)
        yield* untilIdle(threadId)
        expect((yield* threads.get(threadId)).queue.map(({ id }) => id)).toEqual([`stop-ending-2-${steer}`])
        expect(yield* prompts(threadId)).toEqual([KEEP_WORKING])
        expect(yield* deliver({ id: `stop-ending-3-${steer}`, threadId, text: "Saw the press", stop: seen })).toBe(
          "accepted",
        )
      }),
  )

  const seqSeenByOlderClient = (threadId: string) =>
    Effect.map(lastStop(threadId), (last) => (last?.askedBy === "user" ? last.seq : null))

  it.effect("lets a client that sends the number of the Stop write to a stopped thread", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      const threads = yield* Threads
      yield* deliver({ id: "older-1", threadId, text: KEEP_WORKING })
      const before = {
        id: "older-before",
        threadId,
        text: "Before the Stop",
        stop: yield* seqSeenByOlderClient(threadId),
      }
      yield* pressStop(threadId)
      yield* untilIdle(threadId)
      expect(yield* deliver(before)).toBe("ThreadStoppedError")
      expect(yield* prompts(threadId)).toEqual([KEEP_WORKING])
      expect(yield* deliver({ ...before, stop: yield* seqSeenByOlderClient(threadId) })).toBe("accepted")
      yield* untilIdle(threadId)

      yield* deliver({ id: "older-2", threadId, text: KEEP_WORKING })
      yield* pressStop(threadId)
      yield* untilIdle(threadId)
      const seen = yield* seqSeenByOlderClient(threadId)
      yield* Effect.sleep("5 millis")
      yield* threads.update({ id: threadId, status: "running", startsItself: true })
      expect(yield* deliver({ id: "older-own-before", threadId, text: "Before" })).toBe("ThreadStoppedError")
      yield* threads.update({ id: threadId, status: "idle" })
      expect(yield* deliver({ id: "older-own-late", threadId, text: "Late", stop: seen })).toBe("ThreadStoppedError")
      const first = { id: "older-first", threadId, text: "First send", stop: yield* seqSeenByOlderClient(threadId) }
      expect(yield* deliver(first)).toBe("accepted")
      yield* untilIdle(threadId)
      expect(yield* prompts(threadId)).toEqual([KEEP_WORKING, "Before the Stop", KEEP_WORKING, "First send"])
    }),
  )

  it.effect("holds an older client's message while the stopped turn is ending", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      yield* deliver({ id: "older-ending-1", threadId, text: KEEP_WORKING })
      const stopped = yield* Deferred.make<void>()
      const go = yield* Deferred.make<void>()
      slowStops.set(threadId, Effect.andThen(Deferred.succeed(stopped, undefined), Deferred.await(go)))
      const pressing = yield* Effect.forkChild(pressStop(threadId))
      yield* Deferred.await(stopped)
      const during = { id: "older-ending-2", threadId, text: "During", stop: yield* seqSeenByOlderClient(threadId) }
      expect(yield* deliver({ ...during, steer: true })).toBe("accepted")
      yield* Deferred.succeed(go, undefined)
      yield* Fiber.join(pressing)
      yield* untilIdle(threadId)
      expect(yield* prompts(threadId)).toEqual([KEEP_WORKING])
      expect((yield* Threads.use((threads) => threads.get(threadId))).queue.map(({ id }) => id)).toEqual([during.id])
      expect(yield* deliver({ ...during, id: "older-ending-3" })).toBe("ThreadStoppedError")
    }),
  )

  it.effect("accepts a message that saw the Stop after the agent opened and ended a turn by itself", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      const threads = yield* Threads
      yield* deliver({ id: "stop-own-1", threadId, text: KEEP_WORKING })
      yield* pressStop(threadId)
      yield* untilIdle(threadId)
      const stop = pressedStop(yield* threads.get(threadId))
      yield* Effect.sleep("5 millis")
      yield* threads.update({ id: threadId, status: "running", startsItself: true })
      yield* threads.update({ id: threadId, status: "idle" })
      expect(yield* deliver({ id: "stop-own-2", threadId, text: "Older" })).toBe("ThreadStoppedError")
      expect(yield* deliver({ id: "stop-own-3", threadId, text: "Go on", stop })).toBe("accepted")
    }),
  )

  it.effect("does not start a queued message after Stop", () =>
    Effect.gen(function* () {
      const threadId = yield* newThread
      yield* deliver({ id: "stop-queue-1", threadId, text: KEEP_WORKING })
      yield* deliver({ id: "stop-queue-2", threadId, text: "Then this" })
      yield* pressStop(threadId)
      yield* untilIdle(threadId)
      yield* Effect.sleep("100 millis")
      expect(yield* prompts(threadId)).toEqual([KEEP_WORKING])
      expect((yield* Threads.use((threads) => threads.get(threadId))).queue.map(({ id }) => id)).toEqual([
        "stop-queue-2",
      ])
      expect(yield* lastStop(threadId)).toMatchObject({ reason: "stopped", askedBy: "user" })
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

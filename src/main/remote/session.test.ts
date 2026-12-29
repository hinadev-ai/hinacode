import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect } from "effect"
import { TestClock } from "effect/testing"
import { WebSocket } from "ws"
import type { PushEvent, RpcEnvelope } from "../../shared/contract.ts"
import type { ServerFrame } from "../../shared/remote.ts"
import { makeSessions, type SessionChannel, socketChannel } from "./session.ts"

const connectPhone = Effect.gen(function* () {
  let publish: (event: typeof PushEvent.Encoded) => void = () => {}
  const sessions = yield* makeSessions({
    call: () => Effect.succeed({ result: null }),
    subscribe: (sink) => Effect.sync(() => void (publish = sink)),
    environment: { id: "desktop", name: "Desktop" },
    features: ["watch"],
    remote: true,
  })
  const heard = new Set<string>()
  const channel: SessionChannel = {
    send: (frame) => {
      if (frame.type === "event" && frame.event.type === "thread.event") heard.add(frame.event.threadId)
    },
    close: () => {},
    ping: () => {},
    terminate: () => {},
    onPong: () => {},
    onClose: () => {},
  }
  sessions.attach(channel, { compactEvents: true })
  return {
    watch: (...threadIds: Array<string>) => sessions.receive(channel, { type: "watch", threadIds }),
    askForHistory: (threadId: string) =>
      sessions.receive(channel, {
        type: "call",
        id: 1,
        method: "threads.transcript",
        payload: { threadId, compact: true, page: {} },
      }),
    hears: (threadId: string) => {
      heard.clear()
      publish({ type: "thread.event", seq: 1, threadId, event: { type: "text_delta", text: "word" } })
      return heard.has(threadId)
    },
  }
})

describe("which replies a phone hears", () => {
  it.effect("hears a thread from the moment it asks for the history", () =>
    Effect.gen(function* () {
      const phone = yield* connectPhone
      phone.watch()
      expect(phone.hears("opened")).toBe(false)
      phone.askForHistory("opened")
      expect(phone.hears("opened")).toBe(true)
      expect(phone.hears("other")).toBe(false)
    }),
  )

  it.effect("keeps hearing it when the phone leaves another thread before it watches this one", () =>
    Effect.gen(function* () {
      const phone = yield* connectPhone
      phone.watch("left")
      phone.askForHistory("opened")
      phone.watch()
      expect(phone.hears("opened")).toBe(true)
      expect(phone.hears("left")).toBe(false)
      phone.watch("opened")
      expect(phone.hears("opened")).toBe(true)
      phone.watch()
      expect(phone.hears("opened")).toBe(false)
    }),
  )

  it.effect("keeps hearing it when a reconnected phone asks before its first watch", () =>
    Effect.gen(function* () {
      const phone = yield* connectPhone
      phone.askForHistory("opened")
      phone.watch()
      expect(phone.hears("opened")).toBe(true)
    }),
  )

  it.effect("stops hearing a thread it leaves right after asking for the history again", () =>
    Effect.gen(function* () {
      const phone = yield* connectPhone
      phone.watch("reopened")
      phone.askForHistory("reopened")
      phone.watch()
      expect(phone.hears("reopened")).toBe(false)
    }),
  )

  it.effect("stops hearing a thread it asked for and never watched", () =>
    Effect.gen(function* () {
      const phone = yield* connectPhone
      phone.watch()
      phone.askForHistory("hidden")
      yield* TestClock.adjust("10 seconds")
      expect(phone.hears("hidden")).toBe(false)
    }),
  )
})

const connectPeers = (
  handler?: (raw: { method: string; payload: unknown }) => Effect.Effect<RpcEnvelope<unknown>> | RpcEnvelope<unknown>,
) =>
  Effect.gen(function* () {
    const subscribers = new Set<(event: typeof PushEvent.Encoded) => void>()
    const sessions = yield* makeSessions({
      call: (raw) => {
        if (!handler) return Effect.succeed({ result: null })
        const answer = handler(raw)
        return Effect.isEffect(answer) ? answer : Effect.succeed(answer)
      },
      subscribe: (sink) =>
        Effect.acquireRelease(
          Effect.sync(() => void subscribers.add(sink)),
          () => Effect.sync(() => void subscribers.delete(sink)),
        ),
      environment: { id: "host", name: "Host" },
      features: ["watch", "terminal-attach"],
      remote: true,
    })

    const attachPeer = (compactEvents: boolean) => {
      const received: Array<typeof ServerFrame.Encoded> = []
      const channel: SessionChannel = {
        send: (frame) => received.push(frame),
        close: () => {},
        ping: () => {},
        terminate: () => {},
        onPong: () => {},
        onClose: () => {},
      }
      sessions.attach(channel, { compactEvents })
      return {
        received,
        events: () => received.flatMap((frame) => (frame.type === "event" ? [frame.event] : [])),
        clear: () => {
          received.length = 0
        },
        watch: (...threadIds: Array<string>) => sessions.receive(channel, { type: "watch", threadIds }),
        call: (id: number, method: string, payload?: unknown) =>
          sessions.receive(channel, { type: "call", id, method, ...(payload !== undefined && { payload }) }),
      }
    }

    const publish = (event: typeof PushEvent.Encoded) => {
      for (const sink of subscribers) sink(event)
    }

    return { attachPeer, publish }
  })

const eventKey = (event: typeof PushEvent.Encoded) =>
  `${event.type}:${"threadId" in event ? event.threadId : "id" in event ? event.id : ""}`

const makeFakeSocket = (bufferedAmount: number) => {
  const sent: Array<string | Uint8Array> = []
  const callbacks: Array<() => void> = []
  let terminated = false
  const socket = {
    readyState: WebSocket.OPEN,
    bufferedAmount,
    send: (data: string | Uint8Array, cb?: () => void) => {
      sent.push(data)
      socket.bufferedAmount += typeof data === "string" ? Buffer.byteLength(data) : data.byteLength
      if (cb !== undefined) callbacks.push(cb)
    },
    close: () => {},
    ping: () => {},
    terminate: () => {
      terminated = true
    },
    on: () => socket,
  }
  return {
    socket: socket as unknown as WebSocket,
    setBuffered: (bytes: number) => {
      socket.bufferedAmount = bytes
    },
    flush: () => {
      socket.bufferedAmount = 0
      for (const cb of callbacks.splice(0)) cb()
    },
    sent,
    terminated: () => terminated,
  }
}

const flushMicrotasks = Effect.promise(async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
})

describe("high-volume remote event filtering", () => {
  it.effect(
    "filters subagents, backgroundTasks, worktree.setupLog, and terminal.data per peer watch and attachment",
    () =>
      Effect.gen(function* () {
        const staleTranscriptGate = yield* Deferred.make<void>()
        const { attachPeer, publish } = yield* connectPeers(({ method, payload }) => {
          if (method === "terminal.open") {
            const { threadId } = payload as { threadId: string }
            return { result: { id: "term-phone", threadId } }
          }
          if (method === "terminal.attach") {
            const { id } = payload as { id: string }
            return { result: { session: { id, threadId: "t1" }, offset: 0, data: "" } }
          }
          if (method === "threads.list") {
            return {
              result: [
                { id: "t1", worktreeId: "wt-1" },
                { id: "t2", worktreeId: "wt-2" },
              ],
            }
          }
          if (method === "subagents.transcript") {
            const { callId } = payload as { callId: string }
            if (callId === "missing") return { result: { spawn: null, calls: [], startedAt: null } }
            if (callId === "stale") {
              return Deferred.await(staleTranscriptGate).pipe(
                Effect.as({ result: { spawn: { type: "text" }, calls: [], startedAt: "2026-01-01T00:00:00Z" } }),
              )
            }
            return { result: { spawn: { type: "text" }, calls: [], startedAt: "2026-01-01T00:00:00Z" } }
          }
          return { result: null }
        })

        const phone = attachPeer(true)
        const desktop = attachPeer(false)
        phone.watch("t1")
        phone.call(1, "threads.list")
        yield* flushMicrotasks
        phone.clear()
        desktop.clear()

        publish({ type: "thread.subagents", threadId: "t1", subagents: [] })
        publish({ type: "thread.subagents", threadId: "t2", subagents: [] })
        publish({ type: "thread.backgroundTasks", threadId: "t1", tasks: [] })
        publish({ type: "thread.backgroundTasks", threadId: "t2", tasks: [] })
        publish({ type: "worktree.setupLog", id: "wt-1", chunk: "ok-1" })
        publish({ type: "worktree.setupLog", id: "wt-2", chunk: "ok-2" })
        publish({ type: "terminal.data", id: "term-local-unattached", data: "flood" })

        expect(phone.events().map(eventKey)).toStrictEqual([
          "thread.subagents:t1",
          "thread.backgroundTasks:t1",
          "worktree.setupLog:wt-1",
        ])
        expect(desktop.events().map(eventKey)).toStrictEqual([
          "thread.subagents:t1",
          "thread.subagents:t2",
          "thread.backgroundTasks:t1",
          "thread.backgroundTasks:t2",
          "worktree.setupLog:wt-1",
          "worktree.setupLog:wt-2",
        ])

        phone.clear()
        desktop.clear()
        phone.watch()
        phone.call(2, "terminal.open", { threadId: "t1", cols: 80, rows: 24 })
        desktop.call(3, "terminal.attach", { id: "term-phone", since: 0 })
        yield* flushMicrotasks

        publish({ type: "terminal.data", id: "term-phone", offset: 0, data: "hello" })
        expect(phone.events()).toStrictEqual([{ type: "terminal.data", id: "term-phone", offset: 0, data: "hello" }])
        expect(desktop.events()).toStrictEqual([{ type: "terminal.data", id: "term-phone", offset: 0, data: "hello" }])

        phone.clear()
        phone.call(4, "subagents.transcript", { threadId: "t2", callId: "missing", compact: true })
        phone.call(5, "subagents.transcript", { threadId: "t1", callId: "c1", compact: true })
        yield* flushMicrotasks
        publish({ type: "thread.subagents", threadId: "t1", subagents: [] })
        publish({ type: "thread.subagents", threadId: "t2", subagents: [] })
        expect(phone.events().map(eventKey)).toStrictEqual(["thread.subagents:t1"])

        phone.clear()
        phone.call(6, "subagents.transcript", { threadId: "t1", callId: "stale", compact: true })
        phone.watch("t2")
        phone.watch()
        yield* Deferred.succeed(staleTranscriptGate, undefined)
        yield* flushMicrotasks
        publish({ type: "thread.subagents", threadId: "t1", subagents: [] })
        expect(phone.events()).toStrictEqual([])

        phone.clear()
        desktop.clear()
        phone.call(7, "terminal.close", { id: "term-phone" })
        desktop.call(8, "terminal.close", { id: "term-phone" })
        publish({ type: "terminal.data", id: "term-phone", offset: 5, data: "closed" })
        expect(phone.events()).toStrictEqual([])
        expect(desktop.events()).toStrictEqual([])
      }),
  )
})

describe("socketChannel backpressure", () => {
  it("drops offset-tracked terminal bursts above soft water mark without sealing and emits an ordered gap sentinel before exit", () => {
    const fake = makeFakeSocket(0)
    let sealCalls = 0
    const channel = socketChannel(
      fake.socket,
      (json) => {
        sealCalls += 1
        return json
      },
      { dropHighWaterBytes: 100, maxBufferedBytes: 500, recoveryIntervalMs: 5_000 },
    )

    channel.send({ type: "event", event: { type: "terminal.data", id: "t1", offset: 0, data: "ok" } })
    expect(fake.sent).toHaveLength(1)
    expect(sealCalls).toBe(1)

    fake.setBuffered(200)
    channel.send({ type: "event", event: { type: "terminal.data", id: "t1", offset: 2, data: "final-tail" } })
    channel.send({ type: "event", event: { type: "worktree.setupLog", id: "w1", chunk: "drop" } })
    expect(fake.sent).toHaveLength(1)
    expect(sealCalls).toBe(1)

    channel.send({ type: "event", event: { type: "terminal.exited", id: "t1", exitCode: 0 } })
    expect(fake.sent).toHaveLength(3)
    expect(JSON.parse(String(fake.sent[1]))).toStrictEqual({
      type: "event",
      event: { type: "terminal.data", id: "t1", offset: 12, data: "" },
    })
    expect(JSON.parse(String(fake.sent[2]))).toStrictEqual({
      type: "event",
      event: { type: "terminal.exited", id: "t1", exitCode: 0 },
    })
    expect(fake.terminated()).toBe(false)
    channel.close(1000, "done")
  })

  it("allows overlapping large RPC results without dropping the link, while capping stalled pushed event backlog before sealing with tag overhead", () => {
    const fake = makeFakeSocket(0)
    let sealCalls = 0
    const channel = socketChannel(
      fake.socket,
      (json) => {
        sealCalls += 1
        return new Uint8Array(Buffer.byteLength(json) + 16)
      },
      { dropHighWaterBytes: 100, maxBufferedBytes: 500, recoveryIntervalMs: 5_000, sealOverheadBytes: 16 },
    )

    channel.send({ type: "result", id: 1, envelope: { result: "a".repeat(350) } })
    channel.send({ type: "result", id: 2, envelope: { result: "b".repeat(350) } })
    channel.send({ type: "pong", at: 42 })
    expect(fake.sent).toHaveLength(3)
    expect(fake.terminated()).toBe(false)

    fake.flush()
    const eventA: typeof ServerFrame.Encoded = {
      type: "event",
      event: { type: "thread.event", seq: 1, threadId: "t1", event: { type: "text_delta", text: "x".repeat(200) } },
    }
    channel.send(eventA)
    expect(fake.sent).toHaveLength(4)
    expect(fake.terminated()).toBe(false)

    fake.flush()
    channel.send(eventA)
    expect(fake.sent).toHaveLength(5)
    expect(fake.terminated()).toBe(false)

    const queuedAfterA = fake.socket.bufferedAmount
    const emptyEventBytes = Buffer.byteLength(
      JSON.stringify({
        type: "event",
        event: { type: "thread.event", seq: 2, threadId: "t1", event: { type: "text_delta", text: "" } },
      }),
    )
    const tightEvent: typeof ServerFrame.Encoded = {
      type: "event",
      event: {
        type: "thread.event",
        seq: 2,
        threadId: "t1",
        event: { type: "text_delta", text: "y".repeat(500 - queuedAfterA - emptyEventBytes - 8) },
      },
    }
    const tightPlaintext = Buffer.byteLength(JSON.stringify(tightEvent))
    expect(queuedAfterA + tightPlaintext).toBeLessThan(500)
    expect(queuedAfterA + tightPlaintext + 16).toBeGreaterThan(500)
    const sealsBeforeTight = sealCalls
    channel.send(tightEvent)
    expect(fake.sent).toHaveLength(5)
    expect(sealCalls).toBe(sealsBeforeTight)
    expect(fake.terminated()).toBe(true)
  })

  it.live("emits a coalesced gap sentinel once the socket drains even when an interactive shell stays open", () =>
    Effect.gen(function* () {
      const fake = makeFakeSocket(0)
      const channel = socketChannel(fake.socket, (json) => json, {
        dropHighWaterBytes: 100,
        maxBufferedBytes: 500,
        recoveryIntervalMs: 10,
      })

      channel.send({ type: "event", event: { type: "terminal.data", id: "shell-1", offset: 0, data: "hi" } })
      fake.setBuffered(250)
      channel.send({ type: "event", event: { type: "terminal.data", id: "shell-1", offset: 2, data: "out\n" } })
      channel.send({ type: "event", event: { type: "terminal.data", id: "shell-1", offset: 6, data: "$ " } })
      expect(fake.sent).toHaveLength(1)

      fake.setBuffered(0)
      yield* Effect.sleep("50 millis")
      expect(fake.sent).toHaveLength(2)
      expect(JSON.parse(String(fake.sent[1]))).toStrictEqual({
        type: "event",
        event: { type: "terminal.data", id: "shell-1", offset: 8, data: "" },
      })
      channel.close(1000, "done")
    }),
  )
})

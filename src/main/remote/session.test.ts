import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import type { PushEvent } from "../../shared/contract.ts"
import { makeSessions, type SessionChannel } from "./session.ts"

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

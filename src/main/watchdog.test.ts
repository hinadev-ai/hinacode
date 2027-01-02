import { describe, expect, it } from "@effect/vitest"
import { Effect, Logger } from "effect"
import { TestClock } from "effect/testing"
import { SpanLedger, traceLayer } from "./trace.ts"
import { type DelayHistogram, type StallEntry, STALL_MS, watchdogLayer, type WatchdogOptions } from "./watchdog.ts"

const fakeHistogram = () => {
  let hasTicked = true
  const delays = {
    max: 0,
    tick: (ms = 0) => {
      if (hasTicked) delays.max = Math.max(delays.max, ms * 1e6)
      hasTicked = true
    },
    stall: (ms: number) => {
      delays.tick()
      delays.tick(ms)
    },
    reset: () => {
      delays.max = 0
      hasTicked = false
    },
    enable: () => true,
    disable: () => true,
  } satisfies DelayHistogram & { tick: (ms?: number) => void; stall: (ms: number) => void }
  return delays
}

const watched = <A, E>(
  body: (delays: ReturnType<typeof fakeHistogram>) => Effect.Effect<A, E>,
  options?: WatchdogOptions,
) => {
  const logs: Array<string> = []
  const saved: Array<StallEntry> = []
  const save = (stall: StallEntry) => Effect.sync(() => void saved.push(stall))
  const ledger = new SpanLedger(STALL_MS)
  const delays = fakeHistogram()
  return body(delays).pipe(
    Effect.provide(watchdogLayer(ledger, save, delays, options)),
    Effect.provide(traceLayer(undefined, ledger)),
    Effect.provide(Logger.layer([Logger.make(({ message }) => logs.push(String(message)))])),
    Effect.as({ logs, saved }),
  )
}

describe("watchdogLayer", () => {
  it.effect("names the slow spans around a stall, closest to its length first", () =>
    Effect.gen(function* () {
      const { logs, saved } = yield* watched((delays) =>
        Effect.gen(function* () {
          yield* Effect.sleep("5 seconds").pipe(Effect.withSpan("exec git"), Effect.forkChild)
          yield* Effect.sleep("50 millis").pipe(Effect.withSpan("sql fast"), Effect.forkChild)
          yield* Effect.sleep("1838 millis").pipe(
            Effect.withSpan("sql", { attributes: { "db.query.text": "SELECT *\n  FROM messages" } }),
            Effect.andThen(Effect.sleep("3 millis")),
            Effect.withSpan("rpc messages.page"),
            Effect.forkChild,
          )
          yield* TestClock.adjust("1 second")
          delays.stall(1840)
          yield* TestClock.adjust("1 second")
        }),
      )
      expect(logs).toEqual([
        "main event loop stalled for 1840ms, spans open around it: rpc messages.page (1841ms), sql SELECT * FROM messages (1838ms), exec git (2000ms)",
      ])
      expect(saved).toEqual([
        {
          at: "1970-01-01T00:00:02.000Z",
          ms: 1840,
          spans: [
            { name: "rpc messages.page", detail: undefined, ms: 1841 },
            { name: "sql", detail: "SELECT * FROM messages", ms: 1838 },
            { name: "exec git", detail: undefined, ms: 2000 },
          ],
        },
      ])
    }),
  )

  it.effect("ignores delays under the threshold", () =>
    Effect.gen(function* () {
      const { logs, saved } = yield* watched((delays) =>
        Effect.gen(function* () {
          delays.stall(STALL_MS - 1)
          yield* TestClock.adjust("1 second")
        }),
      )
      expect(logs).toEqual([])
      expect(saved).toEqual([])
    }),
  )

  it.effect("sees a stall that starts before the first tick after a check", () =>
    Effect.gen(function* () {
      const { logs } = yield* watched((delays) =>
        Effect.gen(function* () {
          yield* TestClock.adjust("1 second")
          delays.tick(300)
          yield* TestClock.adjust("2 seconds")
        }),
      )
      expect(logs).toEqual(["main event loop stalled for 300ms"])
    }),
  )

  it.effect("logs five stalls a minute, counts the rest when the window rolls, and saves every one", () =>
    Effect.gen(function* () {
      const { logs, saved } = yield* watched((delays) =>
        Effect.gen(function* () {
          for (let second = 0; second < 7; second++) {
            delays.stall(300)
            yield* TestClock.adjust("1 second")
          }
          yield* TestClock.adjust("1 minute")
        }),
      )
      expect(logs).toEqual([
        ...Array.from({ length: 5 }, () => "main event loop stalled for 300ms"),
        "main event loop watchdog suppressed 2 stalls",
      ])
      expect(saved).toHaveLength(7)
    }),
  )

  it.effect("keeps recording real stalls when ELU returns zeros (Electron) and filters Node OS sleep wakeups", () =>
    Effect.gen(function* () {
      const electronRun = yield* watched(
        (delays) =>
          Effect.gen(function* () {
            delays.stall(400)
            yield* TestClock.adjust("1 second")
          }),
        { eluDelta: () => ({ active: 0, idle: 0 }) },
      )
      expect(electronRun.saved).toEqual([{ at: "1970-01-01T00:00:01.000Z", ms: 400, spans: [] }])

      let delta = { active: 4, idle: 15_000 }
      const nodeRun = yield* watched(
        (delays) =>
          Effect.gen(function* () {
            delays.stall(15_000)
            yield* TestClock.adjust("1 second")
            delta = { active: 240, idle: 10 }
            delays.stall(250)
            yield* TestClock.adjust("1 second")
          }),
        { eluDelta: () => delta },
      )
      expect(nodeRun.logs).toEqual(["main event loop stalled for 250ms"])
      expect(nodeRun.saved).toEqual([{ at: "1970-01-01T00:00:03.000Z", ms: 250, spans: [] }])
    }),
  )

  it.effect("suppresses wakeup stalls across suspend and resume even when a check runs before resume fires", () =>
    Effect.gen(function* () {
      let fireSuspend: (() => void) | undefined
      let fireResume: (() => void) | undefined
      const { saved } = yield* watched(
        (delays) =>
          Effect.gen(function* () {
            fireSuspend?.()
            delays.stall(3_600_000)
            yield* TestClock.adjust("1 second")
            fireResume?.()
            delays.stall(5_000)
            yield* TestClock.adjust("1 second")
            yield* TestClock.adjust("2 seconds")
            delays.stall(260)
            yield* TestClock.adjust("1 second")
          }),
        {
          onSuspend: (listener) => {
            fireSuspend = listener
            return () => {
              fireSuspend = undefined
            }
          },
          onResume: (listener) => {
            fireResume = listener
            return () => {
              fireResume = undefined
            }
          },
        },
      )
      expect(saved).toEqual([{ at: "1970-01-01T00:00:05.000Z", ms: 260, spans: [] }])
    }),
  )

  it.effect("emits a rate-limited storm entry when rolling 1-minute span counts exceed thresholds", () =>
    Effect.gen(function* () {
      const { logs, saved } = yield* watched(
        () =>
          Effect.gen(function* () {
            for (let i = 0; i < 6; i++) {
              yield* Effect.void.pipe(
                Effect.withSpan("sql", { attributes: { "db.query.text": "INSERT INTO t VALUES (1)" } }),
              )
            }
            yield* TestClock.adjust("1 second")
            yield* TestClock.adjust("1 second")
            yield* TestClock.adjust("61 seconds")
            for (let i = 0; i < 6; i++) {
              yield* Effect.void.pipe(Effect.withSpan("exec git"))
            }
            yield* TestClock.adjust("1 second")
          }),
        {
          stormThresholds: {
            sqlQueries: 5,
            sqlWrites: 5,
            execGit: 5,
            execGh: 100,
            rpcMethod: 100,
          },
        },
      )
      expect(saved).toHaveLength(2)
      expect(saved[0]).toMatchObject({
        kind: "storm",
        tripped: [
          { metric: "sqlQueries", count: 6, threshold: 5 },
          { metric: "sqlWrites", count: 6, threshold: 5 },
        ],
      })
      expect(saved[1]).toMatchObject({
        kind: "storm",
        tripped: [{ metric: "execGit", count: 6, threshold: 5 }],
      })
      expect(logs.some((line) => line.includes("storm threshold exceeded"))).toBe(true)
    }),
  )
})

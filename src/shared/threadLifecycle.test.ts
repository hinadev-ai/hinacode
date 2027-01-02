import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import type { LastStop, ThreadStatus } from "./domain.ts"
import {
  agentMayNotStart,
  clearStop,
  nextStop,
  pressedStop,
  resetStop,
  userWroteAfterStop,
  stateOf,
  stoppedSince,
  type ThreadState,
  transitions,
} from "./threadLifecycle.ts"

const spec = readFileSync(join(import.meta.dirname, "../../specs/ThreadLifecycle.tla"), "utf8")
const modelled = [...(/^Transitions ==\n([\s\S]*?)\}\n/m.exec(spec)?.[1] ?? "").matchAll(/<<"(\w+)", "(\w+)">>/g)]
  .map(([, from, to]) => `${from} -> ${to}`)
  .toSorted()

const NOW = 1_000
const stop = (reason: LastStop["reason"], askedBy: string | null = null, seq = 5): LastStop => ({
  seq,
  reason,
  askedBy,
})

test("the transition table holds the same pairs as ThreadLifecycle.tla", () => {
  const coded = Object.entries(transitions).flatMap(([from, targets]) => targets.map((to) => `${from} -> ${to}`))
  expect(modelled.length).toBeGreaterThan(30)
  expect(coded.toSorted()).toEqual(modelled)
})

describe("nextStop", () => {
  type Row = readonly [
    before: ThreadStatus,
    last: LastStop | null,
    change: { readonly status: ThreadStatus; readonly stop?: "failed" | "stopped" },
    state: ThreadState,
    next: LastStop | null,
  ]
  test.each<Row>([
    ["idle", null, { status: "running" }, "running", stop(null, null, 0)],
    ["idle", stop("finished"), { status: "running" }, "running", stop(null)],
    ["idle", stop("stopped", "user"), { status: "running" }, "running", stop(null)],
    ["running", stop(null), { status: "idle" }, "finished", stop("finished", null, NOW)],
    [
      "running",
      stop(null),
      { status: "idle", stop: "failed" },
      "failed",
      { ...stop("failed", null, NOW), failures: 1 },
    ],
    ["running", stop(null), { status: "limited" }, "limited", stop("limited", null, NOW)],
    [
      "running",
      stop(null),
      { status: "interrupted" },
      "interrupted",
      { ...stop("interrupted", null, NOW), failures: 1 },
    ],
    ["running", stop(null), { status: "awaiting_approval" }, "waiting", stop("waiting", null, NOW)],
    ["awaiting_approval", stop("waiting"), { status: "running" }, "running", stop(null)],
    ["awaiting_approval", stop("waiting"), { status: "idle" }, "finished", stop("finished", null, NOW)],
    ["running", stop(null, "user"), { status: "idle", stop: "failed" }, "stopped", stop("stopped", "user", NOW)],
    ["running", stop(null, "user"), { status: "limited" }, "stopped", stop("stopped", "user", NOW)],
    ["awaiting_approval", stop("waiting", "user"), { status: "idle" }, "stopped", stop("stopped", "user", NOW)],
    [
      "idle",
      stop("finished"),
      { status: "idle", stop: "failed" },
      "failed",
      { ...stop("failed", null, NOW), failures: 1 },
    ],
    ["limited", stop("limited"), { status: "idle" }, "idle", stop(null)],
    ["interrupted", stop("interrupted"), { status: "archived" }, "archived", stop(null)],
    ["idle", stop("failed"), { status: "idle" }, "failed", stop("failed")],
    ["idle", null, { status: "archived" }, "archived", null],
  ])("%s with %j and %j becomes %s", (status, lastStop, change, state, next) => {
    const after = nextStop({ status, lastStop }, change, NOW)
    expect(after).toEqual(next)
    expect(stateOf({ status: change.status, lastStop: after })).toBe(state)
  })

  test("the number grows when the clock goes back", () => {
    expect(nextStop({ status: "running", lastStop: stop(null, null, NOW + 50) }, { status: "idle" }, NOW)?.seq).toBe(
      NOW + 51,
    )
  })

  test("a thread from before the upgrade has no reason", () => {
    expect(stateOf({ status: "idle", lastStop: undefined })).toBe("idle")
    expect(stateOf({ status: "limited", lastStop: null })).toBe("limited")
  })

  test("counts failed and interrupted turns in a row until one finishes", () => {
    let thread: { status: ThreadStatus; lastStop: LastStop | null } = { status: "idle", lastStop: null }
    const go = (status: ThreadStatus, stop?: "failed") => {
      thread = { status, lastStop: nextStop(thread, { status, stop }, NOW) }
    }
    const turn = (status: ThreadStatus, stop?: "failed") => {
      go("running")
      go(status, stop)
    }
    turn("idle", "failed")
    turn("interrupted")
    turn("limited")
    expect(agentMayNotStart(thread)).toBeNull()
    turn("idle", "failed")
    expect(thread.lastStop?.failures).toBe(3)
    expect(agentMayNotStart(thread)).toBe("failing")

    turn("idle")
    expect(agentMayNotStart(thread)).toBeNull()
    turn("idle", "failed")
    expect(thread.lastStop?.failures).toBe(1)
  })

  test("a turn that fails after it finished keeps counting", () => {
    let thread: { status: ThreadStatus; lastStop: LastStop | null } = { status: "idle", lastStop: null }
    for (let round = 0; round < 3; round++)
      for (const change of [{ status: "running" }, { status: "idle" }, { status: "idle", stop: "failed" }] as const)
        thread = { status: change.status, lastStop: nextStop(thread, change, NOW) }
    expect(agentMayNotStart(thread)).toBe("failing")
    expect(agentMayNotStart({ lastStop: clearStop(thread.lastStop) })).toBe("failing")
  })

  test("a rewind keeps who pressed Stop, and forgets failures before a finished turn", () => {
    expect(clearStop({ seq: 4, reason: "stopped", askedBy: "user", failures: 1 })).toEqual({
      seq: 4,
      reason: null,
      askedBy: "user",
      failures: 1,
    })
    expect(clearStop({ seq: 4, reason: "finished", askedBy: null, failures: 3 })).toEqual({
      seq: 4,
      reason: null,
      askedBy: null,
    })
  })
})

test("the number of a Stop identifies it once the pressed turn has ended", () => {
  const press = { seq: 5, reason: null, askedBy: "user", askedAt: 7 } as const
  const ending = { status: "running" as const, lastStop: press, updatedAt: "" }
  expect(stoppedSince(ending, 5)).toBe(true)
  expect(stoppedSince(ending, 7)).toBe(false)
  expect(userWroteAfterStop(ending, 8)).toBe(false)
  const ended = { ...ending, status: "idle" as const, lastStop: nextStop(ending, { status: "idle" }, NOW) }
  expect([5, null, NOW, 7].map((seen) => stoppedSince(ended, seen))).toEqual([true, true, false, false])
  const own = {
    ...ended,
    status: "running" as const,
    lastStop: nextStop(ended, { status: "running", startsItself: true }, NOW),
  }
  expect([5, NOW, 7].map((seen) => stoppedSince(own, seen))).toEqual([true, false, false])
  expect([6, 8].map((wroteAt) => userWroteAfterStop(own, wroteAt))).toEqual([false, true])

  const beforeStart = { ...ended, lastStop: press }
  expect(stoppedSince(beforeStart, 5)).toBe(false)
  const ownAfterwards = {
    ...beforeStart,
    status: "running" as const,
    lastStop: nextStop(beforeStart, { status: "running", startsItself: true }, NOW),
  }
  expect(userWroteAfterStop(ownAfterwards, 8)).toBe(true)

  const withoutPressTime = { ...ended, lastStop: { seq: 5, reason: "stopped", askedBy: "user" } as const }
  const ownWithout = {
    ...withoutPressTime,
    status: "running" as const,
    lastStop: nextStop(withoutPressTime, { status: "running", startsItself: true }, NOW),
  }
  expect([5, ownWithout.lastStop!.seq, 4].map((seen) => stoppedSince(ownWithout, seen))).toEqual([false, false, true])
  expect(userWroteAfterStop(ownWithout, 8)).toBe(true)
})

test("an old client's message written after the only Stop passes once a turn the agent opened has ended", () => {
  const oldClientRefuses = (thread: { readonly lastStop: LastStop | null }, seen: number) =>
    thread.lastStop?.askedBy === "user" && thread.lastStop.seq !== seen
  const at = (status: "running" | "idle", lastStop: LastStop | null) => ({ status, lastStop, updatedAt: "" })
  const stopped = at("idle", { seq: NOW, reason: "stopped", askedBy: "user", askedAt: 7 })
  const own = at("running", nextStop(stopped, { status: "running", startsItself: true }, NOW + 10))
  const ended = at("idle", nextStop(own, { status: "idle" }, NOW + 20))
  expect(ended.lastStop).toEqual(stopped.lastStop)
  expect([oldClientRefuses(ended, NOW), stoppedSince(ended, NOW)]).toEqual([false, false])

  const pressedAgain = at("running", { ...own.lastStop!, askedAt: NOW + 15 })
  const endedAgain = at("idle", nextStop(pressedAgain, { status: "idle" }, NOW + 20))
  expect([oldClientRefuses(endedAgain, NOW), stoppedSince(endedAgain, NOW)]).toEqual([true, true])
})

test("a message between two presses of Stop stays held when the clock was set back", () => {
  const pressedTwice = {
    status: "running" as const,
    lastStop: { ...stop(null, "user", NOW * 5), askedAt: NOW * 5 + 2 },
  }
  const ended = { status: "idle" as const, lastStop: nextStop(pressedTwice, { status: "idle" }, NOW) }
  expect([NOW * 5, NOW * 5 + 1, NOW * 5 + 2].map((seen) => stoppedSince(ended, seen))).toEqual([true, true, false])
})

test("a press of Stop keeps its own time until the user's next turn", () => {
  const pressed = { status: "running" as const, lastStop: { ...stop(null, "user"), askedAt: 7 } }
  const ended = { status: "idle" as const, lastStop: nextStop(pressed, { status: "idle" }, NOW) }
  expect(ended.lastStop).toEqual({ seq: NOW, reason: "stopped", askedBy: "user", askedAt: 7 })
  const own = nextStop(ended, { status: "running", startsItself: true }, NOW)
  expect(pressedStop({ lastStop: own })).toBe(7)
  expect(resetStop(ended.lastStop)).toEqual({ seq: NOW, reason: null, askedBy: "reset", askedAt: 7 })
  expect(nextStop(ended, { status: "running" }, NOW)).toEqual({ seq: NOW, reason: null, askedBy: null })
})

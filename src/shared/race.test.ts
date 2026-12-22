import { expect, it } from "vitest"
import type { Thread } from "./domain.ts"
import { raceContenders } from "./race.ts"

const thread = (id: string, patch: Partial<Thread>): Thread =>
  ({ id, raceId: "r1", status: "idle", createdAt: "2026-12-01T00:00:00.000Z", ...patch }) as Thread

it("lists the live runs of a race, oldest first", () => {
  const threads = [
    thread("b", { createdAt: "2026-12-01T00:00:02.000Z" }),
    thread("a", { createdAt: "2026-12-01T00:00:01.000Z" }),
    thread("c", { status: "archived" }),
    thread("d", { raceId: "r2" }),
    thread("e", { raceId: null }),
  ]
  expect(raceContenders(Object.fromEntries(threads.map((t) => [t.id, t])), "r1").map(({ id }) => id)).toEqual([
    "a",
    "b",
  ])
})

it("lists nothing for a thread outside a race", () => {
  expect(raceContenders({ a: thread("a", { raceId: null }) }, null)).toEqual([])
})

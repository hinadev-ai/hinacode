import type { Thread } from "@shared/domain.ts"
import { ThreadStatus } from "@shared/domain.ts"
import type { Outcome, PullRequestAttention } from "@shared/threadStatus.ts"
import { describe, expect, it, vi } from "vitest"
import type { RequestKind } from "./home-summary"

vi.mock("@/lib/connection", async () => ({ call: (await import("@/stores/testing")).fakeCall([]) }))

const { answeredOnHome, doneToday, homeGroups } = await import("./home-groups")
const { rowStatus } = await import("./row-reason")

const at = (hour: number, day = 8) => new Date(2026, 10, day, hour, 0).toISOString()

const thread = (id: string, status: ThreadStatus, fields: Partial<Thread> = {}) =>
  ({ id, status, updatedAt: at(12), turnEndedAt: at(12), createdBy: "user", createdAt: at(1), pinnedAt: null, settledAt: null, ...fields }) as Thread

const ids = (threads: readonly Thread[]) => threads.map(({ id }) => id)

const quiet = { requests: new Map<string, RequestKind>(), unseen: {}, attentions: new Map<string, PullRequestAttention>() }

const requests = [undefined, "approval", "question", "secret"] as const
const outcomes = [undefined, "completed", "failed"] as const
const attentions = [undefined, "conflicting", "checksFailing", "changesRequested"] as const

const everyCombination = () => {
  const threads: Thread[] = []
  const signals = {
    requests: new Map<string, RequestKind>(),
    unseen: {} as Record<string, Outcome>,
    attentions: new Map<string, PullRequestAttention>(),
  }
  for (const status of ThreadStatus.literals)
    for (const request of requests)
      for (const outcome of outcomes)
        for (const attention of attentions)
          for (const [pinnedAt, settledAt] of [
            [null, null],
            [at(1), null],
            [null, at(1)],
          ] as const) {
            if (status === "draft") continue
            const id = [status, request, outcome, attention, pinnedAt && "pinned", settledAt && "settled"].join("/")
            threads.push(thread(id, status, { pinnedAt, settledAt }))
            if (request !== undefined) signals.requests.set(id, request)
            if (outcome !== undefined) signals.unseen[id] = outcome
            if (attention !== undefined) signals.attentions.set(id, attention)
          }
  return { threads, signals }
}

describe("homeGroups", () => {
  it("counts exactly the threads that open the inbox with a reason, in every state", () => {
    const { threads, signals } = everyCombination()
    const { needsYou, inbox, pinned, settled } = homeGroups(threads, signals)
    const hasReason = (listed: Thread) => rowStatus(listed, signals).reason !== null

    expect(needsYou.length).toBeGreaterThan(0)
    expect(inbox.slice(0, needsYou.length)).toEqual(needsYou)
    expect(needsYou.every(hasReason)).toBe(true)
    expect([...inbox.slice(needsYou.length), ...pinned].filter(hasReason)).toEqual([])
    expect(settled.filter((listed) => needsYou.includes(listed))).toEqual([])
    expect(new Set([...inbox, ...pinned, ...settled]).size).toBe(inbox.length + pinned.length + settled.length)
  })

  it("lists what needs the user newest first, then running threads, then the rest", () => {
    const threads = [
      thread("run", "running", { updatedAt: at(15) }),
      thread("resting", "idle", { updatedAt: at(14) }),
      thread("limited", "limited", { updatedAt: at(9) }),
      thread("checks", "idle", { updatedAt: at(10) }),
      thread("pinned ask", "awaiting_approval", { updatedAt: at(11), pinnedAt: at(1) }),
      thread("pinned", "idle", { pinnedAt: at(2) }),
    ]
    const groups = homeGroups(threads, { ...quiet, attentions: new Map([["checks", "checksFailing"]]) })
    expect(ids(groups.inbox)).toEqual(["pinned ask", "checks", "limited", "run", "resting"])
    expect(ids(groups.pinned)).toEqual(["pinned"])
  })

  it("gives a card only to threads the phone can answer or continue", () => {
    const signals = { ...quiet, requests: new Map([["asks", "question"]] as const), unseen: { failed: "failed" } as const }
    const threads = [
      thread("asks", "running"),
      thread("waits", "awaiting_approval"),
      thread("cut", "interrupted"),
      thread("limited", "limited"),
      thread("failed", "idle"),
    ]
    const { needsYou } = homeGroups(threads, signals)
    expect(ids(needsYou)).toHaveLength(5)
    expect(ids(needsYou.filter((listed) => answeredOnHome(listed, signals)))).toEqual(["asks", "waits", "cut"])
  })
})

describe("doneToday", () => {
  it("counts turns that ended since local midnight and leaves out failed turns and threads that need the user", () => {
    const checks = thread("checks", "idle")
    const threads = [
      thread("midnight", "idle", { turnEndedAt: at(0) }),
      thread("yesterday", "idle", { turnEndedAt: at(23, 7) }),
      thread("never ran", "idle", { turnEndedAt: null }),
      thread("running", "running"),
      thread("failed", "idle", { lastStop: { seq: 1, reason: "failed", askedBy: null, failures: 1 } }),
      checks,
    ]
    expect(doneToday(threads, [checks], Date.parse(at(15)))).toBe(1)
  })
})

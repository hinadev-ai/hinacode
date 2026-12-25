import type { Thread, ThreadStatus } from "@shared/domain.ts"
import type { Outcome, PullRequestAttention } from "@shared/threadStatus.ts"
import { describe, expect, it } from "vitest"
import type { RequestKind } from "./home-summary"
import { byAttention, type RowSignals, rowStatus } from "./row-reason"

const thread = (id: string, status: ThreadStatus) => ({ id, status }) as Thread

const signals = ({
  requests = {},
  unseen = {},
  attentions = {},
}: {
  requests?: Record<string, RequestKind>
  unseen?: Record<string, Outcome>
  attentions?: Record<string, PullRequestAttention>
} = {}): RowSignals => ({
  requests: new Map(Object.entries(requests)),
  unseen,
  attentions: new Map(Object.entries(attentions)),
})

const reason = (status: ThreadStatus, known?: Parameters<typeof signals>[0]) =>
  rowStatus(thread("t", status), signals(known)).reason?.label

describe("rowStatus", () => {
  it("tells an approval, a question and a secret apart", () => {
    expect(reason("awaiting_approval", { requests: { t: "approval" } })).toBe("Awaiting approval")
    expect(reason("awaiting_approval", { requests: { t: "question" } })).toBe("Has a question")
    expect(reason("awaiting_approval", { requests: { t: "secret" } })).toBe("Needs a secret")
  })

  it("says only that it waits until the phone has read the request", () => {
    expect(reason("awaiting_approval")).toBe("Needs you")
  })

  it("trusts a request that arrives before the status does", () => {
    expect(reason("running", { requests: { t: "question" } })).toBe("Has a question")
  })

  it("says why a stopped thread stopped", () => {
    expect(reason("interrupted")).toBe("Interrupted")
    expect(reason("limited")).toBe("Usage limit reached")
    expect(reason("idle", { unseen: { t: "failed" } })).toBe("Failed")
  })

  it("names the pull request problem, also on a turn that finished unseen", () => {
    expect(reason("idle", { attentions: { t: "checksFailing" } })).toBe("Checks failing")
    expect(reason("idle", { attentions: { t: "changesRequested" } })).toBe("Changes requested")
    expect(reason("idle", { attentions: { t: "conflicting" }, unseen: { t: "completed" } })).toBe("Conflicts")
  })

  it("gives no reason when there is nothing to do", () => {
    expect(reason("idle")).toBeUndefined()
    expect(reason("idle", { unseen: { t: "completed" } })).toBeUndefined()
    expect(reason("running", { attentions: { t: "checksFailing" } })).toBeUndefined()
    expect(reason("archived", { attentions: { t: "checksFailing" } })).toBeUndefined()
  })
})

describe("byAttention", () => {
  it("lists threads that need the user, then running ones, and keeps the given order within each", () => {
    const threads = [
      thread("run a", "running"),
      thread("finished", "idle"),
      thread("limited", "limited"),
      thread("run b", "running"),
      thread("checks", "idle"),
      thread("resting", "idle"),
      thread("asks", "awaiting_approval"),
    ]
    const known = signals({ attentions: { checks: "checksFailing" }, unseen: { finished: "completed" } })
    expect(byAttention(threads, known).map(({ id }) => id)).toEqual([
      "limited",
      "checks",
      "asks",
      "run a",
      "run b",
      "finished",
      "resting",
    ])
  })
})

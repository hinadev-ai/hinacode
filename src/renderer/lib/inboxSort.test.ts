import { describe, expect, test } from "@effect/vitest"
import type { Thread } from "../../shared/domain.ts"
import type { RowState } from "../../shared/threadStatus.ts"
import {
  groupInboxByProject,
  mostUrgentRowState,
  partitionInboxByStatus,
  rowUrgencyRank,
  sortInboxThreads,
} from "./inboxSort.ts"

interface ThreadSpec {
  readonly id: string
  readonly projectId?: string
  readonly updatedAt?: string
  readonly createdAt?: string
  readonly snoozedUntil?: string | null
  readonly status?: Thread["status"]
}

const makeThread = ({
  id,
  projectId = "proj-a",
  updatedAt = "2026-01-01T10:00:00.000Z",
  createdAt = "2026-01-01T09:00:00.000Z",
  snoozedUntil = null,
  status = "idle",
}: ThreadSpec) => ({ id, projectId, updatedAt, createdAt, snoozedUntil, status }) as Thread

const ids = (threads: ReadonlyArray<Thread>) => threads.map((thread) => thread.id)

describe("inboxSort", () => {
  test("rowUrgencyRank orders all row states from most urgent to least urgent", () => {
    const ordered: ReadonlyArray<RowState> = [
      "awaiting_approval",
      "interrupted",
      "limited",
      "unseen_failed",
      "unseen_completed",
      "pr_conflicting",
      "pr_checksFailing",
      "pr_changesRequested",
      "running",
      "background",
      "idle",
      "draft",
      "archived",
    ]
    for (let index = 0; index < ordered.length - 1; index += 1) {
      const current = ordered[index]
      const next = ordered[index + 1]
      if (current === undefined || next === undefined) throw new Error("Expected ordered row states")
      expect(rowUrgencyRank(current)).toBeGreaterThan(rowUrgencyRank(next))
    }
  })

  test("mostUrgentRowState returns the highest ranked state and defaults to idle when empty", () => {
    expect(mostUrgentRowState([])).toBe("idle")
    expect(mostUrgentRowState(["idle", "running", "background"])).toBe("running")
    expect(mostUrgentRowState(["pr_changesRequested", "awaiting_approval", "unseen_completed"])).toBe(
      "awaiting_approval",
    )
    expect(mostUrgentRowState(["archived", "draft"])).toBe("draft")
  })

  test("priority sort orders by tier, urgency rank within attention, and lastActivity descending", () => {
    const idleNew = makeThread({ id: "idle-new", updatedAt: "2026-01-01T15:00:00.000Z" })
    const runningOld = makeThread({ id: "running-old", updatedAt: "2026-01-01T11:00:00.000Z" })
    const backgroundNew = makeThread({ id: "bg-new", updatedAt: "2026-01-01T14:00:00.000Z" })
    const approvalOld = makeThread({ id: "approval-old", updatedAt: "2026-01-01T08:00:00.000Z" })
    const approvalNew = makeThread({ id: "approval-new", updatedAt: "2026-01-01T12:00:00.000Z" })
    const prConflict = makeThread({ id: "pr-conflict", updatedAt: "2026-01-01T16:00:00.000Z" })
    const unseenFailed = makeThread({ id: "unseen-failed", updatedAt: "2026-01-01T10:00:00.000Z" })

    const states: Record<string, RowState> = {
      "idle-new": "idle",
      "running-old": "running",
      "bg-new": "background",
      "approval-old": "awaiting_approval",
      "approval-new": "awaiting_approval",
      "pr-conflict": "pr_conflicting",
      "unseen-failed": "unseen_failed",
    }

    const sorted = sortInboxThreads(
      [idleNew, runningOld, backgroundNew, approvalOld, approvalNew, prConflict, unseenFailed],
      (thread) => states[thread.id] ?? "idle",
      "priority",
    )

    expect(ids(sorted)).toStrictEqual([
      "approval-new",
      "approval-old",
      "unseen-failed",
      "pr-conflict",
      "bg-new",
      "running-old",
      "idle-new",
    ])
  })

  test("activity sort orders by lastActivity descending including woke snoozedUntil", () => {
    const a = makeThread({ id: "a", updatedAt: "2026-01-01T10:00:00.000Z" })
    const b = makeThread({ id: "b", updatedAt: "2026-01-01T09:00:00.000Z", snoozedUntil: "2026-01-01T14:00:00.000Z" })
    const c = makeThread({ id: "c", updatedAt: "2026-01-01T12:00:00.000Z" })

    const sorted = sortInboxThreads([a, b, c], () => "idle", "activity")
    expect(ids(sorted)).toStrictEqual(["b", "c", "a"])
  })

  test("created sort orders by createdAt descending", () => {
    const older = makeThread({
      id: "older",
      createdAt: "2026-01-01T08:00:00.000Z",
      updatedAt: "2026-01-05T10:00:00.000Z",
    })
    const newest = makeThread({
      id: "newest",
      createdAt: "2026-01-03T08:00:00.000Z",
      updatedAt: "2026-01-03T08:00:00.000Z",
    })
    const middle = makeThread({
      id: "middle",
      createdAt: "2026-01-02T08:00:00.000Z",
      updatedAt: "2026-01-04T08:00:00.000Z",
    })

    const sorted = sortInboxThreads([older, newest, middle], () => "idle", "created")
    expect(ids(sorted)).toStrictEqual(["newest", "middle", "older"])
  })

  test("partitionInboxByStatus buckets threads into attention, working, and ready preserving order", () => {
    const threads = [
      makeThread({ id: "a1" }),
      makeThread({ id: "w1" }),
      makeThread({ id: "r1" }),
      makeThread({ id: "a2" }),
      makeThread({ id: "w2" }),
      makeThread({ id: "r2" }),
    ]
    const states: Record<string, RowState> = {
      a1: "awaiting_approval",
      a2: "pr_checksFailing",
      w1: "running",
      w2: "background",
      r1: "idle",
      r2: "draft",
    }

    const buckets = partitionInboxByStatus(threads, (thread) => states[thread.id] ?? "idle")
    expect(ids(buckets.attention)).toStrictEqual(["a1", "a2"])
    expect(ids(buckets.working)).toStrictEqual(["w1", "w2"])
    expect(ids(buckets.ready)).toStrictEqual(["r1", "r2"])
  })

  test("groupInboxByProject groups by projectId preserving first-seen order and intra-project order", () => {
    const threads = [
      makeThread({ id: "t1", projectId: "p-beta" }),
      makeThread({ id: "t2", projectId: "p-alpha" }),
      makeThread({ id: "t3", projectId: "p-beta" }),
      makeThread({ id: "t4", projectId: "p-gamma" }),
      makeThread({ id: "t5", projectId: "p-alpha" }),
    ]
    const names: Record<string, string> = {
      "p-alpha": "Alpha",
      "p-beta": "Beta",
      "p-gamma": "Gamma",
    }

    const grouped = groupInboxByProject(threads, (projectId) => names[projectId] ?? projectId)
    expect(grouped.map((bucket) => [bucket.id, bucket.label, ids(bucket.threads)])).toStrictEqual([
      ["p-beta", "Beta", ["t1", "t3"]],
      ["p-alpha", "Alpha", ["t2", "t5"]],
      ["p-gamma", "Gamma", ["t4"]],
    ])
  })
})

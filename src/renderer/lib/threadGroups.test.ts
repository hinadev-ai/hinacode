import { describe, expect, test } from "@effect/vitest"
import type { ThreadGroup, ThreadGroups } from "../../shared/domain.ts"
import {
  assignThreadGroup,
  createThreadGroup,
  deleteThreadGroup,
  moveThreadGroup,
  partitionByThreadGroups,
  renameThreadGroup,
  setThreadGroupCollapsed,
  setThreadGroupColor,
} from "./threadGroups.ts"

const empty: ThreadGroups = { groups: [], groupOf: {} }
const release: ThreadGroup = { id: "release", name: "Release", color: "blue", collapsed: false }
const triage: ThreadGroup = { id: "triage", name: "Bug triage", color: "rose", collapsed: false }
const two = createThreadGroup(createThreadGroup(empty, release, ["t1"]), triage, ["t2"])

const thread = (id: string) => ({ id })
const ids = (threads: ReadonlyArray<{ readonly id: string }>) => threads.map((item) => item.id)

describe("thread groups", () => {
  test("a new group goes last and assigns any initial threads", () => {
    expect(two).toStrictEqual({
      groups: [release, triage],
      groupOf: { t1: "release", t2: "triage" },
    })
    const emptyGroup: ThreadGroup = { id: "scratch", name: "Scratch", color: "default", collapsed: false }
    expect(createThreadGroup(empty, emptyGroup)).toStrictEqual({
      groups: [emptyGroup],
      groupOf: {},
    })
  })

  test("assigning moves a thread between groups or removes it", () => {
    const moved = assignThreadGroup(two, "t1", "triage")
    expect(moved.groupOf).toStrictEqual({ t1: "triage", t2: "triage" })
    expect(assignThreadGroup(moved, "t1", null).groupOf).toStrictEqual({ t2: "triage" })
  })

  test("rename, recolor, and collapse touch only the target group", () => {
    const updated = setThreadGroupCollapsed(
      setThreadGroupColor(renameThreadGroup(two, "triage", "Auth"), "triage", "purple"),
      "release",
      true,
    )
    expect(updated.groups).toStrictEqual([
      { ...release, collapsed: true },
      { ...triage, name: "Auth", color: "purple" },
    ])
  })

  test("moving a group swaps with its neighbor and clamps at boundaries", () => {
    expect(moveThreadGroup(two, "triage", -1).groups).toStrictEqual([triage, release])
    expect(moveThreadGroup(two, "release", -1)).toBe(two)
    expect(moveThreadGroup(two, "triage", 1)).toBe(two)
    expect(moveThreadGroup(two, "missing", 1)).toBe(two)
  })

  test("deleting a group ungroups its threads", () => {
    expect(deleteThreadGroup(two, "release")).toStrictEqual({
      groups: [triage],
      groupOf: { t2: "triage" },
    })
  })

  test("partitionByThreadGroups preserves group order, thread order, and keeps empty groups", () => {
    const state = createThreadGroup(two, { id: "idle-group", name: "Idle", color: "green", collapsed: false }, ["gone"])
    const partitioned = partitionByThreadGroups([thread("t2"), thread("loose"), thread("t1")], state)
    expect(partitioned.grouped.map(({ group, threads }) => [group.id, ids(threads)])).toStrictEqual([
      ["release", ["t1"]],
      ["triage", ["t2"]],
      ["idle-group", []],
    ])
    expect(ids(partitioned.ungrouped)).toStrictEqual(["loose"])
  })

  test("a thread pointing at a deleted group falls back to ungrouped", () => {
    const partitioned = partitionByThreadGroups([thread("t1")], { groups: [], groupOf: { t1: "deleted" } })
    expect(ids(partitioned.ungrouped)).toStrictEqual(["t1"])
  })
})

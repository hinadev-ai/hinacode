import { describe, expect, test } from "@effect/vitest"
import { groupByDay } from "./dayGroups.ts"

const now = new Date(2026, 11, 3, 9, 30).getTime()
const at = (month: number, date: number, hours = 12) => new Date(2026, month, date, hours).toISOString()

describe("groupByDay", () => {
  test("splits newest-first items into calendar buckets", () => {
    const items = [
      at(11, 3, 8),
      at(11, 3, 0),
      at(11, 2, 23),
      at(11, 2, 1),
      at(11, 1),
      at(10, 27),
      at(10, 26),
      at(10, 4),
      at(10, 3),
      at(9, 30),
    ]
    const groups = groupByDay(items, (iso) => iso, now)
    expect(groups.map((group) => [group.bucket, group.items.length])).toEqual([
      [{ kind: "today" }, 2],
      [{ kind: "yesterday" }, 2],
      [{ kind: "week" }, 2],
      [{ kind: "month" }, 2],
      [{ kind: "older", year: 2026, month: 10 }, 1],
      [{ kind: "older", year: 2026, month: 9 }, 1],
    ])
  })

  test("gives each bucket a distinct key", () => {
    const groups = groupByDay([at(11, 3), at(10, 1), at(9, 1)], (iso) => iso, now)
    expect(groups.map((group) => group.key)).toEqual(["today", "older-2026-10", "older-2026-9"])
  })

  test("counts a time later today as today", () => {
    expect(groupByDay([at(11, 3, 23)], (iso) => iso, now)[0]?.bucket).toEqual({ kind: "today" })
  })
})

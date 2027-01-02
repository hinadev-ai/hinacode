import { formatRange } from "@hinacode/artifacts/sheet-model"
import { expect, test } from "vitest"
import { createAgentHighlights, groupCells } from "./agentHighlights.ts"

test("neighbouring cells share one outline", () => {
  const ranges = groupCells(["B2", "A1", "B1", "A2", "D4", "A3", "D5"]).map(formatRange)
  expect(ranges.toSorted()).toEqual(["A1:B2", "A3", "D4:D5"])
})

test("outlines only the open tab's cells, and keeps the others for when their tab opens", () => {
  let active = "budget"
  const drawn = new Set<string>()
  const sheet = {
    getSheetId: () => active,
    getRange: (range: string) => ({
      highlight: () => {
        const outline = `${active}!${range}`
        drawn.add(outline)
        return { dispose: () => drawn.delete(outline) }
      },
    }),
  }
  const highlights = createAgentHighlights({ getActiveSheet: () => sheet } as unknown as Parameters<
    typeof createAgentHighlights
  >[0])

  highlights.add([
    { tabId: "budget", address: "A4" },
    { tabId: "summary", address: "B1" },
  ])
  expect([...drawn]).toEqual(["budget!A4"])

  active = "summary"
  highlights.draw()
  expect([...drawn]).toEqual(["summary!B1"])

  highlights.drop([{ tabId: "summary", address: "B1" }])
  expect([...drawn]).toEqual([])
  expect(highlights.count()).toBe(1)
})

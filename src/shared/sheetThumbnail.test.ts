import { expect, test } from "vitest"
import type { ArtifactComment, SheetWorkbook } from "./artifact.ts"
import { artifactFeedbackPrompt } from "./artifactFeedback.ts"
import { sheetPreview } from "./sheetThumbnail.ts"

test("extracts sheet tabs and a compact cell sample", () => {
  const workbook: SheetWorkbook = {
    tabs: [
      {
        id: "budget",
        name: "Budget",
        cells: {
          A1: { input: "Team" },
          B1: { input: "Spent" },
          A2: { input: "Design" },
          B2: { input: "=100+200", value: 300 },
        },
      },
      { id: "notes", name: "Notes", cells: { A1: { input: "OK" } } },
    ],
    activeTab: "budget",
  }

  expect(sheetPreview(workbook)).toEqual({
    tabs: [
      { name: "Budget", rows: 2, columns: 2 },
      { name: "Notes", rows: 1, columns: 1 },
    ],
    sample: [
      ["Team", "Spent"],
      ["Design", "300"],
    ],
  })
})

test("formats feedback prompts for cell-anchored sheet comments", () => {
  const comment: ArtifactComment = {
    id: "c_1",
    anchor: { kind: "cells", tab: "Budget", range: "B2:B4" },
    resolved: false,
    messages: [
      {
        id: "m_1",
        author: { kind: "developer" },
        body: "Use a SUM formula here.",
        createdAt: "2026-12-24T00:00:00.000Z",
      },
    ],
    createdAt: "2026-12-24T00:00:00.000Z",
    updatedAt: "2026-12-24T00:00:00.000Z",
  }

  const prompt = artifactFeedbackPrompt({
    artifact: { id: "sheet-1", kind: "sheet", title: "Q1 Budget" },
    comment,
    cells: "  B2: 42000\n  B3: 96000",
  })

  expect(prompt).toContain('Comment on sheet "Q1 Budget" (artifact sheet-1, comment c_1):')
  expect(prompt).toContain("About Budget!B2:B4:")
  expect(prompt).toContain("B2: 42000")
  expect(prompt).toContain("publish_sheet")
})

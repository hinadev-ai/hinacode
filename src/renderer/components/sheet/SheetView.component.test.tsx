import { StrictMode, Suspense } from "react"
import { Schema } from "effect"
import { beforeEach, expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { Artifact, ArtifactFeedback, SheetContent, SheetWorkbook } from "../../../shared/artifact.ts"
import { type HinacodeBridge, type PushEvent, RpcMethods } from "../../../shared/contract.ts"
import { defaultClientSettings, type Thread } from "../../../shared/domain.ts"
import "../../index.css"
import { savePending } from "../../lib/pendingSaves.ts"
import { useArtifacts } from "../../stores/artifacts.ts"
import { ArtifactsView } from "../sidePanel/ArtifactsView.tsx"
import { liveSheet, liveSheetKey } from "./liveSheets.ts"
import { SheetView } from "./SheetView.tsx"

const INITIAL_WORKBOOK: SheetWorkbook = {
  tabs: [
    {
      id: "budget",
      name: "Budget",
      frozenRows: 1,
      cells: {
        A1: { input: "Team", format: { bold: true } },
        B1: { input: "Spent", format: { bold: true } },
        A2: { input: "Design" },
        B2: { input: 42000, format: { number: "$#,##0" } },
        A3: { input: "Total", format: { bold: true } },
        B3: { input: "=SUM(B2:B2)", value: 42000, format: { number: "$#,##0" } },
      },
    },
    {
      id: "summary",
      name: "Summary",
      cells: {
        A1: { input: "Grand Total" },
        B1: { input: "=Budget!B3", value: 42000 },
      },
    },
  ],
  activeTab: "budget",
}

type Saved = { baseRevision: number; workbook: SheetWorkbook }
type CommentPayload = { anchor: { kind: string; tab: string; range: string }; body: string }

let sheetId = "sheet-0"
let stored: SheetContent = { version: 1, revision: 1, workbook: INITIAL_WORKBOOK }
let saves: Array<Saved> = []
let comments: Array<CommentPayload> = []
let feedback: ArtifactFeedback = { comments: [] }
const listeners = new Set<(event: typeof PushEvent.Encoded) => void>()

const sheetAt = (revision: number): Artifact => ({
  id: sheetId,
  kind: "sheet",
  title: "Q1 Budget",
  entry: "workbook.sheet.json",
  version: revision,
  revision,
  files: [{ path: "workbook.sheet.json", type: "application/json", size: 100 }],
  createdAt: "2026-12-24T00:00:00.000Z",
  updatedAt: "2026-12-24T00:00:00.000Z",
  threadId: "t-1",
})

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "artifacts.list") return { result: [sheetAt(stored.revision)] }
    if (method === "artifacts.readSheet") return { result: stored }
    if (method === "artifacts.saveSheet") {
      const save = payload as Saved
      if (save.baseRevision < stored.revision) return { result: { type: "conflict", ...stored } }
      saves.push(save)
      stored = { version: stored.version + 1, revision: stored.revision + 1, workbook: save.workbook }
      return { result: { type: "saved", version: stored.version, revision: stored.revision } }
    }
    if (method === "artifacts.comment") {
      comments.push(payload as CommentPayload)
      return { result: { comments: [] } }
    }
    if (method === "artifacts.feedback") return { result: feedback }
    if (method === "environments.list") return { result: { clouds: [] } }
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const thread = { id: "t-1" } as Thread

const push = (event: typeof PushEvent.Encoded) => {
  for (const listener of listeners) listener(event)
}

beforeEach(({ task }) => {
  sheetId = `sheet-${task.id}`
  stored = { version: 1, revision: 1, workbook: INITIAL_WORKBOOK }
  saves = []
  comments = []
  feedback = { comments: [] }
  useArtifacts.getState().select(thread.id, sheetId)
  push({ type: "artifact.updated", artifact: sheetAt(1) })
})

const openSheet = async (width = 760) => {
  const view = await render(
    <div style={{ width, height: 600, display: "flex", flexDirection: "column" }}>
      <ArtifactsView thread={thread} />
    </div>,
  )
  await expect.element(page.getByRole("textbox", { name: "Formula bar" })).toBeInTheDocument()
  await expect.poll(() => document.querySelector("[data-sheet-grid] canvas") !== null, { timeout: 15_000 }).toBe(true)
  return view
}

test("renders formula bar, floating dock, and sheet tabs and saves edits via formula bar", async () => {
  await openSheet()

  await expect.element(page.getByRole("tab", { name: "Budget" })).toHaveAttribute("aria-selected", "true")
  await expect.element(page.getByRole("tab", { name: "Summary" })).toBeInTheDocument()
  await expect.element(page.getByRole("textbox", { name: "Formula bar" })).toHaveValue("Team")

  const nameBox = page.getByRole("textbox", { name: "Cell or range address" })
  await nameBox.click()
  await userEvent.keyboard("B2{Enter}")
  await expect.element(page.getByRole("textbox", { name: "Formula bar" })).toHaveValue("42000")
  await expect.element(page.getByRole("button", { name: "Decrease decimals" })).toBeInTheDocument()

  const formulaBar = page.getByRole("textbox", { name: "Formula bar" })
  await formulaBar.click()
  await userEvent.clear(formulaBar)
  await userEvent.keyboard("50000{Enter}")

  await expect.poll(() => saves.length, { timeout: 3000 }).toBe(1)
  expect(saves[0]?.baseRevision).toBe(1)
  expect(saves[0]?.workbook.tabs[0]?.cells["B2"]?.input).toBe(50000)
})

test("opens inline Ask popover above the floating dock and sends a cells-anchored comment", async () => {
  await openSheet()

  const nameBox = page.getByRole("textbox", { name: "Cell or range address" })
  await nameBox.click()
  await userEvent.keyboard("B2:B3{Enter}")

  await page.getByRole("button", { name: "Ask" }).click()
  await expect.element(page.getByText("Budget!B2:B3")).toBeInTheDocument()
  await userEvent.keyboard("Add a 10% buffer{Enter}")

  await expect.poll(() => comments.length, { timeout: 3000 }).toBe(1)
  expect(comments[0]).toMatchObject({
    anchor: { kind: "cells", tab: "Budget", range: "B2:B3" },
    body: "Add a 10% buffer",
  })
})

test("highlights agent-edited cells and clears only the cell the developer edits", async () => {
  await openSheet()

  stored = {
    version: 2,
    revision: 2,
    workbook: {
      ...INITIAL_WORKBOOK,
      tabs: [
        {
          ...INITIAL_WORKBOOK.tabs[0]!,
          cells: {
            ...INITIAL_WORKBOOK.tabs[0]!.cells,
            B2: { input: 48000, format: { number: "$#,##0" } },
            A4: { input: "Infra" },
          },
        },
        INITIAL_WORKBOOK.tabs[1]!,
      ],
    },
  }
  push({ type: "artifact.updated", artifact: sheetAt(2) })

  await expect.element(page.getByText("Agent updated 2")).toBeInTheDocument()

  const nameBox = page.getByRole("textbox", { name: "Cell or range address" })
  await nameBox.click()
  await userEvent.keyboard("B2{Enter}")

  const formulaBar = page.getByRole("textbox", { name: "Formula bar" })
  await formulaBar.click()
  await userEvent.clear(formulaBar)
  await userEvent.keyboard("49000{Enter}")

  await expect.element(page.getByText("Agent updated 1")).toBeInTheDocument()
})

test("keeps the spreadsheet canvas rendered and editable under StrictMode", async () => {
  await render(
    <StrictMode>
      <div style={{ width: 760, height: 600, display: "flex", flexDirection: "column" }}>
        <ArtifactsView thread={thread} />
      </div>
    </StrictMode>,
  )
  await expect.element(page.getByRole("textbox", { name: "Formula bar" })).toBeInTheDocument()
  await expect
    .poll(
      () =>
        [...document.querySelectorAll("[data-sheet-grid] canvas")].some(
          (canvas) => canvas.getBoundingClientRect().width > 100 && canvas.getBoundingClientRect().height > 100,
        ),
      { timeout: 10_000 },
    )
    .toBe(true)

  const formulaBar = page.getByRole("textbox", { name: "Formula bar" })
  await formulaBar.click()
  await userEvent.clear(formulaBar)
  await userEvent.keyboard("Updated{Enter}")

  await expect.poll(() => saves.length, { timeout: 3000 }).toBe(1)
  expect(saves[0]?.workbook.tabs[0]?.cells["A1"]?.input).toBe("Updated")
})

test("switches tabs and adds a new tab from the bottom tab bar", async () => {
  await openSheet()

  await page.getByRole("tab", { name: "Summary" }).click()
  await expect.element(page.getByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true")

  await page.getByRole("button", { name: "Add sheet" }).click()
  await expect.element(page.getByRole("tab", { name: "Sheet 3" })).toHaveAttribute("aria-selected", "true")
  await expect.poll(() => saves.length, { timeout: 3000 }).toBe(1)
  expect(saves[0]?.workbook.tabs).toHaveLength(3)
})

const formulaBar = () => page.getByRole("textbox", { name: "Formula bar" })

const select = async (range: string) => {
  await page.getByRole("textbox", { name: "Cell or range address" }).click()
  await userEvent.keyboard(`${range}{Enter}`)
}

const type = async (cell: string, value: string, key = "{Enter}") => {
  await select(cell)
  await formulaBar().click()
  await userEvent.clear(formulaBar())
  await userEvent.keyboard(`${value}${key}`)
}

const lastCell = (address: string, tab = 0) => saves.at(-1)?.workbook.tabs[tab]?.cells[address]

const publish = (workbook: SheetWorkbook) => {
  stored = { version: stored.version + 1, revision: stored.revision + 1, workbook }
  push({ type: "artifact.updated", artifact: sheetAt(stored.revision) })
}

test("saves the last edit before the window closes, without waiting for a pause", async () => {
  await openSheet()
  await type("A2", "Research")

  await savePending()

  expect(lastCell("A2")?.input).toBe("Research")
})

test("saves an edit once and recalculates the formulas that use it, on every tab", async () => {
  await openSheet()
  await type("B2", "50000")
  await expect.poll(() => lastCell("B3")?.value, { timeout: 5000 }).toBe(50000)
  await expect.poll(() => lastCell("B1", 1)?.value, { timeout: 5000 }).toBe(50000)
})

test("never saves an old result next to a new input when the window closes", async () => {
  await openSheet()
  await type("B2", "50000")

  await savePending()

  expect(lastCell("B2")?.input).toBe(50000)
  expect(lastCell("B3")?.value).not.toBe(42000)
  expect(lastCell("B1", 1)?.value).not.toBe(42000)
})

test("drops old results that come from an agent's edit made at the same time", async () => {
  await openSheet()
  await type("B2", "50000")
  const agentCells = { ...INITIAL_WORKBOOK.tabs[0]!.cells, B3: { input: "=SUM(B2:B2)*2", value: 84000 } }
  stored = {
    version: 2,
    revision: 2,
    workbook: { ...INITIAL_WORKBOOK, tabs: [{ ...INITIAL_WORKBOOK.tabs[0]!, cells: agentCells }] },
  }

  await savePending()

  expect(lastCell("B2")?.input).toBe(50000)
  expect(lastCell("B3")?.input).toBe("=SUM(B2:B2)*2")
  for (const { workbook } of saves) expect(workbook.tabs[0]!.cells["B3"]?.value).not.toBe(84000)
  await expect.poll(() => lastCell("B3")?.value, { timeout: 5000 }).toBe(100000)
})

test("saves no old result while a long calculation runs, and the new ones when it ends", async () => {
  const rows = 20_000
  const cells = Object.fromEntries(
    Array.from({ length: rows }, (_, row) => [`B${row + 1}`, { input: `=$A$1+${row}`, value: 1 + row }]),
  )
  stored = {
    ...stored,
    workbook: {
      tabs: [{ id: "budget", name: "Budget", cells: { A1: { input: 1 }, ...cells } }],
      activeTab: "budget",
    },
  }
  await openSheet()
  await type("A1", "2")
  await savePending()

  await expect.poll(() => lastCell(`B${rows}`)?.value, { timeout: 15_000 }).toBe(rows + 1)
  for (const { workbook } of saves) {
    const saved = workbook.tabs[0]!.cells
    expect(saved["A1"]?.input).toBe(2)
    expect([undefined, rows + 1]).toContain(saved[`B${rows}`]?.value)
  }
})

const IMPORTED: SheetWorkbook = {
  tabs: [
    {
      id: "budget",
      name: "Budget",
      cells: {
        A1: { input: 5 },
        B1: { input: "=A1*10" },
        C1: { input: "=MYUDF(A9)", value: 789, stale: true },
        D1: { input: "=MYUDF(A9)", value: 456 },
      },
    },
  ],
  activeTab: "budget",
}

test("opening a sheet calculates missing results and keeps the ones it cannot calculate", async () => {
  stored = { ...stored, workbook: IMPORTED }
  await openSheet()

  await expect.poll(() => lastCell("B1")?.value, { timeout: 5000 }).toBe(50)
  expect(lastCell("C1")).toEqual({ input: "=MYUDF(A9)", value: 789, stale: true })
  expect(lastCell("D1")).toEqual({ input: "=MYUDF(A9)", value: 456, stale: true })

  const nameBox = page.getByRole("textbox", { name: "Cell or range address" })
  await nameBox.click()
  await userEvent.keyboard("C1{Enter}")
  await expect.element(page.getByText("May be out of date")).toBeInTheDocument()
  await nameBox.click()
  await userEvent.keyboard("B1{Enter}")
  await expect.element(page.getByText("May be out of date")).not.toBeInTheDocument()

  await type("C1", "3")
  await expect.poll(() => lastCell("C1"), { timeout: 3000 }).toEqual({ input: 3 })
})

const LINKED: SheetWorkbook = {
  tabs: [
    {
      id: "budget",
      name: "Budget",
      cells: {
        A1: { input: 5 },
        B1: { input: "=[1]Other!A1+A1", value: 7 },
        C1: { input: "=B1+A1", value: 12 },
        D1: { input: "=LET(x,A1,x+1)", value: 6 },
        E1: { input: "=MYUDF(A1)", value: 789 },
        F1: { input: "=E1+A1", value: 794 },
        G1: { input: "=A1*TaxRate", value: 12 },
        H1: { input: '=INDIRECT("E1")', value: 789 },
        I1: { input: "=LET(x,A1,x*TaxRate)", value: 12 },
      },
    },
  ],
  activeTab: "budget",
}

test("marks a result the grid cannot calculate, and what uses it, once its input changed", async () => {
  stored = { ...stored, workbook: LINKED }
  await openSheet()
  await type("A1", "6")

  await expect.poll(() => lastCell("D1")?.value, { timeout: 5000 }).toBe(7)
  expect(lastCell("B1")).toMatchObject({ value: 7, stale: true })
  expect(lastCell("C1")).toMatchObject({ value: 13, stale: true })
  expect(lastCell("D1")?.stale).toBeUndefined()
  expect(lastCell("E1")).toMatchObject({ value: 789, stale: true })
  expect(lastCell("F1")).toMatchObject({ value: 794, stale: true })
  expect(lastCell("G1")).toMatchObject({ value: 12, stale: true })
  expect(lastCell("H1")).toMatchObject({ value: 789, stale: true })
  expect(lastCell("I1")).toMatchObject({ value: 12, stale: true })

  await select("C1")
  await expect.element(page.getByText("May be out of date")).toBeInTheDocument()
})

const exported = () => liveSheet(liveSheetKey(undefined, sheetId))?.workbook().tabs[0]?.cells

test("exports an imported result with its mark after an agent changed its input", async () => {
  const cells = {
    A1: { input: 5 },
    B1: { input: "=MYUDF(A1)", value: 789 },
    C1: { input: "=[1]Other!A1", value: 7 },
  }
  stored = { ...stored, workbook: { tabs: [{ id: "budget", name: "Budget", cells }], activeTab: "budget" } }
  await openSheet()
  expect(exported()?.["B1"]).toEqual(cells.B1)

  publish({
    tabs: [
      {
        id: "budget",
        name: "Budget",
        cells: { A1: { input: 6 }, B1: { input: cells.B1.input }, C1: { input: cells.C1.input } },
      },
    ],
  })
  await expect.poll(() => exported()?.["A1"]?.input, { timeout: 3000 }).toBe(6)
  await expect.poll(() => exported()?.["B1"], { timeout: 3000 }).toEqual({ ...cells.B1, stale: true })
  await expect.poll(() => exported()?.["C1"], { timeout: 3000 }).toEqual({ ...cells.C1, stale: true })
  await select("B1")
  await expect.element(page.getByText("May be out of date")).toBeInTheDocument()
})

test("moving the selection with the arrow keys is not an edit", async () => {
  await openSheet()
  const grid = document.querySelector("[data-sheet-grid]")!
  const selected = page.getByRole("textbox", { name: "Cell or range address" })
  await expect
    .poll(
      async () => {
        await userEvent.click(grid, { position: { x: 90, y: 105 } })
        return (selected.element() as HTMLInputElement).value
      },
      { interval: 700, timeout: 10_000 },
    )
    .toBe("A4")
  await expect.poll(() => exported()?.["B3"]?.value).toBe(42000)

  await userEvent.keyboard("{ArrowDown}")
  expect(exported()?.["B3"]?.value).toBe(42000)
  await expect.element(selected).toHaveValue("A5")
})

test("keeps a mark that another window saved", async () => {
  stored = { ...stored, workbook: LINKED }
  await openSheet()
  const cells = LINKED.tabs[0]!.cells
  publish({ tabs: [{ ...LINKED.tabs[0]!, cells: { ...cells, B1: { ...cells["B1"]!, stale: true } } }] })
  await select("B1")
  await expect.element(page.getByText("May be out of date")).toBeInTheDocument()

  await type("A9", "note")
  await expect.poll(() => lastCell("A9")?.input, { timeout: 3000 }).toBe("note")
  expect(lastCell("B1")).toMatchObject({ value: 7, stale: true })
})

test("an unrelated edit keeps the results an older version saved", async () => {
  await openSheet()
  await type("A2", "Research")
  await expect.poll(() => lastCell("A2")?.input, { timeout: 3000 }).toBe("Research")
  expect(saves).toHaveLength(1)
  expect(lastCell("B3")).toEqual(INITIAL_WORKBOOK.tabs[0]!.cells["B3"])
})

test("keeps saved edits when the sheet is renamed", async () => {
  const titled = (title: string) => (
    <div style={{ width: 760, height: 600, display: "flex" }}>
      <Suspense>
        <SheetView threadId="t-1" artifact={{ ...sheetAt(1), title }} />
      </Suspense>
    </div>
  )
  const view = await render(titled("Q1 Budget"))
  await expect.poll(() => document.querySelector("[data-sheet-grid] canvas"), { timeout: 15_000 }).not.toBeNull()
  await type("A2", "Research")
  await expect.poll(() => lastCell("A2")?.input, { timeout: 3000 }).toBe("Research")

  await view.rerender(titled("Q2 Budget"))
  await type("A4", "After rename")
  await expect.poll(() => lastCell("A4")?.input, { timeout: 3000 }).toBe("After rename")
  expect(lastCell("A2")?.input).toBe("Research")
})

test("Escape cancels an edit, and leaving the formula bar writes the cell it started on", async () => {
  await openSheet()
  await type("A2", "Accidental", "{Escape}")
  await expect.element(formulaBar()).toHaveValue("Design")

  await type("A2", "Research", "")
  await page.getByRole("tab", { name: "Summary" }).click()
  await expect.poll(() => lastCell("A2")?.input, { timeout: 3000 }).toBe("Research")
  expect(lastCell("A1", 1)?.input).toBe("Grand Total")
  expect(saves.every((save) => save.workbook.tabs[0]?.cells["A2"]?.input !== "Accidental")).toBe(true)
})

test("underline and strikethrough toggle on their own, and resetting the fill removes it", async () => {
  await openSheet()
  await select("A2")
  await page.getByRole("button", { name: "Underline" }).click()
  await page.getByRole("button", { name: "Strikethrough" }).click()
  await expect.poll(() => lastCell("A2")?.format, { timeout: 3000 }).toEqual({ underline: true, strikethrough: true })
  await page.getByRole("button", { name: "Underline" }).click()
  await expect.poll(() => lastCell("A2")?.format, { timeout: 3000 }).toEqual({ strikethrough: true })

  await page.getByRole("button", { name: "Fill color" }).click()
  await page.getByRole("button", { name: "#fee2e2" }).click()
  await expect.poll(() => lastCell("A2")?.format?.fill, { timeout: 3000 }).toBe("#fee2e2")
  await page.getByRole("button", { name: "Fill color" }).click()
  await page.getByRole("button", { name: "Reset" }).click()
  await expect.poll(() => lastCell("A2")?.format, { timeout: 3000 }).toEqual({ strikethrough: true })
})

test("takes over everything the agent changed in an open sheet", async () => {
  await openSheet()
  const budget = INITIAL_WORKBOOK.tabs[0]!
  const agent: SheetWorkbook = {
    tabs: [
      INITIAL_WORKBOOK.tabs[1]!,
      {
        id: "budget",
        name: "Plan",
        frozenColumns: 1,
        widths: { "0": 220 },
        cells: { ...budget.cells, A1: { input: "Team" }, B3: { input: 7 }, A300: { input: "Far" } },
      },
      { id: "notes", name: "Notes", cells: { A1: { input: "New" } } },
    ],
    activeTab: "budget",
  }
  publish(agent)
  await expect.element(page.getByRole("tab", { name: "Notes" })).toBeInTheDocument()
  await expect.element(page.getByRole("tab", { name: "Plan" })).toHaveAttribute("aria-selected", "true")

  await type("C1", "mine")
  await expect.poll(() => lastCell("C1", 1)?.input, { timeout: 3000 }).toBe("mine")
  const saved = saves.at(-1)?.workbook.tabs
  expect(saved?.map((tab) => tab.name)).toEqual(["Summary", "Plan", "Notes"])
  expect(saved?.[1]).toMatchObject({ frozenColumns: 1, widths: { "0": 220 } })
  expect(saved?.[1]?.frozenRows).toBeUndefined()
  expect(saved?.[1]?.cells).toMatchObject({ A1: { input: "Team" }, B3: { input: 7 }, A300: { input: "Far" } })
  expect(saved?.[1]?.cells["A1"]?.format).toBeUndefined()
  expect(saved?.[1]?.cells["B3"]?.format).toBeUndefined()
  expect(saved?.[2]?.cells["A1"]?.input).toBe("New")
})

test("keeps an identifier with leading zeros as text, and clears a cell", async () => {
  await openSheet()
  await type("A2", "0050")
  await expect.poll(() => lastCell("A2")?.input, { timeout: 3000 }).toBe("0050")
  await type("B3", "")
  await expect.poll(() => lastCell("B3")?.input, { timeout: 3000 }).toBe("")
  await type("A2", "=1+1")
  await expect.poll(() => lastCell("A2"), { timeout: 3000 }).toEqual({ input: "=1+1", value: 2 })
})

test("opening a sheet leaves the focus alone, and typing on a clicked cell edits it", async () => {
  await render(<input aria-label="Message" />)
  const message = page.getByRole("textbox", { name: "Message" })
  await message.click()
  await openSheet()
  await userEvent.keyboard("hello")
  await expect.element(message).toHaveValue("hello")

  const grid = document.querySelector("[data-sheet-grid]")!
  const selected = page.getByRole("textbox", { name: "Cell or range address" })
  await expect
    .poll(
      async () => {
        await userEvent.click(grid, { position: { x: 90, y: 105 } })
        return (selected.element() as HTMLInputElement).value
      },
      { interval: 700, timeout: 10_000 },
    )
    .toBe("A4")
  await userEvent.keyboard("Infra{Enter}")
  await expect.poll(() => lastCell("A4")?.input, { timeout: 3000 }).toBe("Infra")
  await expect.element(message).toHaveValue("hello")
})

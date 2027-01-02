import { StrictMode, Suspense } from "react"
import { Schema } from "effect"
import { beforeEach, expect, onTestFinished, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { cleanup, render } from "vitest-browser-react"
import type { Artifact, ArtifactFeedback, SheetContent, SheetWorkbook } from "../../../shared/artifact.ts"
import { type HinacodeBridge, type PushEvent, RpcMethods } from "../../../shared/contract.ts"
import { defaultClientSettings, type Thread } from "../../../shared/domain.ts"
import "../../index.css"
import { savePending } from "../../lib/pendingSaves.ts"
import { useArtifacts } from "../../stores/artifacts.ts"
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogTitle } from "../ui/alert-dialog.tsx"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select.tsx"
import { ArtifactsHeader, ArtifactsView } from "../sidePanel/ArtifactsView.tsx"
import { workbookFromXlsx, workbookToCsv, workbookToXlsx } from "../../../../packages/artifacts/src/sheetXlsx.ts"
import { liveSheet, liveSheetKey, registerLiveSheet } from "./liveSheets.ts"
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
let exports: Array<{ format: string; tabId?: string }> = []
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
      saves.push(save)
      stored = { version: stored.version + 1, revision: stored.revision + 1, workbook: save.workbook }
      return { result: { type: "saved", version: stored.version, revision: stored.revision } }
    }
    if (method === "artifacts.comment") {
      comments.push(payload as CommentPayload)
      return { result: { comments: [] } }
    }
    if (method === "artifacts.export") {
      exports.push(payload as (typeof exports)[number])
      return { result: null }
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

beforeEach(async ({ task }) => {
  vi.useRealTimers()
  await cleanup()
  await savePending()
  sheetId = `sheet-${task.id}`
  stored = { version: 1, revision: 1, workbook: INITIAL_WORKBOOK }
  saves = []
  comments = []
  feedback = { comments: [] }
  exports = []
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

const grid = () => document.querySelector("[data-sheet-grid]")!
const selectedRange = () => page.getByRole("textbox", { name: "Cell or range address" })

const clickGrid = (position: { x: number; y: number }, range: RegExp) =>
  expect
    .poll(
      async () => {
        await userEvent.click(grid(), { position })
        return (selectedRange().element() as HTMLInputElement).value
      },
      { interval: 700, timeout: 10_000 },
    )
    .toMatch(range)

const insertFirstColumn = async () => {
  await clickGrid({ x: 86, y: 9 }, /^A1:A\d+$/)
  await userEvent.click(grid(), { position: { x: 86, y: 9 }, button: "right" })
  await userEvent.click(page.getByText(/^Insert.*cols left$/s).first(), { position: { x: 12, y: 14 } })
  await expect.poll(() => lastCell("B1")?.input, { timeout: 3000 }).toBe("Team")
}

test("saves an undone column while a whole row is selected", async () => {
  await openSheet()
  await insertFirstColumn()

  await clickGrid({ x: 20, y: 80 }, /^A3:AA3$/)
  await userEvent.keyboard("{Control>}z{/Control}")
  await expect.poll(() => lastCell("A1")?.input, { timeout: 3000 }).toBe("Team")
  await expect.element(selectedRange()).toHaveValue("A3:Z3")
})

test("the toolbar and typing follow the selection when an undo removes its column", async () => {
  await openSheet()
  await insertFirstColumn()

  await clickGrid({ x: 90, y: 80 }, /^A3$/)
  await expect
    .poll(
      async () => {
        await userEvent.keyboard("{Control>}{ArrowRight}{/Control}")
        return (selectedRange().element() as HTMLInputElement).value
      },
      { interval: 300, timeout: 5000 },
    )
    .toBe("AA3")
  await userEvent.keyboard("{Control>}z{/Control}")
  await expect.element(selectedRange()).toHaveValue("Z3")
  await userEvent.keyboard("here{Enter}")
  await expect.poll(() => lastCell("Z3")?.input, { timeout: 3000 }).toBe("here")

  await userEvent.keyboard("{ArrowUp}")
  await expect.element(selectedRange()).toHaveValue("Z3")
  await userEvent.click(page.getByRole("button", { name: "More sheet actions" }))
  await userEvent.click(page.getByRole("menuitem", { name: "Delete row" }))
  await expect.poll(() => lastCell("Z3"), { timeout: 3000 }).toBeUndefined()
  expect(lastCell("A1")?.input).toBe("Team")
  expect(lastCell("A3")).toBeUndefined()
})

const exported = () => liveSheet(liveSheetKey(undefined, sheetId))?.workbook()

test("saves an error for circular formulas and what uses them, until the circle is gone", async () => {
  const cells: SheetWorkbook["tabs"][number]["cells"] = {
    A1: { input: 1 },
    B1: { input: "=A1*4", value: 4 },
    B2: { input: "=B1+1", value: 5 },
    B3: { input: "=B2*2", value: 10 },
    B4: { input: "=A1*3", value: 3 },
  }
  stored = { ...stored, workbook: { tabs: [{ id: "budget", name: "Budget", cells }], activeTab: "budget" } }
  const results = (workbook = saves.at(-1)?.workbook) =>
    ["B1", "B2", "B3", "B4"].map((address) => workbook?.tabs[0]?.cells[address]?.value)
  const view = await openSheet()

  await type("B1", "=B2+A1")
  await expect.poll(() => results(), { timeout: 5000 }).toEqual(["#CYCLE!", "#CYCLE!", "#CYCLE!", 3])
  expect(results(await exported())).toEqual(["#CYCLE!", "#CYCLE!", "#CYCLE!", 3])
  expect(lastCell("B1")?.input).toBe("=B2+A1")
  expect(lastCell("B2")?.input).toBe("=B1+1")

  await view.unmount()
  await openSheet()
  await type("A1", "2")
  await expect.poll(() => results(), { timeout: 5000 }).toEqual(["#CYCLE!", "#CYCLE!", "#CYCLE!", 6])

  await type("B1", "=A1*4")
  await expect.poll(() => results(), { timeout: 5000 }).toEqual([8, 9, 18, 6])
})

test("a circle through the first cell of a filled column keeps the formulas below it", async () => {
  const numbers = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`A${n}`, { input: n }]))
  const cells = { ...numbers, B1: { input: "=C1+A1", value: 1 } }
  stored = { ...stored, workbook: { tabs: [{ id: "budget", name: "Budget", cells }], activeTab: "budget" } }
  await openSheet()
  const grid = document.querySelector("[data-sheet-grid]")!
  const selected = page.getByRole("textbox", { name: "Cell or range address" })
  await expect
    .poll(
      async () => {
        await userEvent.click(grid, { position: { x: 178, y: 32 } })
        return (selected.element() as HTMLInputElement).value
      },
      { interval: 700, timeout: 10_000 },
    )
    .toBe("B1")
  await userEvent.keyboard("{Shift>}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{/Shift}{Control>}d{/Control}")
  await expect.poll(() => lastCell("B5"), { timeout: 5000 }).toEqual({ input: "=C5+A5", value: 5 })

  await type("C2", "=B2")
  await expect.poll(() => lastCell("B2")?.value, { timeout: 5000 }).toBe("#CYCLE!")
  await type("A5", "50")
  await expect.poll(() => lastCell("A5")?.input, { timeout: 5000 }).toBe(50)
  await expect.poll(() => lastCell("B5"), { timeout: 5000 }).toEqual({ input: "=C5+A5", value: 50 })
  expect(lastCell("B3")).toEqual({ input: "=C3+A3", value: 3 })
})

const slowCircle = (): SheetWorkbook => {
  const slow = Object.fromEntries(
    Array.from({ length: 6000 }, (_, row) => [`D${row + 1}`, { input: `=SUM($A$1:$A$9)+${row}` }]),
  )
  const cells = {
    ...slow,
    A1: { input: 1 },
    A2: { input: "=A3+A1" },
    A3: { input: "=A2+1" },
    A4: { input: "=B1*10" },
    B1: { input: 4 },
    C2: { input: "=C3+A1" },
    C3: { input: "=C2+1" },
    C4: { input: 42 },
  }
  return { tabs: [{ id: "budget", name: "Budget", cells }], activeTab: "budget" }
}

const clickCell = async (y: number, address: string) => {
  const grid = document.querySelector("[data-sheet-grid]")!
  const selected = page.getByRole("textbox", { name: "Cell or range address" })
  await expect
    .poll(
      async () => {
        await userEvent.click(grid, { position: { x: 90, y } })
        return (selected.element() as HTMLInputElement).value
      },
      { interval: 700, timeout: 10_000 },
    )
    .toBe(address)
}

const openUnfinishedSheet = async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  await openSheet()
  await userEvent.click(document.querySelector("[data-sheet-grid]")!, { position: { x: 90, y: 32 } })
}

const finishLoading = () => {
  vi.advanceTimersByTime(5000)
  vi.useRealTimers()
}

test("a grid that finishes loading late leaves the focus in the address box", async () => {
  await openUnfinishedSheet()
  const nameBox = page.getByRole("textbox", { name: "Cell or range address" })
  await nameBox.click()
  finishLoading()
  await expect.element(nameBox).toHaveFocus()
  await userEvent.keyboard("B5{Enter}")
  await formulaBar().click()
  await userEvent.keyboard("after{Enter}")
  await savePending()
  expect(lastCell("B5")?.input).toBe("after")
  expect(lastCell("A1")?.input).toBe("Team")

  await typeInFirstCell()
})

const typeInFirstCell = async () => {
  await clickCell(32, "A1")
  await userEvent.keyboard("typed{Enter}")
  await savePending()
  expect(lastCell("A1")?.input).toBe("typed")
}

test("a grid that finishes loading late leaves the focus in a confirmation", async () => {
  await openUnfinishedSheet()
  await render(
    <AlertDialog defaultOpen>
      <AlertDialogContent>
        <AlertDialogTitle>Delete it?</AlertDialogTitle>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
      </AlertDialogContent>
    </AlertDialog>,
  )
  const cancel = page.getByRole("button", { name: "Cancel" })
  await expect.element(cancel).toHaveFocus()
  finishLoading()
  await expect.element(cancel).toHaveFocus()
  await userEvent.keyboard("{Enter}")
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument()
  await typeInFirstCell()
})

test("a grid that finishes loading late leaves the focus in an open menu", async () => {
  await openUnfinishedSheet()
  await userEvent.click(page.getByRole("button", { name: "All sheets" }))
  const menu = page.getByRole("menu")
  await expect.poll(() => menu.element().contains(document.activeElement)).toBe(true)
  finishLoading()
  expect(menu.element().contains(document.activeElement)).toBe(true)
  await userEvent.keyboard("{Escape}")
  await expect.element(menu).not.toBeInTheDocument()
  await typeInFirstCell()
})

test.each(["iframe", "webview"])("a grid that finishes loading late leaves the focus in a %s", async (tag) => {
  await openUnfinishedSheet()
  const frame = document.createElement(tag)
  frame.tabIndex = 0
  document.body.append(frame)
  onTestFinished(() => frame.remove())
  frame.focus()
  finishLoading()
  expect(document.activeElement).toBe(frame)
  await typeInFirstCell()
})

const clickOnceAndType = async () => {
  await userEvent.click(grid(), { position: { x: 90, y: 56 } })
  await userEvent.keyboard("typed{Enter}")
  await savePending()
  expect(lastCell("A2")?.input).toBe("typed")
  expect(lastCell("A1")?.input).toBe("Team")
}

test("a grid that finishes loading late leaves the focus in an open select", async () => {
  await openUnfinishedSheet()
  await render(
    <Select defaultOpen defaultValue="squash">
      <SelectTrigger aria-label="Merge method">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="squash">Squash</SelectItem>
        <SelectItem value="rebase">Rebase</SelectItem>
      </SelectContent>
    </Select>,
  )
  const list = page.getByRole("listbox")
  await expect.poll(() => list.element().contains(document.activeElement)).toBe(true)
  finishLoading()
  expect(list.element().contains(document.activeElement)).toBe(true)
  await userEvent.keyboard("{Escape}")
  await expect.element(list).not.toBeInTheDocument()
  await clickOnceAndType()
})

test.each(['<canvas tabindex="-1"></canvas>', '<div role="tree" tabindex="-1"></div>'])(
  "a grid that finishes loading late leaves the focus in %s",
  async (html) => {
    await openUnfinishedSheet()
    document.body.insertAdjacentHTML("beforeend", html)
    const outside = document.body.lastElementChild as HTMLElement
    onTestFinished(() => outside.remove())
    outside.focus()
    finishLoading()
    expect(document.activeElement).toBe(outside)
    await clickOnceAndType()
  },
)

test("a grid that finishes loading late takes typing when it was clicked last", async () => {
  await openUnfinishedSheet()
  finishLoading()
  await userEvent.keyboard("typed{Enter}")
  await savePending()
  expect(lastCell("A1")?.input).toBe("typed")
})

test("typing after a jump from the address box goes to the grid", async () => {
  await openSheet()
  await clickCell(56, "A2")
  await select("B5")
  await userEvent.keyboard("typed{Enter}")
  await savePending()
  expect(lastCell("B5")?.input).toBe("typed")
})

test("a circle is marked when an unrelated cell changes during its calculation", async () => {
  const { tabs } = slowCircle()
  const cells = { ...tabs[0]!.cells, A3: { input: 5 }, C3: { input: 5 } }
  stored = { ...stored, workbook: { tabs: [{ ...tabs[0]!, cells }], activeTab: "budget" } }
  await openSheet()
  await expect.poll(() => lastCell("A2")?.value, { timeout: 15_000 }).toBe(6)
  await clickCell(80, "A3")
  await userEvent.keyboard("=A2+1{Enter}{ArrowDown}note{Enter}")
  await expect.poll(() => lastCell("A5")?.input, { timeout: 15_000 }).toBe("note")
  await expect.poll(() => lastCell("A2")?.value, { timeout: 15_000 }).toBe("#CYCLE!")
  expect(lastCell("A3")).toMatchObject({ input: "=A2+1", value: "#CYCLE!" })
}, 40_000)

test("cells that move into a circle's old place during a calculation are kept", async () => {
  stored = { ...stored, workbook: slowCircle() }
  await openSheet()
  await expect.poll(() => lastCell("A2")?.value, { timeout: 15_000 }).toBe("#CYCLE!")
  await clickCell(32, "A1")
  await userEvent.click(page.getByRole("button", { name: "More sheet actions" }))
  await userEvent.click(page.getByRole("menuitem", { name: "Insert row above" }))
  await expect.poll(() => lastCell("A4")?.value, { timeout: 15_000 }).toBe("#CYCLE!")
  await clickCell(56, "A2")
  await userEvent.keyboard("2{Enter}{Control>}zz{/Control}")
  await expect.poll(() => lastCell("A1")?.input, { timeout: 15_000 }).toBe(1)
  await expect.poll(() => lastCell("A4"), { timeout: 5000 }).toEqual({ input: "=B1*10", value: 40 })
  expect(lastCell("C4")).toEqual({ input: 42 })
  expect(lastCell("A2")).toEqual({ input: "=A3+A1", value: "#CYCLE!" })
}, 40_000)

const BROKEN_SOON: SheetWorkbook["tabs"][number]["cells"] = {
  A1: { input: 1 },
  B1: { input: "=B2+A1", value: "#CYCLE!" },
  B2: { input: "=B1+1", value: "#CYCLE!" },
  B3: { input: "=B2*2", value: "#CYCLE!" },
}

test("closing right after a circle is broken saves the calculated results", async () => {
  stored = {
    ...stored,
    workbook: { tabs: [{ id: "budget", name: "Budget", cells: BROKEN_SOON }], activeTab: "budget" },
  }
  const view = await openSheet()
  await type("B1", "5")
  await view.unmount()
  await expect.poll(() => lastCell("B3")?.value, { timeout: 5000 }).toBe(12)
  expect(lastCell("B1")?.input).toBe(5)
  expect(lastCell("B2")?.value).toBe(6)
})

test("opening and closing a sheet with a circle changes nothing in the file", async () => {
  stored = {
    ...stored,
    workbook: { tabs: [{ id: "budget", name: "Budget", cells: BROKEN_SOON }], activeTab: "budget" },
  }
  const view = await openSheet()
  await view.unmount()
  const again = await openSheet()
  await savePending()
  await again.unmount()
  await savePending()
  expect(saves).toEqual([])
})

const slowTotals = (rows: number, first = 1): SheetWorkbook => {
  const slow = Object.fromEntries(
    Array.from({ length: rows }, (_, row) => [`D${row + 1}`, { input: `=SUM($A$1:$A$9)+${row}`, value: first + row }]),
  )
  const cells = {
    ...slow,
    A1: { input: first },
    C1: { input: "=MYUDF(B9)", value: 789 },
    C2: { input: "=IFERROR(C1,0)", value: 789 },
  }
  return { tabs: [{ id: "budget", name: "Budget", cells }], activeTab: "budget" }
}
const isConsistent = (workbook: SheetWorkbook, rows: number) => {
  const cells = workbook.tabs[0]!.cells
  return cells[`D${rows}`]?.value === Number(cells["A1"]?.input) + rows - 1
}

test("an autosave during a calculation waits for it, with every edit made meanwhile", async () => {
  stored = { ...stored, workbook: slowTotals(6000) }
  await openSheet()
  await type("A1", "2")
  await type("B5", "during")
  await type("A1", "3")
  await expect.poll(() => lastCell("D6000")?.value, { timeout: 15_000 }).toBe(6002)
  expect(lastCell("B5")?.input).toBe("during")
  expect(saves.filter(({ workbook }) => !isConsistent(workbook, 6000))).toEqual([])
  expect(lastCell("C1")).toEqual({ input: "=MYUDF(B9)", value: 789 })
  expect(lastCell("C2")?.value).toBe(789)
}, 30_000)

test("an undo during a calculation is saved with its results", async () => {
  stored = { ...stored, workbook: slowTotals(6000) }
  await openSheet()
  await clickCell(32, "A1")
  await userEvent.keyboard("7{Enter}note{Enter}{Control>}zz{/Control}")
  await type("B5", "after")
  await expect
    .poll(() => lastCell("B5")?.input, { timeout: 15_000 })
    .toBe("after")
    .catch((cause: unknown) => {
      const saved = JSON.stringify(["A1", "A2", "B5"].map((address) => [address, lastCell(address)?.input]))
      const { id, ariaLabel, tagName } = document.activeElement ?? {}
      throw new Error(`Saved ${saved} with the focus in ${ariaLabel ?? id ?? tagName}`, { cause })
    })
  expect(lastCell("A1")?.input).toBe(1)
  expect(saves.filter(({ workbook }) => !isConsistent(workbook, 6000))).toEqual([])
}, 30_000)

test("closing the window or the panel during a calculation saves its results", async () => {
  stored = { ...stored, workbook: slowTotals(3000) }
  const view = await openSheet()
  await type("A1", "2")
  await savePending()
  expect(lastCell("D3000")?.value).toBe(3001)

  await type("A1", "3")
  await view.unmount()
  await expect.poll(() => lastCell("D3000")?.value, { timeout: 5000 }).toBe(3002)
  expect(lastCell("C2")?.value).toBe(789)

  await openSheet()
  await type("B5", "note")
  await expect.poll(() => lastCell("B5")?.input, { timeout: 5000 }).toBe("note")
  expect(isConsistent(saves.at(-1)!.workbook, 3000)).toBe(true)
}, 40_000)

test("closing during a calculation that takes too long still saves the edit", async () => {
  stored = { ...stored, workbook: slowTotals(25_000) }
  await openSheet()
  await type("A1", "2")
  await savePending()
  expect(lastCell("A1")?.input).toBe(2)
  await expect.poll(() => lastCell("D25000")?.value, { timeout: 25_000 }).toBe(25_001)
}, 60_000)

test("an export during a calculation has the finished results", async () => {
  stored = { ...stored, workbook: slowTotals(3000) }
  await openSheet()
  await type("A1", "2")
  const workbook = (await exported())!
  expect(isConsistent(workbook, 3000)).toBe(true)
  expect(workbookToCsv(workbook).split("\n")[0]).toBe("2,,789,2")
  const { tabs } = await workbookFromXlsx(await workbookToXlsx(workbook))
  expect(tabs[0]?.cells["D3000"]?.value).toBe(3001)
}, 30_000)

test("an export finishes when its panel closes meanwhile", async () => {
  stored = { ...stored, workbook: slowTotals(25_000) }
  const view = await openSheet()
  await type("A1", "2")
  const workbook = exported()
  await view.unmount()
  expect((await workbook)?.tabs[0]?.cells["A1"]?.input).toBe(2)
}, 30_000)

test("a CSV export holds the tab that was open at the click", async () => {
  await openSheet()
  await render(<ArtifactsHeader thread={thread} />)
  const key = liveSheetKey(undefined, sheetId)
  const open = liveSheet(key)!
  const calculated = Promise.withResolvers<void>()
  const unregister = registerLiveSheet(key, { ...open, workbook: () => calculated.promise.then(open.workbook) })
  await page.getByRole("button", { name: "Export" }).click()
  await page.getByRole("menuitem", { name: /csv/i }).click()
  await page.getByRole("tab", { name: "Summary" }).click()
  await expect.poll(() => open.activeTabId()).toBe("summary")
  expect(exports).toEqual([])
  calculated.resolve()
  await expect.poll(() => exports).toMatchObject([{ format: "sheet-csv", tabId: "budget" }])
  unregister()
})

test("two views of one sheet agree and stop saving", async () => {
  stored = { ...stored, workbook: slowTotals(300) }
  await openSheet()
  await render(
    <div style={{ width: 760, height: 300, display: "flex" }}>
      <Suspense>
        <SheetView threadId="t-1" artifact={sheetAt(1)} />
      </Suspense>
    </div>,
  )
  await expect
    .poll(
      () => [...document.querySelectorAll("[data-sheet-grid]")].filter((grid) => grid.querySelector("canvas")).length,
      {
        timeout: 15_000,
      },
    )
    .toBe(2)
  const bar = page.getByRole("textbox", { name: "Formula bar" }).first()
  await bar.click()
  await userEvent.clear(bar)
  await userEvent.keyboard("2{Enter}")
  await expect.poll(() => lastCell("D300")?.value, { timeout: 5000 }).toBe(301)
  const count = saves.length
  push({ type: "artifact.updated", artifact: sheetAt(stored.revision) })
  await exported()
  await savePending()
  expect(saves.length).toBe(count)
}, 30_000)

const withLayout = (layout: Partial<SheetWorkbook["tabs"][number]>, workbook = INITIAL_WORKBOOK): SheetWorkbook => ({
  ...workbook,
  tabs: workbook.tabs.map((tab, index) => (index === 0 ? { ...tab, ...layout } : tab)),
})

test("undo after a synced layout takes back the developer's edit and keeps the layout", async () => {
  const before = { heights: { "5": 50 }, widths: { "3": 150 }, hiddenRows: [7] }
  stored = { ...stored, workbook: withLayout(before) }
  await openSheet()
  await clickCell(56, "A2")
  await userEvent.keyboard("Mine{Enter}")
  await expect.poll(() => lastCell("A2")?.input, { timeout: 3000 }).toBe("Mine")

  const after = { heights: { "1": 60, "6": 70 }, widths: { "0": 200 }, hiddenRows: [8], hiddenColumns: [4] }
  const { heights: _heights, widths: _widths, hiddenRows: _hiddenRows, ...bare } = stored.workbook.tabs[0]!
  publish({ ...stored.workbook, tabs: [{ ...bare, ...after }, stored.workbook.tabs[1]!] })
  await expect.poll(async () => (await exported())?.tabs[0]?.heights, { timeout: 5000 }).toEqual(after.heights)

  await userEvent.keyboard("{Control>}z{/Control}")
  await expect.poll(() => lastCell("A2")?.input, { timeout: 3000 }).toBe("Design")
  expect(saves.at(-1)?.workbook.tabs[0]).toMatchObject(after)
})

test("a row released by a synced layout fits its wrapped text again", async () => {
  const long = { input: "A long note that needs many lines ".repeat(4), format: { wrap: "wrap" as const } }
  const cells = { ...INITIAL_WORKBOOK.tabs[0]!.cells, A2: long }
  stored = { ...stored, workbook: withLayout({ cells, heights: { "1": 24 } }) }
  await openSheet()
  await clickCell(80, "A3")
  publish(withLayout({ cells }))
  await clickCell(100, "A2")
})

test("a sheet with a hidden last row opens and saves", async () => {
  stored = { ...stored, workbook: withLayout({ hiddenRows: [1_048_575], widths: { "1000000000": 80 } }) }
  await openSheet()
  await type("A2", "Mine")
  await expect.poll(() => lastCell("A2")?.input, { timeout: 5000 }).toBe("Mine")
  expect(saves.at(-1)?.workbook.tabs[0]?.hiddenRows).toEqual([1_048_575])
  expect(saves.at(-1)?.workbook.tabs[0]?.widths).toBeUndefined()
})

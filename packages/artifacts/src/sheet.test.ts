import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import ExcelJS from "exceljs"
import { expect, onTestFinished, test, vi } from "vitest"
import { describeCellRange, describeWorkbook, mergeWorkbook, parseWorkbook, workbookFile } from "./sheet.ts"
import {
  cellDisplayText,
  diffCells,
  formatAddress,
  mergeWorkbooks,
  parseAddress,
  parseCellInput,
  parseRange,
  type SheetTab,
  type SheetWorkbook,
} from "./sheetModel.ts"
import { workbookFromCsv, workbookFromXlsx, workbookToCsv, workbookToXlsx } from "./sheetXlsx.ts"
import { openArtifactStore } from "./store.ts"
import { artifactTools } from "./tools.ts"

const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "hinacode-sheet-"))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test("parses and formats A1 cell addresses and ranges", () => {
  expect(parseAddress("A1")).toEqual({ row: 0, column: 0 })
  expect(parseAddress("Z10")).toEqual({ row: 9, column: 25 })
  expect(parseAddress("AA2")).toEqual({ row: 1, column: 26 })
  expect(formatAddress(1, 26)).toBe("AA2")
  expect(parseRange("d5:b2")).toEqual({
    start: { row: 1, column: 1 },
    end: { row: 4, column: 3 },
  })
  expect(parseAddress("bad")).toBeNull()
})

test("merges cells, deletes with null, and shifts formulas on row insert/delete", () => {
  const initial: SheetWorkbook = {
    tabs: [
      {
        id: "budget",
        name: "Budget",
        cells: {
          A1: { input: "Item", format: { bold: true } },
          B1: { input: "Cost", format: { bold: true } },
          A2: { input: "Design" },
          B2: { input: 100 },
          A3: { input: "Total" },
          B3: { input: "=SUM(B2:B2)" },
        },
      },
    ],
    activeTab: "budget",
  }

  const inserted = mergeWorkbook(initial, {
    tabs: [
      {
        id: "budget",
        rows: [{ kind: "insert", at: 3, count: 1 }],
        cells: {
          A3: { input: "Infra" },
          B3: { input: 250 },
          B4: { input: "=SUM(B2:B3)" },
        },
      },
    ],
  })

  expect(inserted.tabs[0]?.cells["A4"]).toEqual({ input: "Total" })
  expect(inserted.tabs[0]?.cells["B3"]).toEqual({ input: 250 })
  expect(inserted.tabs[0]?.cells["B4"]).toEqual({ input: "=SUM(B2:B3)" })

  const cleared = mergeWorkbook(inserted, {
    tabs: [{ id: "budget", cells: { A2: null } }],
  })
  expect(cleared.tabs[0]?.cells["A2"]).toBeUndefined()
  expect(cleared.tabs[0]?.cells["B2"]).toEqual({ input: 100 })
})

test("three-way merges non-overlapping cell edits and diffs agent changes", () => {
  const base: SheetWorkbook = {
    tabs: [{ id: "t1", name: "Sheet 1", cells: { A1: { input: "Name" }, B1: { input: 10 } } }],
    activeTab: "t1",
  }
  const remote: SheetWorkbook = {
    tabs: [{ id: "t1", name: "Sheet 1", cells: { A1: { input: "Name" }, B1: { input: 25 }, C1: { input: "=B1*2" } } }],
    activeTab: "t1",
  }
  const local: SheetWorkbook = {
    tabs: [
      { id: "t1", name: "Sheet 1", cells: { A1: { input: "Title" }, B1: { input: 10 } } },
      { id: "notes", name: "Notes", cells: { A1: { input: "Draft" } } },
    ],
    activeTab: "t1",
  }

  const merged = mergeWorkbooks(base, remote, local)
  expect(merged.tabs.map((tab) => tab.id)).toEqual(["t1", "notes"])
  expect(merged.tabs[0]?.cells["A1"]).toEqual({ input: "Title" })
  expect(merged.tabs[0]?.cells["B1"]).toEqual({ input: 25 })
  expect(merged.tabs[0]?.cells["C1"]).toEqual({ input: "=B1*2" })
  expect(diffCells(base, remote)).toEqual([
    { tabId: "t1", address: "B1" },
    { tabId: "t1", address: "C1" },
  ])
})

test("round-trips workbooks through Excel (.xlsx) and CSV", async () => {
  const workbook: SheetWorkbook = {
    tabs: [
      {
        id: "budget",
        name: "Budget",
        frozenRows: 1,
        widths: { "0": 140, "1": 105 },
        cells: {
          A1: { input: "Team", format: { bold: true, fill: "#ececec", align: "left", border: true } },
          B1: { input: "Spent", format: { bold: true, fill: "#ececec", align: "right" } },
          A2: { input: "Platform, Core" },
          B2: { input: 42000, format: { number: "$#,##0", color: "#2563eb" } },
          B3: { input: "=SUM(B2:B2)", value: 42000, format: { number: "$#,##0", italic: true } },
        },
      },
    ],
    activeTab: "budget",
  }

  const xlsx = await workbookToXlsx(workbook)
  const restored = await workbookFromXlsx(xlsx)
  expect(restored.tabs).toHaveLength(1)
  expect(restored.tabs[0]?.name).toBe("Budget")
  expect(restored.tabs[0]?.frozenRows).toBe(1)
  expect(restored.tabs[0]?.cells["A1"]).toMatchObject({
    input: "Team",
    format: { bold: true, fill: "#ececec", align: "left", border: true },
  })
  expect(restored.tabs[0]?.cells["B2"]).toMatchObject({
    input: 42000,
    format: { number: "$#,##0", color: "#2563eb" },
  })
  expect(restored.tabs[0]?.cells["B3"]).toMatchObject({
    input: "=SUM(B2:B2)",
    value: 42000,
    format: { number: "$#,##0", italic: true },
  })

  const csv = workbookToCsv(workbook, "budget")
  expect(csv).toContain('"Platform, Core",42000')
  const fromCsv = workbookFromCsv(csv, "Imported")
  expect(fromCsv.tabs[0]?.cells["A2"]).toEqual({ input: "Platform, Core" })
  expect(fromCsv.tabs[0]?.cells["B2"]).toEqual({ input: 42000 })
})

test("publish_sheet creates, patches, imports files, and supports cell comments", async () => {
  const dir = tempDir()
  const store = openArtifactStore(join(dir, "store"))
  const { publish_sheet, read_artifact, comment_on_artifact } = artifactTools

  const created = await publish_sheet.handle(
    store,
    publish_sheet.input.parse({
      title: "Q1 Budget",
      tabs: [
        {
          id: "budget",
          name: "Budget",
          frozenRows: 1,
          cells: {
            A1: { input: "Team", format: { bold: true } },
            B1: { input: "Cost", format: { bold: true } },
            A2: { input: "Design" },
            B2: { input: 42000, format: { number: "$#,##0" } },
          },
        },
      ],
    }),
    { threadId: "t-1" },
  )
  const id = /^Published sheet ([a-z0-9-]+) version 1: "Q1 Budget"\./.exec(created)?.[1]
  expect(id).toBeDefined()

  await publish_sheet.handle(
    store,
    publish_sheet.input.parse({
      id,
      tabs: [
        {
          id: "budget",
          cells: {
            A3: { input: "Total", format: { bold: true } },
            B3: { input: "=SUM(B2:B2)", format: { number: "$#,##0" } },
          },
        },
      ],
    }),
    { threadId: "t-1" },
  )

  await comment_on_artifact.handle(
    store,
    comment_on_artifact.input.parse({
      id,
      cells: { tab: "Budget", range: "b2:b3" },
      body: "Double check this total.",
    }),
    { threadId: "t-1" },
  )

  const manifest = await read_artifact.handle(store, read_artifact.input.parse({ id }), {})
  expect(manifest).toContain('Tab "Budget"')
  expect(manifest).toContain("B2: 42000")
  expect(manifest).toContain("B3: =SUM(B2:B2)")
  expect(manifest).toContain("on Budget!B2:B3")

  const csvPath = join(dir, "metrics.csv")
  writeFileSync(csvPath, "Metric,Value\nUsers,120\nRevenue,4500\n", "utf8")
  const imported = await publish_sheet.handle(
    store,
    publish_sheet.input.parse({ title: "Metrics", sourcePath: csvPath }),
    { threadId: "t-1" },
  )
  const importedId = /^Published sheet ([a-z0-9-]+) version 1: "Metrics"\./.exec(imported)?.[1]
  expect(importedId).toBeDefined()
  const importedRead = await read_artifact.handle(store, read_artifact.input.parse({ id: importedId }), {})
  expect(importedRead).toContain("B2: 120")
  expect(importedRead).toContain("B3: 4500")
  expect(describeWorkbook({ tabs: [{ id: "x", name: "X", cells: {} }] })).toContain("(empty)")
  expect(
    describeCellRange(
      { tabs: [{ id: "budget", name: "Budget", cells: { B2: { input: 42000 } } }] },
      { tab: "Budget", range: "B2" },
    ),
  ).toContain("B2: 42000")
})

const oneFormula = (formula: string): SheetWorkbook => ({
  tabs: [
    { id: "data", name: "Data", cells: { D9: { input: formula, value: 1 } } },
    { id: "q1", name: "Q1", cells: {} },
    { id: "my", name: "My Tab", cells: {} },
  ],
})

const insertRowAt2 = [{ kind: "insert" as const, at: 2 }]

test.each([
  ["=A1+A2", "=A1+A3"],
  ["=$A$2", "=$A$3"],
  ["=Q1!A2", "=Q1!A2"],
  ["='My Tab'!A2", "='My Tab'!A2"],
  ["=Data!A2", "=Data!A3"],
  ['=IF(A1>0,"B2","C3")', '=IF(A1>0,"B2","C3")'],
  ["=LOG10(A2)", "=LOG10(A3)"],
  ["=SUM(A:A)", "=SUM(A:A)"],
  ["=SUM(1:4)", "=SUM(1:5)"],
])("inserting a row rewrites %s to %s", (before, after) => {
  const next = mergeWorkbook(oneFormula(before), { tabs: [{ id: "data", rows: insertRowAt2 }] })
  expect(next.tabs[0]?.cells["D10"]).toEqual({ input: after })
})

test.each([
  ["=SUM(A1:A5)", "=SUM(A1:A3)"],
  ["=SUM(A2:A3)", "=SUM(#REF!)"],
  ["=SUM(A2:A5)", "=SUM(A2:A3)"],
  ["=A3", "=#REF!"],
])("deleting rows 2 and 3 rewrites %s to %s", (before, after) => {
  const next = mergeWorkbook(oneFormula(before), {
    tabs: [{ id: "data", rows: [{ kind: "delete", at: 2, count: 2 }] }],
  })
  expect(next.tabs[0]?.cells["D7"]).toEqual({ input: after })
})

test("shifting or renaming a tab updates the formulas of other tabs", () => {
  const book: SheetWorkbook = {
    tabs: [
      { id: "q1", name: "Q1", cells: { A2: { input: 5 } } },
      { id: "sum", name: "Summary", cells: { A1: { input: "=Q1!A2+B2" } } },
    ],
  }
  const shifted = mergeWorkbook(book, { tabs: [{ id: "q1", rows: insertRowAt2 }] })
  expect(shifted.tabs[1]?.cells["A1"]?.input).toBe("='Q1'!A3+B2")
  const renamed = mergeWorkbook(book, { tabs: [{ id: "q1", name: "First quarter" }] })
  expect(renamed.tabs[1]?.cells["A1"]?.input).toBe("='First quarter'!A2+B2")
})

test("a conflict keeps the developer's deleted tab, unfrozen rows and column width", () => {
  const base: SheetWorkbook = {
    tabs: [
      { id: "a", name: "A", frozenRows: 1, widths: { "0": 100 }, cells: { A1: { input: 1 } } },
      { id: "b", name: "B", cells: {} },
    ],
  }
  const remote: SheetWorkbook = {
    tabs: [{ ...base.tabs[0]!, cells: { A1: { input: 2 } } }, base.tabs[1]!],
  }
  const local: SheetWorkbook = { tabs: [{ id: "a", name: "A", widths: { "0": 180 }, cells: { A1: { input: 1 } } }] }
  expect(mergeWorkbooks(base, remote, local).tabs).toEqual([
    { id: "a", name: "A", widths: { "0": 180 }, cells: { A1: { input: 2 } } },
  ])
})

test("keeps identifiers as text and reads real numbers", () => {
  expect(["0050", "02138", "123456789012345678", "0.5", "-12", "0", "0.30000000000000004"].map(parseCellInput)).toEqual(
    ["0050", "02138", "123456789012345678", 0.5, -12, 0, 0.30000000000000004],
  )
})

test("exports tab names Excel refuses and keeps the formulas that use them", async () => {
  const names = ["Q1/Q2", "Rev: 2026", "History", "'quoted'", `${"x".repeat(31)}1`, `${"X".repeat(31)}2`, "???"]
  const xlsx = await workbookToXlsx({
    tabs: [
      ...names.map((name, index) => ({ id: `t${index}`, name, cells: {} })),
      { id: "sum", name: "Sum", cells: { A1: { input: "='Q1/Q2'!B2" } } },
    ],
  })
  const { tabs } = await workbookFromXlsx(xlsx)
  expect(tabs).toHaveLength(8)
  expect(new Set(tabs.map((tab) => tab.name.toLowerCase())).size).toBe(8)
  expect(tabs[7]?.cells["A1"]?.input).toBe("='Q1 Q2'!B2")
})

test("keeps dates as dates through Excel", async () => {
  const format = { number: "yyyy-mm-dd" }
  const book: SheetWorkbook = { tabs: [{ id: "a", name: "A", cells: { A1: { input: 46_380, format } } }] }
  const restored = await workbookFromXlsx(await workbookToXlsx(book))
  expect(restored.tabs[0]?.cells["A1"]).toMatchObject({ input: 46_380, format })
  expect(cellDisplayText(restored.tabs[0]?.cells["A1"])).toBe("2026-12-24")
})

test("a new sheet holds only the tabs it was given, and an invalid workbook is refused", async () => {
  const store = openArtifactStore(join(tempDir(), "store"))
  const sheet = await store.publish({
    kind: "sheet",
    title: "Budget",
    patch: { tabs: [{ name: "Budget", cells: { a1: { input: "Team" } } }] },
  })
  const file = await store.file(sheet.id, "workbook.sheet.json")
  expect(JSON.parse(new TextDecoder().decode(file?.bytes))).toEqual({
    tabs: [{ id: "budget", name: "Budget", cells: { A1: { input: "Team" } } }],
    activeTab: "budget",
  })
  await expect(store.publish({ kind: "sheet", id: sheet.id, workbook: { tabs: [] } })).rejects.toThrow("not valid")
})

test("describing a huge range reads only its filled cells", () => {
  const book: SheetWorkbook = { tabs: [{ id: "a", name: "A", cells: { C3: { input: 7 } } }] }
  expect(describeCellRange(book, { tab: "A", range: "A1:ZZZ999999" })).toBe("  C3: 7")
})

const sheetOf = (tab: Partial<SheetTab>): SheetWorkbook => ({
  tabs: [{ id: "a", name: "A", cells: {}, ...tab }],
  activeTab: "a",
})

test.each<[string, Partial<SheetTab>, Partial<SheetTab>]>([
  ["a width far past the last column", { widths: { "3": 40, "1000000000": 80 } }, { widths: { "3": 40 } }],
  ["a width right past the last column", { widths: { "16383": 40, "16384": 80 } }, { widths: { "16383": 40 } }],
  ["a width by column letter", { widths: { "3": 40, A: 80 } }, { widths: { "3": 40 } }],
  ["a height past the last row", { heights: { "1048575": 40, "1048576": 30 } }, { heights: { "1048575": 40 } }],
  ["a hidden row past the last one", { hiddenRows: [3, 1_000_000_000] }, { hiddenRows: [3] }],
  ["a hidden column past the last one", { hiddenColumns: [3, 16_384] }, { hiddenColumns: [3] }],
])("refuses to write %s, and ignores it in a stored file", async (_, layout, kept) => {
  const store = openArtifactStore(join(tempDir(), "store"))
  await expect(store.publish({ kind: "sheet", title: "T", workbook: sheetOf(layout) })).rejects.toThrow("not valid")
  await expect(store.publish({ kind: "sheet", title: "T", workbook: sheetOf(kept) })).resolves.toBeDefined()
  expect(parseWorkbook(workbookFile(sheetOf(layout)))).toEqual(sheetOf(kept))
})

test("publish_sheet refuses a column width past the last column", () => {
  const input = { title: "T", tabs: [{ name: "A", widths: { "1000000000": 80 } }] }
  expect(artifactTools.publish_sheet.input.safeParse(input).success).toBe(false)
})

test("inserting above a layout on the last row drops it instead of refusing the change", () => {
  const next = mergeWorkbook(sheetOf({ heights: { "1048575": 30, "4": 50 }, hiddenRows: [1_048_575] }), {
    tabs: [{ id: "a", rows: insertRowAt2 }],
  })
  expect(next.tabs[0]).toMatchObject({ heights: { "5": 50 }, hiddenRows: [] })
})

const listOf = (...labels: ReadonlyArray<string>): SheetTab["cells"] =>
  Object.fromEntries(
    labels.flatMap((label, row) =>
      label === ""
        ? []
        : [
            [`A${row + 1}`, { input: label }],
            [`B${row + 1}`, { input: `=C${row + 1}*2` }],
          ],
    ),
  )
const BASE_ROWS = ["Team", "Ann", "Bob", "", "Total"]

test.each([
  ["a row inserted at the top", ["New", ...BASE_ROWS], 4, 5],
  ["a row inserted at the top, for a blank row", ["New", ...BASE_ROWS], 3, 4],
  ["a row inserted at the top, for a row below the data", ["New", ...BASE_ROWS], 9, 10],
  ["a row inserted right above", ["Team", "Ann", "New", "Bob", "", "Total"], 2, 3],
  ["a blank row inserted above", ["Team", "", "Ann", "Bob", "", "Total"], 2, 3],
  ["a row inserted below", ["Team", "Ann", "Bob", "New", "", "Total"], 1, 1],
  ["a row inserted before a blank row", ["Team", "Ann", "Bob", "New", "", "Total"], 3, 4],
  ["a row deleted above", ["Team", "Bob", "", "Total"], 4, 3],
  ["rows inserted and deleted above", ["New 1", "New 2", "Team", "Bob", "", "Total"], 4, 5],
  ["the row itself deleted", ["Team", "Bob", "", "Total"], 1, null],
  ["a blank row filled in", ["Team", "Ann", "Bob", "Cat", "Total"], 3, 3],
  ["a row renamed", ["Team", "Ann", "Rob", "", "Total"], 2, 2],
  ["a row appended", [...BASE_ROWS, "Note"], 9, 9],
  ["the last row deleted, for a blank row", ["Team", "Ann", "Bob"], 3, 3],
  ["a row moved to the end", ["Ann", "Bob", "", "Total", "Team"], 2, 1],
])("a pending height and hidden flag follow their row past %s", (_, rows, before, after) => {
  const base = sheetOf({ cells: listOf(...BASE_ROWS) })
  const remote = sheetOf({ cells: listOf(...rows) })
  const local = sheetOf({ cells: listOf(...BASE_ROWS), heights: { [before]: 60 }, hiddenRows: [before] })
  const merged = mergeWorkbooks(base, remote, local).tabs[0]
  expect(merged?.heights).toEqual(after === null ? undefined : { [after]: 60 })
  expect(merged?.hiddenRows).toEqual(after === null ? undefined : [after])
  expect(merged?.cells).toEqual(remote.tabs[0]?.cells)
})

test("a pending row layout survives an insert that also adds a column and moves saved layout", () => {
  const base = sheetOf({
    cells: { A1: { input: "Team" }, A2: { input: "Ann" }, A3: { input: "Total" }, B3: { input: "=SUM(B2:B2)" } },
    heights: { "1": 40 },
    hiddenRows: [2],
  })
  const remote = mergeWorkbook(base, {
    tabs: [
      {
        id: "a",
        rows: [{ kind: "insert", at: 2 }],
        cells: {
          C1: { input: "Cost" },
          A2: { input: "New" },
          C2: { input: 1 },
          C3: { input: 2 },
          B4: { input: "=SUM(B2:B3)" },
          C4: { input: 3 },
        },
      },
    ],
  })
  const local: SheetWorkbook = { ...base, tabs: [{ ...base.tabs[0]!, heights: { "1": 70 }, hiddenRows: [] }] }
  const merged = mergeWorkbooks(base, remote, local).tabs[0]
  expect(merged?.heights).toEqual({ "2": 70 })
  expect(merged?.hiddenRows).toBeUndefined()
})

test.each([
  ["insert" as const, 3],
  ["delete" as const, 1],
])("a pending width and hidden flag follow their column past a column %s on its left", (kind, after) => {
  const base = sheetOf({
    cells: { A1: { input: "Team" }, B1: { input: "Cost" }, C1: { input: "Sum" }, C2: { input: "=B2*2" } },
  })
  const remote = mergeWorkbook(base, { tabs: [{ id: "a", columns: [{ kind, at: 1 }] }] })
  const local: SheetWorkbook = { ...base, tabs: [{ ...base.tabs[0]!, widths: { "2": 200 }, hiddenColumns: [2] }] }
  expect(mergeWorkbooks(base, remote, local).tabs[0]).toMatchObject({
    widths: { [after]: 200 },
    hiddenColumns: [after],
  })
})

test("aligns long sheets quickly", () => {
  const rows = Array.from({ length: 25_000 }, (_, row) => `Row ${row}`)
  const base = sheetOf({ cells: listOf(...rows) })
  const remote = sheetOf({ cells: listOf("New", ...rows.map((row, index) => (index % 50 === 0 ? `${row}!` : row))) })
  const hiddenRows = rows.map((_, row) => row).filter((row) => row % 2 === 1)
  const local = sheetOf({ cells: base.tabs[0]!.cells, hiddenRows })
  expect(mergeWorkbooks(base, remote, local).tabs[0]?.hiddenRows).toEqual(hiddenRows.map((row) => row + 1))
}, 5000)

test("a pending hide follows its row when every row after the insert has a twin", () => {
  const rows = ["Ann", "Ann", "Bob", "Bob"]
  const base = sheetOf({ cells: listOf("Team", ...rows) })
  const remote = sheetOf({ cells: listOf("Team", "New", ...rows) })
  const local = sheetOf({ cells: base.tabs[0]!.cells, hiddenRows: [3, 5] })
  expect(mergeWorkbooks(base, remote, local).tabs[0]?.hiddenRows).toEqual([4, 6])
})

test("aligns a long run of equal rows quickly", () => {
  const rows = Array.from({ length: 8_000 }, () => "Same")
  const base = sheetOf({ cells: listOf("Team", ...rows) })
  const remote = sheetOf({ cells: listOf("Team", "New", ...rows) })
  const hiddenRows = rows.map((_, row) => row + 1)
  const local = sheetOf({ cells: base.tabs[0]!.cells, hiddenRows })
  expect(mergeWorkbooks(base, remote, local).tabs[0]?.hiddenRows).toEqual(hiddenRows.map((row) => row + 1))
}, 5000)

test("keeps row heights, hidden blank rows and hidden columns through Excel", async () => {
  const layout = { heights: { "1": 48 }, hiddenRows: [1, 7], widths: { "0": 140 }, hiddenColumns: [0, 3] }
  const book = sheetOf({ cells: { A1: { input: "Team" } }, ...layout })
  expect((await workbookFromXlsx(await workbookToXlsx(book))).tabs[0]).toMatchObject(layout)
  const { tabs } = await workbookFromXlsx(await workbookToXlsx(book))
  expect(tabs[0]?.widths).toEqual({ "0": 140 })
})

const xlsxOf = async (fill: (worksheet: ExcelJS.Worksheet) => void) => {
  const book = new ExcelJS.Workbook()
  fill(book.addWorksheet("A"))
  return new Uint8Array(await book.xlsx.writeBuffer())
}

test("imports rows and columns thinner than a pixel", async () => {
  const workbook = await workbookFromXlsx(
    await xlsxOf((worksheet) => {
      worksheet.getCell("A1").value = "Team"
      worksheet.getRow(1).height = 0.3
      worksheet.getColumn(2).width = 0.05
    }),
  )
  expect(workbook.tabs[0]).toMatchObject({ heights: { "0": 1 }, widths: { "1": 1 } })
  const store = openArtifactStore(join(tempDir(), "store"))
  await expect(store.publish({ kind: "sheet", title: "T", workbook })).resolves.toMatchObject({ version: 1 })
})

test.each<[string, (worksheet: ExcelJS.Worksheet) => void, Partial<SheetTab>]>([
  ["one cell", (worksheet) => (worksheet.getCell("A1048576").value = "End"), {}],
  ["only a height", (worksheet) => (worksheet.getRow(1_048_576).height = 30), { heights: { "1048575": 40 } }],
  [
    "only a fill",
    (worksheet) => {
      worksheet.getCell("A1048576").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFF0000" } }
    },
    {},
  ],
])("imports a file with %s on the last row without creating the rows above", async (_, fill, layout) => {
  const bytes = await xlsxOf(fill)
  const prototype = Object.getPrototypeOf(new ExcelJS.Workbook().addWorksheet("A")) as ExcelJS.Worksheet
  const getRow = vi.spyOn(prototype, "getRow")
  onTestFinished(() => getRow.mockRestore())
  const { tabs } = await workbookFromXlsx(bytes)
  expect(getRow.mock.calls.length).toBeLessThan(10)
  expect(tabs[0]).toMatchObject(layout)
})

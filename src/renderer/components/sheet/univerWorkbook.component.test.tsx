import { createUniver, LocaleType } from "@univerjs/presets"
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core"
import { expect, onTestFinished, test } from "vitest"
import type { SheetWorkbook } from "../../../shared/artifact.ts"
import { fromUniverWorkbookData, toUniverWorkbookData } from "./univerWorkbook.ts"

const WORKBOOK: SheetWorkbook = {
  tabs: [
    {
      id: "data",
      name: "Data",
      cells: {
        A1: { input: 5 },
        B1: { input: "=MYUDF(A1)", value: 789 },
        C1: { input: "=[1]Other!A1+$A$1", value: 7 },
        D1: { input: "=A1*2", value: 10 },
      },
    },
  ],
}

const openGrid = () => {
  const container = document.createElement("div")
  container.style.cssText = "width:600px;height:400px"
  document.body.append(container)
  const { univer, univerAPI } = createUniver({
    locale: LocaleType.EN_US,
    locales: {},
    presets: [UniverSheetsCorePreset({ container })],
  })
  onTestFinished(() => {
    univer.dispose()
    container.remove()
  })
  const book = univerAPI.createWorkbook(toUniverWorkbookData("book", WORKBOOK))
  const cells = (tab = 0) => fromUniverWorkbookData(book.save(), () => undefined).tabs[tab]!.cells
  return { book, cells }
}

const result = (value: number) => expect.objectContaining({ value, stale: true })

test("keeps an imported result that moves, comes back or is copied", async () => {
  const { book, cells } = openGrid()
  const sheet = book.getActiveSheet()
  sheet.getRange("A1").setValue(6)
  await expect.poll(() => cells()["D1"]?.value, { timeout: 5000 }).toBe(12)
  expect(cells()["B1"]).toEqual(result(789))

  sheet.insertRowBefore(0)
  await expect.poll(() => cells()["D2"]?.value, { timeout: 5000 }).toBe(12)
  expect(cells()["B2"]).toEqual(result(789))
  expect(cells()["C2"]).toEqual(result(7))

  sheet.getRange("B2").setValue(3)
  expect(cells()["B2"]).toEqual({ input: 3 })
  await book.undo()
  await expect.poll(() => cells()["B2"], { timeout: 5000 }).toEqual(result(789))

  book.duplicateActiveSheet()
  await expect.poll(() => cells(1)["B2"], { timeout: 5000 }).toEqual(result(789))
})

test("does not give a new formula the result of the one it replaces", async () => {
  const { book, cells } = openGrid()
  book.getActiveSheet().getRange("B1").setValue({ f: "=OTHER(A1)", v: null, t: null })
  await expect.poll(() => cells()["B1"], { timeout: 5000 }).toEqual({ input: "=OTHER(A1)", value: "#NAME?" })
})

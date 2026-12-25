import { expect, test } from "vitest"
import type { SheetCell } from "../../../shared/artifact.ts"
import { createResultLabels } from "./outdatedResults.ts"

const labelResults = createResultLabels(new Set(["SUM", "LET", "INDIRECT"]))

const label = (calculating: boolean, cells: Record<string, SheetCell>, other: Record<string, SheetCell> = {}) =>
  labelResults(
    {
      tabs: [
        { id: "a", name: "Data", cells },
        { id: "b", name: "My Notes", cells: other },
      ],
    },
    calculating,
  ).tabs.map((tab) => tab.cells)

test("drops results that are being calculated and leaves everything else", () => {
  const format = { bold: true }
  expect(label(true, { A1: { input: 5 }, B1: { input: "=sum(A1:A9)*10", value: 10, format } })[0]).toEqual({
    A1: { input: 5 },
    B1: { input: "=sum(A1:A9)*10", format },
  })
})

test.each([
  "=MYUDF(A1)",
  "=[1]Other!A1",
  "='[1]Other Book'!A1",
  "=A1*TaxRate",
  "=SUM(Table1[Total])",
  "=LET(x,A1,x*TaxRate)",
])("keeps and marks the result of %s", (input) => {
  expect(label(true, { A1: { input, value: 789 } })[0]).toEqual({ A1: { input, value: 789, stale: true } })
})

test("keeps and marks what is calculated from a kept result, on every tab", () => {
  const [data, notes] = label(
    true,
    {
      A1: { input: "=MYUDF(A9)", value: 1 },
      B1: { input: "=A1+1", value: 2 },
      C1: { input: "=SUM(B:B)", value: 2 },
      D1: { input: "=SUM(E1:E9)", value: 0 },
    },
    { A1: { input: "=Data!C1", value: 2 }, B1: { input: "=C1", value: 0 } },
  )
  expect(Object.keys(data!).filter((key) => data![key]!.stale)).toEqual(["A1", "B1", "C1"])
  expect(data!["D1"]).toEqual({ input: "=SUM(E1:E9)" })
  expect(notes).toEqual({ A1: { input: "=Data!C1", value: 2, stale: true }, B1: { input: "=C1" } })
})

test("does not mark a formula that never had a result", () => {
  expect(label(true, { A1: { input: "=FOO(1)", value: "#NAME?" }, B1: { input: "=FOO(1)" } })[0]).toEqual({
    A1: { input: "=FOO(1)" },
    B1: { input: "=FOO(1)" },
  })
})

test("keeps finished results, and marks only those that rest on one the grid cannot calculate", () => {
  const cells = {
    A1: { input: "=[1]Other!A1", value: 7 },
    B1: { input: "=A1+1", value: 8 },
    C1: { input: "=LET(x,D1,x+1)", value: 6 },
    E1: { input: "=SUM(D1:D9)", value: 5 },
    F1: { input: '=INDIRECT("E1")', value: 5 },
  }
  expect(label(false, cells)[0]).toEqual({
    A1: { ...cells.A1, stale: true },
    B1: { ...cells.B1, stale: true },
    C1: cells.C1,
    E1: cells.E1,
    F1: { ...cells.F1, stale: true },
  })
})

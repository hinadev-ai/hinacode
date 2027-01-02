import { expect, test } from "vitest"
import { toUniverWorkbookData } from "./univerWorkbook.ts"

test("a stored layout index past the last row or column does not grow the grid", () => {
  const { sheets } = toUniverWorkbookData("book", {
    tabs: [
      {
        id: "a",
        name: "A",
        widths: { "1000000000": 80, "2": 120 },
        heights: { "1000000000": 30, "150": 40 },
        hiddenRows: [1_000_000_000],
        hiddenColumns: [1_000_000_000, 30],
        cells: {},
      },
    ],
  })
  expect(sheets?.["a"]).toMatchObject({ rowCount: 151, columnCount: 31 })
  expect(Object.keys(sheets?.["a"]?.columnData ?? {})).toEqual(["2", "30"])
  expect(Object.keys(sheets?.["a"]?.rowData ?? {})).toEqual(["150"])
})

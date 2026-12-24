import type { SheetPreviewTab, SheetWorkbook } from "./artifact.ts"
import { cellDisplayText, formatAddress, tabBounds } from "@hinacode/artifacts/sheet-model"

const SAMPLE_ROWS = 5
const SAMPLE_COLS = 4
const MAX_CELL_CHARS = 24

export const sheetPreview = (
  workbook: SheetWorkbook,
): { readonly tabs: ReadonlyArray<SheetPreviewTab>; readonly sample: ReadonlyArray<ReadonlyArray<string>> } => {
  const tabs: SheetPreviewTab[] = workbook.tabs.map((tab) => {
    const { rows, columns } = tabBounds(tab)
    return { name: tab.name, rows, columns }
  })
  const first = workbook.tabs.find((tab) => tab.id === workbook.activeTab) ?? workbook.tabs[0]
  if (first === undefined) return { tabs, sample: [] }
  const { rows, columns } = tabBounds(first)
  const shownRows = Math.min(rows, SAMPLE_ROWS)
  const shownCols = Math.min(columns, SAMPLE_COLS)
  const sample: Array<Array<string>> = []
  for (let row = 0; row < shownRows; row += 1) {
    const line: string[] = []
    for (let column = 0; column < shownCols; column += 1) {
      line.push(cellDisplayText(first.cells[formatAddress(row, column)]).slice(0, MAX_CELL_CHARS))
    }
    sample.push(line)
  }
  return { tabs, sample }
}

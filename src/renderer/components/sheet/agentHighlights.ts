import { type CellRange, type ChangedCell, formatRange, parseAddress } from "@hinacode/artifacts/sheet-model"
import type { FWorkbook } from "@univerjs/preset-sheets-core"
import type { IDisposable } from "@univerjs/presets"

const STYLE = { stroke: "#d97706", strokeWidth: 2, fill: "rgba(217, 119, 6, 0.10)" }

// FIXME: Univer redraws every highlight whenever one is added
const MAX_OUTLINES = 200

export const groupCells = (addresses: ReadonlyArray<string>): ReadonlyArray<CellRange> => {
  const cells = addresses
    .flatMap((address) => parseAddress(address) ?? [])
    .toSorted((a, b) => a.row - b.row || a.column - b.column)
  const runs: Array<CellRange> = []
  for (const cell of cells) {
    const last = runs.at(-1)
    if (last !== undefined && last.end.row === cell.row && last.end.column === cell.column - 1) {
      runs[runs.length - 1] = { start: last.start, end: cell }
    } else {
      runs.push({ start: cell, end: cell })
    }
  }
  const blocks = new Map<string, CellRange>()
  const done: Array<CellRange> = []
  for (const run of runs) {
    const columns = `${run.start.column}:${run.end.column}`
    const above = blocks.get(columns)
    if (above !== undefined && above.end.row === run.start.row - 1) {
      blocks.set(columns, { start: above.start, end: run.end })
    } else {
      if (above !== undefined) done.push(above)
      blocks.set(columns, run)
    }
  }
  return [...done, ...blocks.values()]
}

const keyOf = ({ tabId, address }: ChangedCell) => `${tabId}:${address}`

export type AgentHighlights = ReturnType<typeof createAgentHighlights>

export const createAgentHighlights = (book: Pick<FWorkbook, "getActiveSheet">) => {
  const changed = new Map<string, ChangedCell>()
  let outlines: ReadonlyArray<IDisposable> = []

  const draw = () => {
    for (const outline of outlines) outline.dispose()
    const sheet = book.getActiveSheet()
    const tabId = sheet?.getSheetId()
    const addresses = [...changed.values()].flatMap((cell) => (cell.tabId === tabId ? [cell.address] : []))
    outlines = groupCells(addresses)
      .slice(0, MAX_OUTLINES)
      .map((range) => sheet.getRange(formatRange(range)).highlight(STYLE))
  }

  return {
    count: () => changed.size,
    draw,
    add: (cells: ReadonlyArray<ChangedCell>) => {
      for (const cell of cells) changed.set(keyOf(cell), cell)
      draw()
    },
    drop: (cells: ReadonlyArray<ChangedCell>) => {
      const dropped = cells.filter((cell) => changed.delete(keyOf(cell)))
      if (dropped.length > 0) draw()
    },
    clear: () => {
      changed.clear()
      draw()
    },
  }
}

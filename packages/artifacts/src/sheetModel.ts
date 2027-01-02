import { alignLines, type Lines } from "./sheetAlign.ts"

export type SheetCellValue = string | number | boolean
export type SheetAlign = "left" | "center" | "right"
export type SheetWrap = "overflow" | "wrap" | "clip"

export type SheetCellFormat = {
  readonly bold?: boolean | undefined
  readonly italic?: boolean | undefined
  readonly underline?: boolean | undefined
  readonly strikethrough?: boolean | undefined
  readonly color?: string | undefined
  readonly fill?: string | undefined
  readonly align?: SheetAlign | undefined
  readonly number?: string | undefined
  readonly fontSize?: number | undefined
  readonly wrap?: SheetWrap | undefined
  readonly border?: boolean | undefined
}

export type SheetCell = {
  readonly input: SheetCellValue
  readonly value?: SheetCellValue | null | undefined
  readonly format?: SheetCellFormat | undefined
}

export type SheetTab = {
  readonly id: string
  readonly name: string
  readonly frozenRows?: number | undefined
  readonly frozenColumns?: number | undefined
  readonly widths?: Readonly<Record<string, number>> | undefined
  readonly heights?: Readonly<Record<string, number>> | undefined
  readonly hiddenRows?: ReadonlyArray<number> | undefined
  readonly hiddenColumns?: ReadonlyArray<number> | undefined
  readonly cells: Readonly<Record<string, SheetCell>>
}

type SheetSizes = SheetTab["widths"]
type SheetHidden = SheetTab["hiddenRows"]

export type SheetWorkbook = {
  readonly tabs: ReadonlyArray<SheetTab>
  readonly activeTab?: string | undefined
}

export type CellCoordinate = { readonly row: number; readonly column: number }
export type CellRange = { readonly start: CellCoordinate; readonly end: CellCoordinate }
export type ChangedCell = { readonly tabId: string; readonly address: string }

export const MAX_ROWS = 1_048_576
export const MAX_COLUMNS = 16_384

const CELL_ADDRESS = /^([A-Z]{1,3})([1-9]\d{0,5})$/

export const EMPTY_WORKBOOK: SheetWorkbook = {
  tabs: [{ id: "sheet1", name: "Sheet 1", cells: {} }],
  activeTab: "sheet1",
}

export const columnIndexFromLetters = (letters: string) => {
  let result = 0
  for (const letter of letters) result = result * 26 + (letter.charCodeAt(0) - 64)
  return result - 1
}

export const columnLettersFromIndex = (column: number) => {
  let letters = ""
  for (let value = column + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    letters = String.fromCharCode(65 + ((value - 1) % 26)) + letters
  }
  return letters
}

export const parseAddress = (address: string): CellCoordinate | null => {
  const match = CELL_ADDRESS.exec(address.trim().toUpperCase())
  if (match === null) return null
  const [, letters = "", digits = ""] = match
  return { row: Number(digits) - 1, column: columnIndexFromLetters(letters) }
}

export const formatAddress = (row: number, column: number) => `${columnLettersFromIndex(column)}${row + 1}`

export const parseRange = (range: string): CellRange | null => {
  const [from = "", to = from, ...rest] = range.split(":")
  const start = parseAddress(from)
  const end = parseAddress(to)
  if (start === null || end === null || rest.length > 0) return null
  return {
    start: { row: Math.min(start.row, end.row), column: Math.min(start.column, end.column) },
    end: { row: Math.max(start.row, end.row), column: Math.max(start.column, end.column) },
  }
}

export const formatRange = ({ start, end }: CellRange) => {
  const from = formatAddress(start.row, start.column)
  const to = formatAddress(end.row, end.column)
  return from === to ? from : `${from}:${to}`
}

export const isFormula = (value: SheetCellValue): value is string => typeof value === "string" && value.startsWith("=")

const PLAIN_NUMBER = /^-?(?:\d+\.?\d*|\.\d+)$/
const LEADING_ZERO = /^-?0\d/

export const parseCellInput = (raw: string): SheetCellValue => {
  const trimmed = raw.trim()
  if (trimmed === "TRUE" || trimmed === "true") return true
  if (trimmed === "FALSE" || trimmed === "false") return false
  if (!PLAIN_NUMBER.test(trimmed) || LEADING_ZERO.test(trimmed)) return raw
  const number = Number(trimmed)
  return trimmed.includes(".") || Number.isSafeInteger(number) ? number : raw
}

export const slugTabId = (name: string, used: ReadonlySet<string>) => {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "sheet"
  if (!used.has(base)) return base
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}-${suffix}`
    if (!used.has(candidate)) return candidate
  }
}

export const cleanFormat = (format: SheetCellFormat | undefined): SheetCellFormat | undefined => {
  const entries = Object.entries(format ?? {})
    .filter(([, value]) => value !== undefined && value !== false && value !== "")
    .sort(([left], [right]) => (left < right ? -1 : 1))
  return entries.length === 0 ? undefined : Object.fromEntries(entries)
}

export const sameCell = (left: SheetCell | undefined, right: SheetCell | undefined) =>
  left === undefined || right === undefined
    ? left === right
    : left.input === right.input &&
      JSON.stringify(cleanFormat(left.format)) === JSON.stringify(cleanFormat(right.format))

export const workbookSignature = (workbook: SheetWorkbook) =>
  JSON.stringify(
    workbook.tabs.map((tab) => ({
      id: tab.id,
      name: tab.name,
      frozenRows: tab.frozenRows ?? 0,
      frozenColumns: tab.frozenColumns ?? 0,
      widths: tab.widths ?? {},
      heights: tab.heights ?? {},
      hiddenRows: tab.hiddenRows ?? [],
      hiddenColumns: tab.hiddenColumns ?? [],
      cells: Object.keys(tab.cells)
        .sort()
        .map((key) => {
          const cell = tab.cells[key]
          return [key, cell?.input, cell?.value ?? null, cleanFormat(cell?.format) ?? null]
        }),
    })),
  )

const AXIS_INDEX = /^(?:0|[1-9]\d{0,6})$/

export const isAxisIndex = (index: string | number, limit: number) =>
  AXIS_INDEX.test(String(index)) && Number(index) < limit

const sizesInRange = (sizes: SheetSizes, limit: number) =>
  sizes && Object.fromEntries(Object.entries(sizes).filter(([index]) => isAxisIndex(index, limit)))

export const keepLayoutInRange = (tab: SheetTab): SheetTab => ({
  ...tab,
  ...(tab.widths && { widths: sizesInRange(tab.widths, MAX_COLUMNS) }),
  ...(tab.heights && { heights: sizesInRange(tab.heights, MAX_ROWS) }),
  ...(tab.hiddenRows && { hiddenRows: tab.hiddenRows.filter((row) => isAxisIndex(row, MAX_ROWS)) }),
  ...(tab.hiddenColumns && {
    hiddenColumns: tab.hiddenColumns.filter((column) => isAxisIndex(column, MAX_COLUMNS)),
  }),
})

const keysOf = (...records: ReadonlyArray<Readonly<Record<string, unknown>> | undefined>) =>
  new Set(records.flatMap((record) => Object.keys(record ?? {})))

export const diffCells = (before: SheetWorkbook, after: SheetWorkbook): ReadonlyArray<ChangedCell> => {
  const beforeTabs = new Map(before.tabs.map((tab) => [tab.id, tab]))
  return after.tabs.flatMap((tab) => {
    const previous = beforeTabs.get(tab.id)
    return [...keysOf(previous?.cells, tab.cells)]
      .filter((address) => !sameCell(previous?.cells[address], tab.cells[address]))
      .map((address) => ({ tabId: tab.id, address }))
  })
}

const pick = <A>(base: A, remote: A, local: A) => (remote === base ? local : remote)

const mergeSizes = (base: SheetSizes, remote: SheetSizes, local: SheetSizes) => {
  const sizes: Record<string, number> = {}
  for (const key of keysOf(remote, local)) {
    const size = pick(base?.[key], remote?.[key], local?.[key])
    if (size !== undefined) sizes[key] = size
  }
  return sizes
}

const mergeHidden = (base: SheetHidden, remote: SheetHidden, local: SheetHidden) => {
  const [before, theirs, ours] = [new Set(base), new Set(remote), new Set(local)]
  return [...new Set([...theirs, ...ours])]
    .filter((index) => pick(before.has(index), theirs.has(index), ours.has(index)))
    .toSorted((left, right) => left - right)
}

const REFERENCES = /\$?[A-Z]{1,3}\$?\d+|#REF!/gi

const linesOf = (tab: SheetTab, axis: keyof CellCoordinate): Lines => {
  const cells = Object.entries(tab.cells)
    .flatMap(([address, { input }]) => {
      const coordinate = parseAddress(address)
      if (coordinate === null || input === "") return []
      return [{ coordinate, text: isFormula(input) ? input.replace(REFERENCES, "#") : String(input) }]
    })
    .toSorted(
      (left, right) => left.coordinate.row - right.coordinate.row || left.coordinate.column - right.coordinate.column,
    )
  const lines = new Map<number, string[]>()
  for (const { coordinate, text } of cells) {
    const line = lines.get(coordinate[axis])
    if (line === undefined) lines.set(coordinate[axis], [text])
    else line.push(text)
  }
  return lines
}

const mergeAxis = (
  tabs: { readonly base: SheetTab | undefined; readonly remote: SheetTab; readonly local: SheetTab },
  axis: keyof CellCoordinate,
) => {
  const { base, remote, local } = tabs
  const [sizes, hidden] = axis === "row" ? (["heights", "hiddenRows"] as const) : (["widths", "hiddenColumns"] as const)
  const hasLayout = [base, local].some((tab) => tab?.[sizes] !== undefined || tab?.[hidden] !== undefined)
  const moved =
    base !== undefined && hasLayout
      ? alignLines(linesOf(base, axis), linesOf(remote, axis))
      : (index: number): number | null => index
  const moveSizes = (tab: SheetTab | undefined) =>
    Object.fromEntries(
      Object.entries(tab?.[sizes] ?? {}).flatMap(([key, size]) => {
        const index = moved(Number(key))
        return index === null ? [] : [[String(index), size]]
      }),
    )
  const moveHidden = (tab: SheetTab | undefined) => (tab?.[hidden] ?? []).flatMap((index) => moved(index) ?? [])
  return {
    sizes: mergeSizes(moveSizes(base), remote[sizes], moveSizes(local)),
    hidden: mergeHidden(moveHidden(base), remote[hidden], moveHidden(local)),
  }
}

const mergeTab = (base: SheetTab | undefined, remote: SheetTab, local: SheetTab): SheetTab => {
  const cells: Record<string, SheetCell> = {}
  for (const key of keysOf(remote.cells, local.cells)) {
    const cell = sameCell(base?.cells[key], remote.cells[key]) ? local.cells[key] : remote.cells[key]
    if (cell !== undefined) cells[key] = cell
  }
  const { sizes: heights, hidden: hiddenRows } = mergeAxis({ base, remote, local }, "row")
  const { sizes: widths, hidden: hiddenColumns } = mergeAxis({ base, remote, local }, "column")
  const frozenRows = pick(base?.frozenRows ?? 0, remote.frozenRows ?? 0, local.frozenRows ?? 0)
  const frozenColumns = pick(base?.frozenColumns ?? 0, remote.frozenColumns ?? 0, local.frozenColumns ?? 0)
  return keepLayoutInRange({
    id: remote.id,
    name: pick(base?.name, remote.name, local.name) ?? remote.name,
    ...(frozenRows === 0 ? {} : { frozenRows }),
    ...(frozenColumns === 0 ? {} : { frozenColumns }),
    ...(Object.keys(widths).length === 0 ? {} : { widths }),
    ...(Object.keys(heights).length === 0 ? {} : { heights }),
    ...(hiddenRows.length === 0 ? {} : { hiddenRows }),
    ...(hiddenColumns.length === 0 ? {} : { hiddenColumns }),
    cells,
  })
}

const sameTab = (left: SheetTab, right: SheetTab) =>
  left.name === right.name &&
  [...keysOf(left.cells, right.cells)].every((key) => sameCell(left.cells[key], right.cells[key]))

export const mergeWorkbooks = (base: SheetWorkbook, remote: SheetWorkbook, local: SheetWorkbook): SheetWorkbook => {
  const baseTabs = new Map(base.tabs.map((tab) => [tab.id, tab]))
  const localTabs = new Map(local.tabs.map((tab) => [tab.id, tab]))
  const remoteIds = new Set(remote.tabs.map((tab) => tab.id))
  const merged = remote.tabs.flatMap((remoteTab) => {
    const baseTab = baseTabs.get(remoteTab.id)
    const localTab = localTabs.get(remoteTab.id)
    if (localTab !== undefined) return [mergeTab(baseTab, remoteTab, localTab)]
    return baseTab !== undefined && sameTab(baseTab, remoteTab) ? [] : [remoteTab]
  })
  const added = local.tabs.filter((tab) => !remoteIds.has(tab.id) && !baseTabs.has(tab.id))
  const tabs = [...merged, ...added]
  const finalTabs = tabs.length > 0 ? tabs : remote.tabs
  const activeTab = [local.activeTab, remote.activeTab].find((id) => finalTabs.some((tab) => tab.id === id))
  return { tabs: finalTabs, activeTab: activeTab ?? finalTabs[0]?.id }
}

export const tabBounds = (tab: SheetTab) => {
  let rows = 0
  let columns = 0
  for (const key of Object.keys(tab.cells)) {
    const coordinate = parseAddress(key)
    if (coordinate === null) continue
    rows = Math.max(rows, coordinate.row + 1)
    columns = Math.max(columns, coordinate.column + 1)
  }
  return { rows, columns }
}

const DAY_MS = 86_400_000
const EPOCH_SERIAL = 25_569

export const serialFromDate = (date: Date) => date.getTime() / DAY_MS + EPOCH_SERIAL

const isDatePattern = (pattern: string) => /[ydhs]/i.test(pattern.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ""))

export const dateText = (value: unknown, pattern: string | undefined): string | null => {
  if (typeof value !== "number" || pattern === undefined || !isDatePattern(pattern)) return null
  const date = new Date(Math.round(((value - EPOCH_SERIAL) * DAY_MS) / 1000) * 1000)
  if (Number.isNaN(date.getTime())) return null
  const [day = "", time = ""] = date.toISOString().split("T")
  const clock = time.slice(0, time.startsWith("00:00:00") ? 0 : 5)
  if (value >= 0 && value < 1) return time.slice(0, 5)
  return clock === "" ? day : `${day} ${clock}`
}

export const cellDisplayText = (cell: SheetCell | undefined): string => {
  if (cell === undefined) return ""
  const value = isFormula(cell.input) ? (cell.value ?? cell.input) : cell.input
  return dateText(value, cell.format?.number) ?? String(value)
}

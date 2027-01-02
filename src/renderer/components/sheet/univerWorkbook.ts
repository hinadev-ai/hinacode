import {
  BooleanNumber,
  CellValueType,
  getNumfmtParseValueFilter,
  HorizontalAlign,
  type ICellData,
  isTextFormat,
  type IColumnData,
  type IRowData,
  type IStyleData,
  type IWorkbookData,
  type IWorksheetData,
  type IObjectArrayPrimitiveType,
  type Nullable,
  WrapStrategy,
} from "@univerjs/presets"
import type {
  SheetAlign,
  SheetCell,
  SheetCellFormat,
  SheetTab,
  SheetWorkbook,
  SheetWrap,
} from "../../../shared/artifact.ts"
import {
  formatAddress,
  isFormula,
  keepLayoutInRange,
  parseAddress,
  parseCellInput,
  tabBounds,
} from "@hinacode/artifacts/sheet-model"

const MIN_ROWS = 100
const MIN_COLUMNS = 26
const EXTRA_ROWS = 40
const EXTRA_COLUMNS = 10

const toUniverAlign = (align: SheetAlign | undefined): HorizontalAlign | undefined => {
  switch (align) {
    case "left":
      return HorizontalAlign.LEFT
    case "center":
      return HorizontalAlign.CENTER
    case "right":
      return HorizontalAlign.RIGHT
    default:
      return undefined
  }
}

const fromUniverAlign = (align: Nullable<HorizontalAlign>): SheetAlign | undefined => {
  switch (align) {
    case HorizontalAlign.LEFT:
      return "left"
    case HorizontalAlign.CENTER:
      return "center"
    case HorizontalAlign.RIGHT:
      return "right"
    default:
      return undefined
  }
}

const toUniverWrap = (wrap: SheetWrap | undefined): WrapStrategy | undefined => {
  switch (wrap) {
    case "overflow":
      return WrapStrategy.OVERFLOW
    case "wrap":
      return WrapStrategy.WRAP
    case "clip":
      return WrapStrategy.CLIP
    default:
      return undefined
  }
}

const fromUniverWrap = (wrap: Nullable<WrapStrategy>): SheetWrap | undefined => {
  switch (wrap) {
    case WrapStrategy.OVERFLOW:
      return "overflow"
    case WrapStrategy.WRAP:
      return "wrap"
    case WrapStrategy.CLIP:
      return "clip"
    default:
      return undefined
  }
}

const toUniverStyle = (format: SheetCellFormat | undefined): IStyleData | undefined => {
  if (format === undefined) return undefined
  const style: IStyleData = {}
  if (format.bold) style.bl = BooleanNumber.TRUE
  if (format.italic) style.it = BooleanNumber.TRUE
  if (format.underline) style.ul = { s: BooleanNumber.TRUE }
  if (format.strikethrough) style.st = { s: BooleanNumber.TRUE }
  if (format.color !== undefined) style.cl = { rgb: format.color }
  if (format.fill !== undefined) style.bg = { rgb: format.fill }
  const ht = toUniverAlign(format.align)
  if (ht !== undefined) style.ht = ht
  if (format.number !== undefined) style.n = { pattern: format.number }
  if (format.fontSize !== undefined) style.fs = format.fontSize
  const tb = toUniverWrap(format.wrap)
  if (tb !== undefined) style.tb = tb
  if (format.border) {
    const thin = { s: 1, cl: { rgb: "#d4d4d8" } }
    style.bd = { t: thin, r: thin, b: thin, l: thin }
  }
  return Object.keys(style).length === 0 ? undefined : style
}

export const toUniverCell = (cell: SheetCell): ICellData => {
  const s = toUniverStyle(cell.format)
  if (typeof cell.input === "string" && cell.input.startsWith("=")) {
    return {
      f: cell.input,
      ...(cell.value === undefined || cell.value === null
        ? {}
        : {
            v: typeof cell.value === "boolean" ? (cell.value ? 1 : 0) : cell.value,
            t:
              typeof cell.value === "boolean"
                ? CellValueType.BOOLEAN
                : typeof cell.value === "number"
                  ? CellValueType.NUMBER
                  : CellValueType.STRING,
          }),
      ...(s === undefined ? {} : { s }),
    }
  }
  if (typeof cell.input === "boolean") {
    return { v: cell.input ? 1 : 0, t: CellValueType.BOOLEAN, ...(s === undefined ? {} : { s }) }
  }
  if (typeof cell.input === "number") {
    return { v: cell.input, t: CellValueType.NUMBER, ...(s === undefined ? {} : { s }) }
  }
  return { v: cell.input, t: CellValueType.STRING, ...(s === undefined ? {} : { s }) }
}

const normalizeHex = (color: Nullable<string>): string | undefined => {
  if (typeof color !== "string") return undefined
  const trimmed = color.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase()
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
  }
  return undefined
}

const extractStyle = (
  raw: Nullable<string | IStyleData>,
  styles: Record<string, Nullable<IStyleData>> | undefined,
): IStyleData | null => {
  if (raw === undefined || raw === null) return null
  if (typeof raw === "string") return styles?.[raw] ?? null
  return raw
}

const fromUniverStyle = (style: IStyleData | null): SheetCellFormat | undefined => {
  if (style === null) return undefined
  const color = normalizeHex(style.cl?.rgb)
  const fill = normalizeHex(style.bg?.rgb)
  const align = fromUniverAlign(style.ht)
  const pattern = style.n?.pattern
  const number = typeof pattern === "string" && pattern !== "" && pattern !== "General" ? pattern : undefined
  const fontSize = typeof style.fs === "number" && style.fs > 0 && style.fs !== 11 ? style.fs : undefined
  const wrapRaw = fromUniverWrap(style.tb)
  const wrap = wrapRaw !== undefined && wrapRaw !== "overflow" ? wrapRaw : undefined
  const border = style.bd && (style.bd.t || style.bd.r || style.bd.b || style.bd.l) ? true : undefined
  const format: SheetCellFormat = {
    ...(style.bl === BooleanNumber.TRUE ? { bold: true } : {}),
    ...(style.it === BooleanNumber.TRUE ? { italic: true } : {}),
    ...(style.ul?.s === BooleanNumber.TRUE ? { underline: true } : {}),
    ...(style.st?.s === BooleanNumber.TRUE ? { strikethrough: true } : {}),
    ...(color === undefined ? {} : { color }),
    ...(fill === undefined ? {} : { fill }),
    ...(align === undefined ? {} : { align }),
    ...(number === undefined ? {} : { number }),
    ...(fontSize === undefined ? {} : { fontSize }),
    ...(wrap === undefined ? {} : { wrap }),
    ...(border === undefined ? {} : { border }),
  }
  return Object.keys(format).length === 0 ? undefined : format
}

const cellScalar = (cell: ICellData): string | number | boolean | null => {
  if (cell.v === undefined || cell.v === null) {
    const body = cell.p?.body?.dataStream
    if (typeof body === "string") {
      const cleaned = body.replace(/\r?\n$/, "")
      return cleaned === "" ? null : cleaned
    }
    return null
  }
  if (cell.t === CellValueType.BOOLEAN || typeof cell.v === "boolean") {
    return cell.v === true || cell.v === 1 || cell.v === "TRUE"
  }
  if (typeof cell.v === "number") return cell.v
  return String(cell.v)
}

const NO_STYLE = {
  bl: null,
  it: null,
  ul: null,
  st: null,
  cl: null,
  bg: null,
  ht: null,
  n: null,
  fs: null,
  tb: null,
  bd: null,
}
const NO_CONTENT = { v: null, t: null, f: null, si: null, p: null }

const univerContent = (cell: SheetCell | undefined): ICellData => {
  const { s: _style, ...content } = cell === undefined ? {} : toUniverCell(cell)
  return { ...NO_CONTENT, ...content }
}

export const replaceUniverCell = (cell: SheetCell | undefined): ICellData => {
  const style = toUniverStyle(cell?.format)
  return { ...univerContent(cell), s: style === undefined ? null : ({ ...NO_STYLE, ...style } as IStyleData) }
}

export const typedUniverCell = (text: string, currentFormat: string): ICellData => {
  if (text === "") return univerContent(undefined)
  const input = parseCellInput(text)
  const parsed =
    typeof input === "string" && !isFormula(input) && !isTextFormat(currentFormat)
      ? getNumfmtParseValueFilter(input)
      : null
  if (typeof parsed?.v !== "number" || !parsed.z) return univerContent({ input })
  return { ...univerContent({ input: parsed.v }), s: { n: { pattern: parsed.z } } }
}

const freezeAt = (count: number) => (count > 0 ? count : -1)

export const univerFreeze = (tab: SheetTab) => ({
  xSplit: tab.frozenColumns ?? 0,
  ySplit: tab.frozenRows ?? 0,
  startRow: freezeAt(tab.frozenRows ?? 0),
  startColumn: freezeAt(tab.frozenColumns ?? 0),
})

const pastLast = (sizes: SheetTab["widths"], hidden: ReadonlyArray<number> = []) =>
  [...Object.keys(sizes ?? {}).map(Number), ...hidden].reduce((end, index) => Math.max(end, index + 1), 0)

export const univerSize = (tab: SheetTab) => {
  const { rows, columns } = tabBounds(tab)
  return {
    rowCount: Math.max(MIN_ROWS, rows + EXTRA_ROWS, pastLast(tab.heights, tab.hiddenRows)),
    columnCount: Math.max(MIN_COLUMNS, columns + EXTRA_COLUMNS, pastLast(tab.widths, tab.hiddenColumns)),
  }
}

const withHidden = <A extends { hd?: BooleanNumber }>(
  data: Record<string, A>,
  hidden: ReadonlyArray<number> = [],
): Record<string, A | { hd: BooleanNumber }> => ({
  ...data,
  ...Object.fromEntries(hidden.map((index) => [index, { ...data[index], hd: BooleanNumber.TRUE }])),
})

const mapSizes = <A>(sizes: SheetTab["widths"], toData: (pixels: number) => A) =>
  Object.fromEntries(Object.entries(sizes ?? {}).map(([index, pixels]) => [index, toData(pixels)]))

const readAxis = <A extends { hd?: BooleanNumber }>(
  axis: IObjectArrayPrimitiveType<A> | undefined,
  sizeOf: (data: A) => number | undefined,
) => {
  const sizes: Record<string, number> = {}
  const hidden: number[] = []
  for (const [index, data] of Object.entries(axis ?? {})) {
    if (data === undefined || data === null) continue
    const pixels = sizeOf(data)
    const size = pixels === undefined ? undefined : Math.round(pixels)
    if (size !== undefined && size > 0) sizes[index] = size
    if (data.hd === BooleanNumber.TRUE || size === 0) hidden.push(Number(index))
  }
  return { sizes, hidden }
}

const toUniverSheet = (stored: SheetTab): Partial<IWorksheetData> => {
  const tab = keepLayoutInRange(stored)
  const cellData: Record<number, Record<number, ICellData>> = {}
  for (const [address, cell] of Object.entries(tab.cells)) {
    const coordinate = parseAddress(address)
    if (coordinate === null) continue
    const row = (cellData[coordinate.row] ??= {})
    row[coordinate.column] = toUniverCell(cell)
  }
  return {
    id: tab.id,
    name: tab.name,
    ...univerSize(tab),
    cellData,
    columnData: withHidden(
      mapSizes(tab.widths, (w): Partial<IColumnData> => ({ w })),
      tab.hiddenColumns,
    ),
    rowData: withHidden(
      mapSizes(tab.heights, (h): Partial<IRowData> => ({ h, ia: BooleanNumber.FALSE })),
      tab.hiddenRows,
    ),
    freeze: univerFreeze(tab),
  }
}

export const toUniverWorkbookData = (id: string, workbook: SheetWorkbook): Partial<IWorkbookData> => ({
  id,
  name: id,
  styles: {},
  sheetOrder: workbook.tabs.map((tab) => tab.id),
  sheets: Object.fromEntries(workbook.tabs.map((tab) => [tab.id, toUniverSheet(tab)])),
})

type FormulaLookup = (sheetId: string, row: number, column: number) => string | undefined

export const fromUniverWorkbookData = (
  snapshot: IWorkbookData,
  formulaAt: FormulaLookup,
  activeTabId?: string,
): SheetWorkbook => {
  const order = snapshot.sheetOrder.length > 0 ? snapshot.sheetOrder : Object.keys(snapshot.sheets)
  const tabs: SheetTab[] = []

  for (const sheetId of order) {
    const raw = snapshot.sheets[sheetId]
    if (raw === undefined) continue
    const cells: Record<string, SheetCell> = {}
    const cellData = raw.cellData ?? {}
    for (const [rowKey, rowCells] of Object.entries(cellData)) {
      const rowIndex = Number(rowKey)
      if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowCells === undefined) continue
      for (const [colKey, rawCell] of Object.entries(rowCells)) {
        const colIndex = Number(colKey)
        const cell = rawCell as Nullable<ICellData>
        if (!Number.isInteger(colIndex) || colIndex < 0 || cell === undefined || cell === null) continue
        const text = cell.f ?? (cell.si ? formulaAt(sheetId, rowIndex, colIndex) : undefined)
        const formula = text?.startsWith("=") ? text : null
        const computed = cellScalar(cell)
        const format = fromUniverStyle(extractStyle(cell.s, snapshot.styles))
        if (formula === null && (computed === null || computed === "") && format === undefined) continue
        const address = formatAddress(rowIndex, colIndex)
        cells[address] = {
          input: formula ?? computed ?? "",
          ...(formula !== null && computed !== null ? { value: computed } : {}),
          ...(format === undefined ? {} : { format }),
        }
      }
    }
    const { sizes: widths, hidden: hiddenColumns } = readAxis(raw.columnData, (column) => column.w)
    const { sizes: heights, hidden: hiddenRows } = readAxis(raw.rowData, (row) =>
      row.ia === BooleanNumber.FALSE ? (row.h ?? raw.defaultRowHeight) : undefined,
    )
    const frozenRows = raw.freeze && raw.freeze.ySplit > 0 ? raw.freeze.ySplit : undefined
    const frozenColumns = raw.freeze && raw.freeze.xSplit > 0 ? raw.freeze.xSplit : undefined
    const tab: SheetTab = {
      id: raw.id || sheetId,
      name: raw.name || `Sheet ${tabs.length + 1}`,
      ...(frozenRows === undefined ? {} : { frozenRows }),
      ...(frozenColumns === undefined ? {} : { frozenColumns }),
      ...(Object.keys(widths).length > 0 ? { widths } : {}),
      ...(Object.keys(heights).length > 0 ? { heights } : {}),
      ...(hiddenRows.length > 0 ? { hiddenRows } : {}),
      ...(hiddenColumns.length > 0 ? { hiddenColumns } : {}),
      cells,
    }
    tabs.push(keepLayoutInRange(tab))
  }

  const finalTabs = tabs.length > 0 ? tabs : [{ id: "sheet1", name: "Sheet 1", cells: {} }]
  const activeTab = finalTabs.find((tab) => tab.id === activeTabId)?.id ?? finalTabs[0]!.id
  return { tabs: finalTabs, activeTab }
}

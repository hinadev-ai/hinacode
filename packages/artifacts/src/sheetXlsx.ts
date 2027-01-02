import ExcelJS from "exceljs"
import { renameReferences } from "./sheetFormula.ts"
import {
  cellDisplayText,
  EMPTY_WORKBOOK,
  formatAddress,
  isFormula,
  keepLayoutInRange,
  parseAddress,
  parseCellInput,
  serialFromDate,
  type SheetAlign,
  type SheetCell,
  type SheetCellFormat,
  type SheetCellValue,
  type SheetTab,
  type SheetWorkbook,
  slugTabId,
  tabBounds,
} from "./sheetModel.ts"

const hexFromArgb = (argb: string | undefined): string | undefined => {
  if (argb === undefined || !/^[0-9a-fA-F]{6,8}$/.test(argb)) return undefined
  const rgb = argb.length === 8 ? argb.slice(2) : argb
  return `#${rgb.toLowerCase()}`
}

const argbFromHex = (hex: string): string | undefined => {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim())
  return match === null ? undefined : `FF${match[1]!.toUpperCase()}`
}

const scalarValue = (raw: unknown): SheetCellValue | null => {
  if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") return raw
  if (raw instanceof Date) return serialFromDate(raw)
  if (typeof raw === "object" && raw !== null) {
    if ("richText" in raw && Array.isArray((raw as { richText: unknown[] }).richText)) {
      return (raw as { richText: Array<{ text?: unknown }> }).richText
        .map((part) => (typeof part.text === "string" ? part.text : ""))
        .join("")
    }
    if ("text" in raw && typeof (raw as { text: unknown }).text === "string") {
      return (raw as { text: string }).text
    }
    if ("result" in raw) return scalarValue((raw as { result: unknown }).result)
    if ("error" in raw && typeof (raw as { error: unknown }).error === "string") {
      return (raw as { error: string }).error
    }
  }
  return null
}

const alignFromExcel = (horizontal: string | undefined): SheetAlign | undefined =>
  horizontal === "left" || horizontal === "center" || horizontal === "right" ? horizontal : undefined

const MAX_NAME_LENGTH = 31

const excelNames = (tabs: ReadonlyArray<SheetTab>): ReadonlyArray<string> => {
  const used = new Set(["history"])
  return tabs.map((tab) => {
    const base =
      tab.name
        .replace(/[*?:\\/[\]]/g, " ")
        .slice(0, MAX_NAME_LENGTH)
        .replace(/^[\s']+|[\s']+$/g, "") || "Sheet"
    let name = base
    for (let copy = 2; used.has(name.toLowerCase()); copy += 1) {
      const suffix = ` (${copy})`
      name = `${base.slice(0, MAX_NAME_LENGTH - suffix.length)}${suffix}`
    }
    used.add(name.toLowerCase())
    return name
  })
}

const POINTS_PER_PIXEL = 0.75

export const workbookToXlsx = async (workbook: SheetWorkbook): Promise<Uint8Array<ArrayBuffer>> => {
  const book = new ExcelJS.Workbook()
  const names = excelNames(workbook.tabs)
  const renamed = new Map(
    workbook.tabs.flatMap((tab, index) => {
      const name = names[index]
      return name === undefined || name === tab.name ? [] : [[tab.name.toLowerCase(), name] as const]
    }),
  )
  for (const [index, tab] of workbook.tabs.entries()) {
    const frozenRows = tab.frozenRows ?? 0
    const frozenColumns = tab.frozenColumns ?? 0
    const views: Partial<ExcelJS.WorksheetViewFrozen>[] =
      frozenRows > 0 || frozenColumns > 0 ? [{ state: "frozen", ySplit: frozenRows, xSplit: frozenColumns }] : []
    const worksheet = book.addWorksheet(names[index], { views })
    if (tab.widths !== undefined) {
      for (const [colKey, px] of Object.entries(tab.widths)) {
        const colIndex = Number(colKey)
        if (Number.isInteger(colIndex) && colIndex >= 0 && px > 0) {
          worksheet.getColumn(colIndex + 1).width = Math.max(6, Math.round((px / 7) * 10) / 10)
        }
      }
    }
    for (const [row, px] of Object.entries(tab.heights ?? {}))
      worksheet.getRow(Number(row) + 1).height = px * POINTS_PER_PIXEL
    for (const hiddenRow of tab.hiddenRows ?? []) {
      const row = worksheet.getRow(hiddenRow + 1)
      row.hidden = true
      // FIXME: ExcelJS leaves out rows that have no height and no cells, even hidden ones
      row.getCell(1)
    }
    for (const column of tab.hiddenColumns ?? []) worksheet.getColumn(column + 1).hidden = true
    for (const [address, cell] of Object.entries(tab.cells)) {
      if (parseAddress(address) === null) continue
      const target = worksheet.getCell(address)
      if (isFormula(cell.input)) {
        const formula = renameReferences(cell.input, renamed).slice(1)
        target.value = cell.value === undefined || cell.value === null ? { formula } : { formula, result: cell.value }
      } else {
        target.value = cell.input
      }
      const format = cell.format
      if (format !== undefined) {
        const font: Partial<ExcelJS.Font> = {}
        if (format.bold) font.bold = true
        if (format.italic) font.italic = true
        if (format.underline) font.underline = true
        if (format.strikethrough) font.strike = true
        if (format.fontSize !== undefined) font.size = format.fontSize
        const colorArgb = format.color === undefined ? undefined : argbFromHex(format.color)
        if (colorArgb !== undefined) font.color = { argb: colorArgb }
        if (Object.keys(font).length > 0) target.font = font
        const fillArgb = format.fill === undefined ? undefined : argbFromHex(format.fill)
        if (fillArgb !== undefined) {
          target.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fillArgb } }
        }
        if (format.number !== undefined) target.numFmt = format.number
        const alignment: Partial<ExcelJS.Alignment> = {}
        if (format.align !== undefined) alignment.horizontal = format.align
        if (format.wrap === "wrap") alignment.wrapText = true
        if (Object.keys(alignment).length > 0) target.alignment = alignment
        if (format.border) {
          const thin = { style: "thin" as const, color: { argb: "FFD4D4D8" } }
          target.border = { top: thin, right: thin, bottom: thin, left: thin }
        }
      }
    }
  }
  const buffer = await book.xlsx.writeBuffer()
  const view = new Uint8Array(buffer)
  const copy = new Uint8Array(new ArrayBuffer(view.byteLength))
  copy.set(view)
  return copy
}

export const workbookFromXlsx = async (bytes: Uint8Array): Promise<SheetWorkbook> => {
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(bytes as never)
  const usedIds = new Set<string>()
  const tabs: SheetTab[] = []

  for (const worksheet of book.worksheets) {
    const id = slugTabId(worksheet.name, usedIds)
    usedIds.add(id)
    const cells: Record<string, SheetCell> = {}
    worksheet.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        if (cell.isMerged && cell.master !== cell) return
        const formula = typeof cell.formula === "string" && cell.formula !== "" ? `=${cell.formula}` : null
        const computed = scalarValue(cell.value)
        const input = formula ?? computed
        if (input === null) return
        const format: { -readonly [Key in keyof SheetCellFormat]: SheetCellFormat[Key] } = {}
        if (cell.font?.bold) format.bold = true
        if (cell.font?.italic) format.italic = true
        if (cell.font?.underline) format.underline = true
        if (cell.font?.strike) format.strikethrough = true
        if (typeof cell.font?.size === "number" && cell.font.size > 0) format.fontSize = cell.font.size
        const color = hexFromArgb(cell.font?.color?.argb)
        if (color !== undefined) format.color = color
        if (cell.fill?.type === "pattern" && cell.fill.pattern === "solid") {
          const fill = hexFromArgb(cell.fill.fgColor?.argb)
          if (fill !== undefined) format.fill = fill
        }
        if (typeof cell.numFmt === "string" && cell.numFmt !== "" && cell.numFmt !== "General") {
          format.number = cell.numFmt
        }
        const align = alignFromExcel(cell.alignment?.horizontal)
        if (align !== undefined) format.align = align
        if (cell.alignment?.wrapText) format.wrap = "wrap"
        if (cell.border?.top || cell.border?.bottom || cell.border?.left || cell.border?.right) {
          format.border = true
        }
        cells[cell.address] = {
          input,
          ...(formula !== null && computed !== null ? { value: computed } : {}),
          ...(Object.keys(format).length > 0 ? { format } : {}),
        }
      })
    })
    const widths: Record<string, number> = {}
    worksheet.columns?.forEach((column, index) => {
      if (column.hidden && !column.isCustomWidth) return
      if (typeof column.width === "number" && Number.isFinite(column.width) && column.width > 0) {
        widths[String(index)] = Math.max(1, Math.round(column.width * 7))
      }
    })
    const heights: Record<string, number> = {}
    const hiddenRows: number[] = []
    worksheet.findRows(1, worksheet.rowCount)?.forEach((row) => {
      if (row.height > 0) heights[String(row.number - 1)] = Math.max(1, Math.round(row.height / POINTS_PER_PIXEL))
      if (row.hidden) hiddenRows.push(row.number - 1)
    })
    const hiddenColumns = (worksheet.columns ?? []).flatMap((column, index) => (column.hidden ? [index] : []))
    const firstView = worksheet.views?.[0]
    const frozenRows =
      firstView !== undefined && "ySplit" in firstView && typeof firstView.ySplit === "number" && firstView.ySplit > 0
        ? firstView.ySplit
        : undefined
    const frozenColumns =
      firstView !== undefined && "xSplit" in firstView && typeof firstView.xSplit === "number" && firstView.xSplit > 0
        ? firstView.xSplit
        : undefined
    const tab: SheetTab = {
      id,
      name: worksheet.name || `Sheet ${tabs.length + 1}`,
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

  if (tabs.length === 0) return EMPTY_WORKBOOK
  return { tabs, activeTab: tabs[0]!.id }
}

const parseCsvRows = (text: string): string[][] => {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let inQuotes = false
  const clean = text.startsWith("\uFEFF") ? text.slice(1) : text
  for (let index = 0; index < clean.length; index += 1) {
    const ch = clean[index]!
    if (inQuotes) {
      if (ch === '"') {
        if (clean[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === ",") {
      row.push(field)
      field = ""
    } else if (ch === "\r") {
      if (clean[index + 1] === "\n") index += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ""
    } else if (ch === "\n") {
      row.push(field)
      rows.push(row)
      row = []
      field = ""
    } else {
      field += ch
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

export const workbookFromCsv = (text: string, tabName = "Sheet 1"): SheetWorkbook => {
  const rows = parseCsvRows(text)
  const cells: Record<string, SheetCell> = {}
  rows.forEach((row, rowIndex) => {
    row.forEach((raw, columnIndex) => {
      if (raw === "") return
      const input = parseCellInput(raw)
      const isHeader = rowIndex === 0 && rows.length > 1
      cells[formatAddress(rowIndex, columnIndex)] = {
        input,
        ...(isHeader ? { format: { bold: true } } : {}),
      }
    })
  })
  const id = slugTabId(tabName, new Set())
  return {
    tabs: [{ id, name: tabName, ...(rows.length > 1 ? { frozenRows: 1 } : {}), cells }],
    activeTab: id,
  }
}

const escapeCsvField = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value)

export const workbookToCsv = (workbook: SheetWorkbook, tabId?: string): string => {
  const tab =
    workbook.tabs.find((candidate) => candidate.id === tabId || candidate.name === tabId) ??
    workbook.tabs.find((candidate) => candidate.id === workbook.activeTab) ??
    workbook.tabs[0]
  if (tab === undefined) return ""
  const { rows, columns } = tabBounds(tab)
  if (rows === 0 || columns === 0) return ""
  const lines: string[] = []
  for (let row = 0; row < rows; row += 1) {
    const values: string[] = []
    for (let column = 0; column < columns; column += 1) {
      values.push(escapeCsvField(cellDisplayText(tab.cells[formatAddress(row, column)])))
    }
    lines.push(values.join(","))
  }
  return `${lines.join("\n")}\n`
}

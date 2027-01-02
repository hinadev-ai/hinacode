import { z } from "zod"
import { type AxisShift, renameReferences, shiftReferences } from "./sheetFormula.ts"
import {
  type CellCoordinate,
  cleanFormat,
  dateText,
  EMPTY_WORKBOOK,
  formatAddress,
  isAxisIndex,
  isFormula,
  keepLayoutInRange,
  MAX_COLUMNS,
  MAX_ROWS,
  parseAddress,
  parseRange,
  type SheetCell,
  type SheetTab,
  type SheetWorkbook,
  slugTabId,
  tabBounds,
} from "./sheetModel.ts"

const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex color such as "#2563eb".')
const CellAddressSchema = z.string().regex(/^[A-Za-z]{1,3}[1-9][0-9]{0,5}$/, 'Name cells in A1 notation, such as "B4".')

export const SheetCellValueSchema = z.union([z.string(), z.number(), z.boolean()])
export const SheetAlignSchema = z.enum(["left", "center", "right"])
export const SheetWrapSchema = z.enum(["overflow", "wrap", "clip"])

export const SheetCellFormatSchema = z.object({
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  strikethrough: z.boolean().optional(),
  color: HexColorSchema.optional(),
  fill: HexColorSchema.optional(),
  align: SheetAlignSchema.optional(),
  number: z.string().optional(),
  fontSize: z.number().positive().optional(),
  wrap: SheetWrapSchema.optional(),
  border: z.boolean().optional(),
})

export const SheetCellSchema = z.object({
  input: SheetCellValueSchema,
  value: z.union([SheetCellValueSchema, z.null()]).optional(),
  format: SheetCellFormatSchema.optional(),
})

const SizeSchema = z.number().positive()
const RowKeySchema = z
  .string()
  .refine((key) => isAxisIndex(key, MAX_ROWS), `Name rows by 0-based index, from "0" to "${MAX_ROWS - 1}".`)
const ColumnKeySchema = z
  .string()
  .refine((key) => isAxisIndex(key, MAX_COLUMNS), `Name columns by 0-based index, from "0" to "${MAX_COLUMNS - 1}".`)

export const SheetTabSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  frozenRows: z.number().int().nonnegative().optional(),
  frozenColumns: z.number().int().nonnegative().optional(),
  widths: z.record(ColumnKeySchema, SizeSchema).optional(),
  heights: z.record(RowKeySchema, SizeSchema).optional(),
  hiddenRows: z.array(z.number().int().nonnegative().lt(MAX_ROWS)).optional(),
  hiddenColumns: z.array(z.number().int().nonnegative().lt(MAX_COLUMNS)).optional(),
  cells: z.record(z.string(), SheetCellSchema),
})

export const SheetWorkbookSchema = z.object({
  tabs: z.array(SheetTabSchema).min(1),
  activeTab: z.string().optional(),
})

const StoredWorkbookSchema = SheetWorkbookSchema.extend({
  tabs: z
    .array(
      SheetTabSchema.extend({
        widths: z.record(z.string(), SizeSchema).optional(),
        heights: z.record(z.string(), SizeSchema).optional(),
        hiddenRows: z.array(z.number()).optional(),
        hiddenColumns: z.array(z.number()).optional(),
      }).transform(keepLayoutInRange),
    )
    .min(1),
})

export const SheetAxisOpSchema = z.object({
  kind: z.enum(["insert", "delete"]),
  at: z.number().int().positive(),
  count: z.number().int().positive().optional(),
})

export const SheetTabPatchSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  frozenRows: z.number().int().nonnegative().optional(),
  frozenColumns: z.number().int().nonnegative().optional(),
  widths: z.record(ColumnKeySchema, SizeSchema).optional(),
  cells: z.record(CellAddressSchema, z.union([SheetCellSchema, z.null()])).optional(),
  rows: z.array(SheetAxisOpSchema).optional(),
  columns: z.array(SheetAxisOpSchema).optional(),
})

export const SheetPatchSchema = z.object({
  tabs: z.array(SheetTabPatchSchema).optional(),
  removeTabs: z.array(z.string().min(1)).optional(),
  tabOrder: z.array(z.string().min(1)).optional(),
  activeTab: z.string().min(1).optional(),
  replace: z.boolean().optional(),
})

type SheetAxisOp = z.infer<typeof SheetAxisOpSchema>
type SheetTabPatch = z.infer<typeof SheetTabPatchSchema>
export type SheetPatch = z.infer<typeof SheetPatchSchema>

export const workbookFile = (workbook: SheetWorkbook) => `${JSON.stringify(workbook, null, 2)}\n`

export const parseWorkbook = (text: string): SheetWorkbook | null => {
  try {
    const parsed = StoredWorkbookSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

const mapFormulas = (tab: SheetTab, rewrite: (formula: string) => string): SheetTab => ({
  ...tab,
  cells: Object.fromEntries(
    Object.entries(tab.cells).map(([key, cell]) => {
      if (!isFormula(cell.input)) return [key, cell]
      const { value: _stale, ...rest } = cell
      return [key, { ...rest, input: rewrite(cell.input) }]
    }),
  ),
})

const moveCells = (tab: SheetTab, shift: AxisShift): SheetTab => {
  const moved = (index: number) => {
    if (index < shift.at) return index
    if (shift.kind === "insert") return index + shift.count
    return index < shift.at + shift.count ? null : index - shift.count
  }
  const cells: Record<string, SheetCell> = {}
  for (const [key, cell] of Object.entries(tab.cells)) {
    const coordinate = parseAddress(key)
    const index = coordinate === null ? null : moved(coordinate[shift.axis])
    if (coordinate === null || index === null) continue
    const next = { ...coordinate, [shift.axis]: index }
    cells[formatAddress(next.row, next.column)] = cell
  }
  const [sizes, hidden] =
    shift.axis === "row" ? (["heights", "hiddenRows"] as const) : (["widths", "hiddenColumns"] as const)
  const movedSizes = Object.entries(tab[sizes] ?? {}).flatMap(([key, size]) => {
    const index = moved(Number(key))
    return index === null ? [] : [[String(index), size] as const]
  })
  return keepLayoutInRange({
    ...tab,
    cells,
    ...(tab[sizes] === undefined ? {} : { [sizes]: Object.fromEntries(movedSizes) }),
    ...(tab[hidden] === undefined ? {} : { [hidden]: tab[hidden].flatMap((index) => moved(index) ?? []) }),
  })
}

const applyAxisOp = (tabs: ReadonlyArray<SheetTab>, tabId: string, axis: AxisShift["axis"], op: SheetAxisOp) => {
  const target = tabs.find((tab) => tab.id === tabId)
  if (target === undefined) return tabs
  const shift: AxisShift = { axis, kind: op.kind, at: op.at - 1, count: op.count ?? 1 }
  return tabs.map((tab) =>
    mapFormulas(tab.id === tabId ? moveCells(tab, shift) : tab, (formula) =>
      shiftReferences(formula, target.name, tab.name, shift),
    ),
  )
}

const renameTab = (tabs: ReadonlyArray<SheetTab>, tabId: string, name: string) => {
  const target = tabs.find((tab) => tab.id === tabId)
  if (target === undefined || target.name === name) return tabs
  const names = new Map([[target.name.toLowerCase(), name]])
  return tabs.map((tab) => ({
    ...mapFormulas(tab, (formula) => renameReferences(formula, names)),
    name: tab.id === tabId ? name : tab.name,
  }))
}

const cleanCell = (cell: SheetCell): SheetCell => {
  const format = cleanFormat(cell.format)
  return {
    input: cell.input,
    ...(cell.value === undefined ? {} : { value: cell.value }),
    ...(format === undefined ? {} : { format }),
  }
}

const patchCells = (tab: SheetTab, patch: SheetTabPatch): SheetTab => {
  const cells: Record<string, SheetCell> = { ...tab.cells }
  for (const [key, cell] of Object.entries(patch.cells ?? {})) {
    const address = key.toUpperCase()
    if (cell === null) delete cells[address]
    else cells[address] = cleanCell(cell)
  }
  return {
    ...tab,
    ...(patch.frozenRows === undefined ? {} : { frozenRows: patch.frozenRows }),
    ...(patch.frozenColumns === undefined ? {} : { frozenColumns: patch.frozenColumns }),
    ...(patch.widths === undefined ? {} : { widths: { ...tab.widths, ...patch.widths } }),
    cells,
  }
}

const patchTab = (tabs: ReadonlyArray<SheetTab>, patch: SheetTabPatch): ReadonlyArray<SheetTab> => {
  const existing = tabs.find((tab) => (patch.id === undefined ? tab.name === patch.name : tab.id === patch.id))
  const name = patch.name ?? existing?.name ?? patch.id ?? `Sheet ${tabs.length + 1}`
  const id = existing?.id ?? patch.id ?? slugTabId(name, new Set(tabs.map((tab) => tab.id)))
  let next = existing === undefined ? [...tabs, { id, name, cells: {} }] : renameTab(tabs, id, name)
  for (const op of patch.rows ?? []) next = applyAxisOp(next, id, "row", op)
  for (const op of patch.columns ?? []) next = applyAxisOp(next, id, "column", op)
  return next.map((tab) => (tab.id === id ? patchCells(tab, patch) : tab))
}

export const mergeWorkbook = (current: SheetWorkbook | null, patch: SheetPatch): SheetWorkbook => {
  const kept = patch.replace === true || current === null ? [] : current.tabs
  const recalculates = patch.tabs !== undefined || patch.removeTabs !== undefined
  let tabs = recalculates ? kept.map((tab) => mapFormulas(tab, (formula) => formula)) : kept
  for (const tabPatch of patch.tabs ?? []) tabs = patchTab(tabs, tabPatch)

  const named = (key: string) => tabs.find((tab) => tab.id === key) ?? tabs.find((tab) => tab.name === key)
  const removed = new Set((patch.removeTabs ?? []).map(named))
  const ordered = new Set((patch.tabOrder ?? []).flatMap((key) => named(key) ?? []))
  const remaining = [...ordered, ...tabs.filter((tab) => !ordered.has(tab))].filter((tab) => !removed.has(tab))
  if (remaining.length === 0) return EMPTY_WORKBOOK
  const active = [patch.activeTab, current?.activeTab]
    .flatMap((key) => (key === undefined ? [] : (named(key) ?? [])))
    .find((tab) => remaining.includes(tab))
  return { tabs: remaining, activeTab: (active ?? remaining[0])?.id }
}

const describeCell = (address: string, cell: SheetCell) => {
  const result = isFormula(cell.input) && cell.value !== undefined && cell.value !== null ? ` => ${cell.value}` : ""
  const date = dateText(isFormula(cell.input) ? cell.value : cell.input, cell.format?.number)
  return `  ${address}: ${cell.input}${result}${date === null ? "" : ` (${date})`}`
}

const MAX_DESCRIBED_CELLS = 120

const describeCells = (tab: SheetTab, included: (coordinate: CellCoordinate) => boolean) => {
  const entries = Object.entries(tab.cells)
    .flatMap(([address, cell]) => {
      const coordinate = parseAddress(address)
      return coordinate !== null && included(coordinate) ? [{ address, cell, coordinate }] : []
    })
    .toSorted((a, b) => a.coordinate.row - b.coordinate.row || a.coordinate.column - b.coordinate.column)
  if (entries.length === 0) return "  (empty)"
  const hidden = entries.length - MAX_DESCRIBED_CELLS
  return [
    ...entries.slice(0, MAX_DESCRIBED_CELLS).map(({ address, cell }) => describeCell(address, cell)),
    ...(hidden > 0 ? [`  ... (${hidden} more cells; read workbook.sheet.json for all of them)`] : []),
  ].join("\n")
}

export const describeWorkbook = (workbook: SheetWorkbook) =>
  workbook.tabs
    .map((tab) => {
      const { rows, columns } = tabBounds(tab)
      const frozen = tab.frozenRows ? `, frozenRows: ${tab.frozenRows}` : ""
      const header = `Tab "${tab.name}" (id: ${tab.id}, ${rows}x${columns}, ${Object.keys(tab.cells).length} cells${frozen})`
      return `${header}\n${describeCells(tab, () => true)}`
    })
    .join("\n\n")

export const describeCellRange = (
  workbook: SheetWorkbook,
  anchor: { readonly tab: string; readonly range: string },
): string | undefined => {
  const tab =
    workbook.tabs.find((candidate) => candidate.id === anchor.tab) ??
    workbook.tabs.find((candidate) => candidate.name === anchor.tab)
  const range = parseRange(anchor.range)
  if (tab === undefined || range === null) return undefined
  return describeCells(
    tab,
    ({ row, column }) =>
      row >= range.start.row && row <= range.end.row && column >= range.start.column && column <= range.end.column,
  )
}

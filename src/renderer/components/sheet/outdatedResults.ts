import { type CellCoordinate, isFormula, parseAddress } from "@hinacode/artifacts/sheet-model"
import { deserializeRangeWithSheetWithCache, LexerTreeBuilder, sequenceNodeType } from "@univerjs/preset-sheets-core"
import type { IUnitRangeName } from "@univerjs/presets"
import type { SheetCell, SheetTab, SheetWorkbook } from "../../../shared/artifact.ts"

const LARGE_RANGE = 100

type ParsedFormula = { readonly calculable: boolean; readonly references: ReadonlyArray<IUnitRangeName> }
type Formula = ParsedFormula & { readonly tab: SheetTab; readonly cell: SheetCell; readonly at: CellCoordinate }

const parseFormula = (lexer: LexerTreeBuilder, functions: ReadonlySet<string>, formula: string): ParsedFormula => {
  const nodes = lexer.sequenceNodesBuilder(formula)?.filter((node) => typeof node !== "string")
  if (nodes === undefined) return { calculable: false, references: [] }
  const names = nodes.filter(({ nodeType }) => nodeType === sequenceNodeType.FUNCTION).map(({ token }) => token)
  const references = nodes.filter(({ nodeType }) => nodeType === sequenceNodeType.REFERENCE).map(({ token }) => token)
  const declares = names.some((name) => /^(LET|LAMBDA)$/i.test(name))
  const known = (name: string) =>
    functions.has(name.toUpperCase()) ||
    name.startsWith("#") ||
    (declares && new RegExp(`[(,]\\s*${name.replaceAll(".", "\\.")}\\s*,`).test(formula))
  return {
    calculable: names.every(known) && !references.some((reference) => reference.includes("[")),
    references: references.map((reference) => deserializeRangeWithSheetWithCache(reference)),
  }
}

const DYNAMIC_REFERENCE = /\b(?:INDIRECT|OFFSET)\(/i

const hasResult = ({ value }: SheetCell) =>
  value !== undefined && value !== null && value !== "#NAME?" && value !== "#REF!"

const sheetOf = ({ sheetName }: IUnitRangeName, { tab }: Formula) => (sheetName || tab.name).toLowerCase()
const keyOf = (sheet: string, row: number, column: number) => `${sheet}!${row},${column}`

const indexUsers = (formulas: ReadonlyArray<Formula>) => {
  const byCell = new Map<string, Array<Formula>>()
  let large: Array<{ readonly formula: Formula; readonly sheet: string; readonly range: IUnitRangeName["range"] }> = []
  for (const formula of formulas) {
    for (const reference of formula.references) {
      const { range } = reference
      const sheet = sheetOf(reference, formula)
      if (!((range.endRow - range.startRow + 1) * (range.endColumn - range.startColumn + 1) <= LARGE_RANGE)) {
        large.push({ formula, sheet, range })
        continue
      }
      for (let row = range.startRow; row <= range.endRow; row += 1) {
        for (let column = range.startColumn; column <= range.endColumn; column += 1) {
          const key = keyOf(sheet, row, column)
          const users = byCell.get(key)
          if (users === undefined) byCell.set(key, [formula])
          else users.push(formula)
        }
      }
    }
  }
  return ({ tab, at: { row, column } }: Formula): ReadonlyArray<Formula> => {
    const source = tab.name.toLowerCase()
    const users = [...(byCell.get(keyOf(source, row, column)) ?? [])]
    large = large.filter(({ formula, sheet, range }) => {
      const outside =
        row < range.startRow || row > range.endRow || column < range.startColumn || column > range.endColumn
      if (outside || sheet !== source) return true
      users.push(formula)
      return false
    })
    return users
  }
}

export const createResultLabels = (functions: ReadonlySet<string>) => {
  const lexer = new LexerTreeBuilder()
  const parsed = new Map<string, ParsedFormula>()
  const parse = (formula: string) => {
    const found = parsed.get(formula) ?? parseFormula(lexer, functions, formula)
    parsed.set(formula, found)
    return found
  }

  const uncertainCells = (workbook: SheetWorkbook, calculating: boolean): ReadonlySet<SheetCell> => {
    const formulas = workbook.tabs.flatMap((tab) =>
      Object.entries(tab.cells).flatMap(([address, cell]): ReadonlyArray<Formula> => {
        const at = isFormula(cell.input) ? parseAddress(address) : null
        return at === null ? [] : [{ tab, cell, at, ...parse(String(cell.input)) }]
      }),
    )
    const uncertain = new Set(
      formulas.filter(({ calculable, cell }) => (!calculable || (cell.stale && !calculating)) && hasResult(cell)),
    )
    if (uncertain.size === 0) return new Set()
    for (const formula of formulas) if (DYNAMIC_REFERENCE.test(String(formula.cell.input))) uncertain.add(formula)
    const usersOf = indexUsers(formulas)
    for (const source of uncertain) for (const user of usersOf(source)) uncertain.add(user)
    return new Set([...uncertain].map(({ cell }) => cell))
  }

  return (workbook: SheetWorkbook, calculating: boolean): SheetWorkbook => {
    const uncertain = uncertainCells(workbook, calculating)
    const label = (cell: SheetCell): SheetCell => {
      if (!isFormula(cell.input)) return cell
      const { value, stale: _stale, ...rest } = cell
      if (uncertain.has(cell) && hasResult(cell)) return { ...rest, value, stale: true }
      return calculating || value === undefined ? rest : { ...rest, value }
    }
    return {
      ...workbook,
      tabs: workbook.tabs.map((tab) => ({
        ...tab,
        cells: Object.fromEntries(Object.entries(tab.cells).map(([address, cell]) => [address, label(cell)])),
      })),
    }
  }
}

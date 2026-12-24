import { columnIndexFromLetters, columnLettersFromIndex } from "./sheetModel.ts"

const CELL = String.raw`\$?[A-Z]{1,3}\$?[1-9]\d{0,6}`
const COLUMNS = String.raw`\$?[A-Z]{1,3}:\$?[A-Z]{1,3}`
const ROWS = String.raw`\$?[1-9]\d{0,6}:\$?[1-9]\d{0,6}`
const NAME = String.raw`[\p{L}_][\p{L}\p{N}_.]*`

const REFERENCE = new RegExp(
  String.raw`"(?:[^"]|"")*"|(?<![\p{L}\p{N}_.$!'\]])(?:(?<sheet>'(?:[^']|'')+'|${NAME})!)?(?<span>${CELL}(?::${CELL})?|${COLUMNS}|${ROWS})(?![\p{L}\p{N}_.!]|\s*\(|:[\p{L}\p{N}_.]+!)`,
  "giu",
)

const PLAIN_NAME = new RegExp(`^${NAME}$`, "u")
const LOOKS_LIKE_CELL = /^(?:[A-Z]{1,3}\d+|R\d*C\d*|R|C|TRUE|FALSE)$/i

const unquote = (sheet: string) => (sheet.startsWith("'") ? sheet.slice(1, -1).replaceAll("''", "'") : sheet)

const quote = (name: string) =>
  PLAIN_NAME.test(name) && !LOOKS_LIKE_CELL.test(name) ? name : `'${name.replaceAll("'", "''")}'`

const sameName = (left: string, right: string) => left.toLowerCase() === right.toLowerCase()

const rewriteReferences = (formula: string, rewrite: (sheet: string | undefined, span: string) => string | null) =>
  formula.replace(REFERENCE, (token: string, ...rest: ReadonlyArray<unknown>) => {
    const { sheet, span } = rest.at(-1) as { sheet?: string; span?: string }
    if (span === undefined) return token
    return rewrite(sheet === undefined ? undefined : unquote(sheet), span) ?? token
  })

export type AxisShift = {
  readonly axis: "row" | "column"
  readonly kind: "insert" | "delete"
  readonly at: number
  readonly count: number
}

const movedSpan = (low: number, high: number, { kind, at, count }: AxisShift): readonly [number, number] | null => {
  if (kind === "insert") return [low >= at ? low + count : low, high >= at ? high + count : high]
  const end = at + count
  const from = low < at ? low : low < end ? at : low - count
  const to = high < at ? high : high < end ? at - 1 : high - count
  return from > to ? null : [from, to]
}

const PART = /^(\$?)([A-Z]*)(\$?)(\d*)$/i

const shiftSpan = (span: string, shift: AxisShift): string => {
  const parts = span.split(":").map((part) => {
    const [, first = "", letters = "", second = "", digits = ""] = PART.exec(part) ?? []
    return letters === ""
      ? { columnPin: "", letters, rowPin: first, digits }
      : { columnPin: first, letters, rowPin: second, digits }
  })
  const indexes = parts.map(({ letters, digits }) =>
    shift.axis === "row"
      ? digits === ""
        ? null
        : Number(digits) - 1
      : letters === ""
        ? null
        : columnIndexFromLetters(letters.toUpperCase()),
  )
  const known = indexes.filter((index) => index !== null)
  if (known.length === 0) return span
  const low = Math.min(...known)
  const moved = movedSpan(low, Math.max(...known), shift)
  if (moved === null) return "#REF!"
  if (moved[0] === low && moved[1] === Math.max(...known)) return span
  return parts
    .map(({ columnPin, letters, rowPin, digits }, position) => {
      const index = indexes[position] === low ? moved[0] : moved[1]
      return shift.axis === "row"
        ? `${columnPin}${letters}${rowPin}${index + 1}`
        : `${columnPin}${columnLettersFromIndex(index)}${rowPin}${digits}`
    })
    .join(":")
}

export const shiftReferences = (formula: string, shiftedTab: string, formulaTab: string, shift: AxisShift) =>
  rewriteReferences(formula, (sheet, span) => {
    if (!sameName(sheet ?? formulaTab, shiftedTab)) return null
    const next = shiftSpan(span, shift)
    return sheet === undefined || next === "#REF!" ? next : `${quote(sheet)}!${next}`
  })

export const renameReferences = (formula: string, names: ReadonlyMap<string, string>) =>
  rewriteReferences(formula, (sheet, span) => {
    const next = sheet === undefined ? undefined : names.get(sheet.toLowerCase())
    return next === undefined ? null : `${quote(next)}!${span}`
  })

import type { GhosttyCore } from "@wterm/ghostty"
import { readableColor } from "./readableColor.ts"
import type { TerminalColors } from "./terminalColors.ts"

type Cell = ReturnType<GhosttyCore["getCell"]>

const MINIMUM_CONTRAST = 4.5
const FLAG_DIM = 0x02
const FLAG_REVERSE = 0x20

const toHex = (color: number) => `#${color.toString(16).padStart(6, "0")}`

const readablePairs = new Map<string, number>()

const readableOn = (ground: number, text: number): number => {
  const key = `${text}/${ground}`
  const known = readablePairs.get(key)
  if (known !== undefined) return known
  const color = Number.parseInt(readableColor(toHex(text), toHex(ground), MINIMUM_CONTRAST).slice(1), 16)
  readablePairs.set(key, color)
  return color
}

const isBlockOrPowerline = (char: number) => (char >= 0x2580 && char <= 0x259f) || (char >= 0xe0b0 && char <= 0xe0d4)

export const readableCell = (cell: Cell, { foreground, background, muted, palette }: TerminalColors): Cell => {
  if (isBlockOrPowerline(cell.char)) return cell
  const reversed = (cell.flags & FLAG_REVERSE) !== 0
  const dim = (cell.flags & FLAG_DIM) !== 0
  const fg = cell.fgRgb ?? foreground
  const bg = cell.bgRgb ?? background
  const [text, ground] = reversed ? [bg, fg] : [fg, bg]
  const onPage = !reversed && cell.bgRgb === undefined
  const isLabel = !onPage && (ground === foreground || palette.includes(ground))
  if (!onPage && !isLabel) return cell
  const isThemeText = text === foreground || text === background || palette.includes(text)
  if (!dim && !isThemeText) return cell
  const ink = dim ? muted : onPage && text === palette[0] ? foreground : text
  const color = isLabel ? readableOn(ground, ink) : ink
  if (!dim && color === text) return cell
  return { ...cell, flags: cell.flags & ~FLAG_DIM, ...(reversed ? { bgRgb: color } : { fgRgb: color }) }
}

export const withReadableCells = (core: GhosttyCore, colors: () => TerminalColors): GhosttyCore => {
  const getCell = core.getCell.bind(core)
  const getScrollbackCell = core.getScrollbackCell.bind(core)
  core.getCell = (row, col) => readableCell(getCell(row, col), colors())
  core.getScrollbackCell = (offset, col) => readableCell(getScrollbackCell(offset, col), colors())
  return core
}

import type { GhosttyCore } from "@wterm/ghostty"
import { isDecorativeGlyph } from "./ansi.ts"
import { readableColor } from "./readableColor.ts"
import type { TerminalColors } from "./terminalColors.ts"

type Cell = ReturnType<GhosttyCore["getCell"]>
type TerminalColorOverrides = ReturnType<GhosttyCore["getColorOverrides"]>

const LABEL_CONTRAST = 7
const FLAG_DIM = 0x02
const FLAG_REVERSE = 0x20

const REPAINT_KEYS = ["foreground", "background", "muted", "plainBlack"] as const

const toHex = (color: number) => `#${color.toString(16).padStart(6, "0")}`

const readablePairs = new Map<string, number>()

const readableOn = (ground: number, text: number): number => {
  const key = `${text}/${ground}`
  const known = readablePairs.get(key)
  if (known !== undefined) return known
  const color = Number.parseInt(readableColor(toHex(text), toHex(ground), LABEL_CONTRAST).slice(1), 16)
  readablePairs.set(key, color)
  return color
}

const effectiveColors = (theme: TerminalColors, { foreground, background }: TerminalColorOverrides) =>
  foreground === undefined && background === undefined
    ? { ...theme, plainBlack: theme.foreground }
    : {
        ...theme,
        foreground: foreground ?? theme.foreground,
        background: background ?? theme.background,
        muted: foreground ?? theme.foreground,
        plainBlack: theme.palette[0]!,
      }

export const readableCell = (source: Cell, theme: TerminalColors, overrides: TerminalColorOverrides = {}): Cell =>
  correctCell(source, effectiveColors(theme, overrides))

const correctCell = (
  source: Cell,
  { foreground, background, muted, plainBlack, palette }: ReturnType<typeof effectiveColors>,
): Cell => {
  const dim = (source.flags & FLAG_DIM) !== 0
  const cell = dim ? { ...source, flags: source.flags & ~FLAG_DIM } : source
  if (isDecorativeGlyph(cell.char)) return cell
  const reversed = (cell.flags & FLAG_REVERSE) !== 0
  const fg = cell.fgRgb ?? foreground
  const bg = cell.bgRgb ?? background
  const [text, ground] = reversed ? [bg, fg] : [fg, bg]
  const onPage = !reversed && cell.bgRgb === undefined
  const isLabel = !onPage && (ground === foreground || palette.includes(ground))
  const isThemeText = text === foreground || text === background || palette.includes(text)
  if (!isThemeText || (!onPage && !isLabel)) return cell
  const isPlainBlack = onPage && cell.fgRgb === palette[0]
  const isFaint = dim && !reversed && cell.fgRgb === undefined
  const ink = isPlainBlack ? plainBlack : isFaint ? muted : text
  const color = isLabel ? readableOn(ground, ink) : ink
  if (color === text) return cell
  return { ...cell, ...(reversed ? { bgRgb: color } : { fgRgb: color }) }
}

export const withReadableCells = (core: GhosttyCore, theme: () => TerminalColors): GhosttyCore => {
  const getColorOverrides = core.getColorOverrides.bind(core)
  const isDirtyRow = core.isDirtyRow.bind(core)
  const clearDirty = core.clearDirty.bind(core)
  const getCell = core.getCell.bind(core)
  const getScrollbackCell = core.getScrollbackCell.bind(core)
  let colors = effectiveColors(theme(), {})
  let repaint = false
  core.getColorOverrides = () => {
    const overrides = getColorOverrides()
    const next = effectiveColors(theme(), overrides)
    repaint ||= REPAINT_KEYS.some((key) => next[key] !== colors[key])
    colors = next
    return overrides
  }
  core.isDirtyRow = (row) => repaint || isDirtyRow(row)
  core.clearDirty = () => {
    repaint = false
    clearDirty()
  }
  core.getCell = (row, col) => correctCell(getCell(row, col), colors)
  core.getScrollbackCell = (offset, col) => correctCell(getScrollbackCell(offset, col), colors)
  return core
}

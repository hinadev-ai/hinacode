import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export interface WindowBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly maximized: boolean
}

export interface DisplayRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface BoundsConstraints {
  readonly minWidth: number
  readonly minHeight: number
}

export const WINDOW_BOUNDS_FILE = "window-bounds.json"
const DEFAULT_CONSTRAINTS: BoundsConstraints = { minWidth: 720, minHeight: 480 }
const MIN_VISIBLE_MARGIN = 80
const DEFAULT_SAVE_DEBOUNCE_MS = 250

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)

export const parseWindowBounds = (raw: unknown): WindowBounds | null => {
  if (typeof raw !== "object" || raw === null) return null
  const record = raw as Record<string, unknown>
  if (
    !isFiniteNumber(record["x"]) ||
    !isFiniteNumber(record["y"]) ||
    !isFiniteNumber(record["width"]) ||
    !isFiniteNumber(record["height"]) ||
    record["width"] <= 0 ||
    record["height"] <= 0
  ) {
    return null
  }
  const maximized = typeof record["maximized"] === "boolean" ? record["maximized"] : false
  return {
    x: Math.round(record["x"]),
    y: Math.round(record["y"]),
    width: Math.round(record["width"]),
    height: Math.round(record["height"]),
    maximized,
  }
}

const intersectionArea = (
  x: number,
  y: number,
  width: number,
  height: number,
  display: DisplayRect,
): { readonly width: number; readonly height: number; readonly area: number } => {
  const overlapWidth = Math.max(0, Math.min(x + width, display.x + display.width) - Math.max(x, display.x))
  const overlapHeight = Math.max(0, Math.min(y + height, display.y + display.height) - Math.max(y, display.y))
  return { width: overlapWidth, height: overlapHeight, area: overlapWidth * overlapHeight }
}

const clampDimension = (value: number, min: number, available: number) =>
  Math.max(Math.min(min, available), Math.min(Math.round(value), available))

export const clampWindowBounds = (
  bounds: WindowBounds,
  displays: ReadonlyArray<DisplayRect>,
  constraints: BoundsConstraints = DEFAULT_CONSTRAINTS,
): WindowBounds => {
  const baseWidth = Math.max(constraints.minWidth, Math.round(bounds.width))
  const baseHeight = Math.max(constraints.minHeight, Math.round(bounds.height))
  if (displays.length === 0) {
    return {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: baseWidth,
      height: baseHeight,
      maximized: bounds.maximized,
    }
  }

  let bestDisplay: DisplayRect | null = null
  let bestArea = 0
  for (const display of displays) {
    const overlap = intersectionArea(bounds.x, bounds.y, baseWidth, baseHeight, display)
    const minVisibleWidth = Math.min(MIN_VISIBLE_MARGIN, baseWidth, display.width)
    const minVisibleHeight = Math.min(MIN_VISIBLE_MARGIN, baseHeight, display.height)
    if (overlap.width >= minVisibleWidth && overlap.height >= minVisibleHeight && overlap.area > bestArea) {
      bestDisplay = display
      bestArea = overlap.area
    }
  }

  if (bestDisplay !== null) {
    const width = clampDimension(baseWidth, constraints.minWidth, bestDisplay.width)
    const height = clampDimension(baseHeight, constraints.minHeight, bestDisplay.height)
    const maxX = Math.max(bestDisplay.x, bestDisplay.x + bestDisplay.width - width)
    const maxY = Math.max(bestDisplay.y, bestDisplay.y + bestDisplay.height - height)
    return {
      x: Math.min(Math.max(Math.round(bounds.x), bestDisplay.x), maxX),
      y: Math.min(Math.max(Math.round(bounds.y), bestDisplay.y), maxY),
      width,
      height,
      maximized: bounds.maximized,
    }
  }

  const primary = displays[0]!
  const width = clampDimension(baseWidth, constraints.minWidth, primary.width)
  const height = clampDimension(baseHeight, constraints.minHeight, primary.height)
  return {
    x: primary.x + Math.floor((primary.width - width) / 2),
    y: primary.y + Math.floor((primary.height - height) / 2),
    width,
    height,
    maximized: bounds.maximized,
  }
}

export const loadWindowBounds = (
  dataDir: string,
  displays: ReadonlyArray<DisplayRect>,
  constraints: BoundsConstraints = DEFAULT_CONSTRAINTS,
): WindowBounds | null => {
  try {
    const raw = readFileSync(join(dataDir, WINDOW_BOUNDS_FILE), "utf8")
    const parsed = parseWindowBounds(JSON.parse(raw))
    return parsed === null ? null : clampWindowBounds(parsed, displays, constraints)
  } catch {
    return null
  }
}

export const saveWindowBounds = (dataDir: string, bounds: WindowBounds): void => {
  const target = join(dataDir, WINDOW_BOUNDS_FILE)
  const temp = `${target}.tmp`
  try {
    writeFileSync(temp, `${JSON.stringify(bounds, null, 2)}\n`, "utf8")
    renameSync(temp, target)
  } catch {
    return
  }
}

export interface TrackableWindow {
  isDestroyed(): boolean
  isMaximized(): boolean
  getNormalBounds(): { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  on(event: "resize", listener: () => void): unknown
  on(event: "move", listener: () => void): unknown
  on(event: "maximize", listener: () => void): unknown
  on(event: "unmaximize", listener: () => void): unknown
  on(event: "close", listener: () => void): unknown
}

export const trackWindowBounds = (
  window: TrackableWindow,
  dataDir: string,
  debounceMs = DEFAULT_SAVE_DEBOUNCE_MS,
): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearPending = () => {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
  }

  const snapshot = (): WindowBounds | null => {
    if (window.isDestroyed()) return null
    const normal = window.getNormalBounds()
    return {
      x: Math.round(normal.x),
      y: Math.round(normal.y),
      width: Math.round(normal.width),
      height: Math.round(normal.height),
      maximized: window.isMaximized(),
    }
  }

  const flush = () => {
    clearPending()
    const current = snapshot()
    if (current !== null) saveWindowBounds(dataDir, current)
  }

  const schedule = () => {
    clearPending()
    timer = setTimeout(flush, debounceMs)
  }

  window.on("resize", schedule)
  window.on("move", schedule)
  window.on("maximize", schedule)
  window.on("unmaximize", schedule)
  window.on("close", flush)

  return clearPending
}

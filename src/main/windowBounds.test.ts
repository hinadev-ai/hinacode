import { EventEmitter } from "node:events"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  clampWindowBounds,
  type DisplayRect,
  loadWindowBounds,
  parseWindowBounds,
  saveWindowBounds,
  type TrackableWindow,
  trackWindowBounds,
  WINDOW_BOUNDS_FILE,
  type WindowBounds,
} from "./windowBounds.ts"

const primaryDisplay: DisplayRect = { x: 0, y: 0, width: 1920, height: 1080 }
const secondaryDisplay: DisplayRect = { x: -1440, y: 0, width: 1440, height: 900 }

const tempDirs: Array<string> = []

const makeTempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "hinacode-bounds-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("parseWindowBounds", () => {
  test("parses valid bounds and rejects invalid shapes", () => {
    expect(parseWindowBounds({ x: 10.4, y: 20.6, width: 1200, height: 800, maximized: true })).toStrictEqual({
      x: 10,
      y: 21,
      width: 1200,
      height: 800,
      maximized: true,
    })
    expect(parseWindowBounds({ x: 0, y: 0, width: 1000, height: 700 })).toStrictEqual({
      x: 0,
      y: 0,
      width: 1000,
      height: 700,
      maximized: false,
    })
    expect(parseWindowBounds(null)).toBeNull()
    expect(parseWindowBounds({ x: 0, y: 0, width: -10, height: 700 })).toBeNull()
    expect(parseWindowBounds({ x: Number.NaN, y: 0, width: 1000, height: 700 })).toBeNull()
  })
})

describe("clampWindowBounds", () => {
  test("keeps bounds that are already on a display including negative secondary monitor coordinates", () => {
    const onSecondary: WindowBounds = { x: -1200, y: 50, width: 1100, height: 760, maximized: false }
    expect(clampWindowBounds(onSecondary, [primaryDisplay, secondaryDisplay])).toStrictEqual(onSecondary)
  })

  test("centers bounds on the primary display when the saved monitor was disconnected", () => {
    const offscreen: WindowBounds = { x: 3500, y: 200, width: 1280, height: 820, maximized: false }
    expect(clampWindowBounds(offscreen, [primaryDisplay])).toStrictEqual({
      x: 320,
      y: 130,
      width: 1280,
      height: 820,
      maximized: false,
    })
  })

  test("clamps oversized dimensions and enforces minimum dimensions", () => {
    const huge: WindowBounds = { x: 100, y: 100, width: 3000, height: 2000, maximized: true }
    expect(clampWindowBounds(huge, [primaryDisplay])).toStrictEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      maximized: true,
    })

    const tiny: WindowBounds = { x: 100, y: 100, width: 200, height: 150, maximized: false }
    expect(clampWindowBounds(tiny, [primaryDisplay])).toStrictEqual({
      x: 100,
      y: 100,
      width: 720,
      height: 480,
      maximized: false,
    })
  })
})

describe("loadWindowBounds, saveWindowBounds, and trackWindowBounds", () => {
  test("persists and loads bounds from dataDir and returns null for missing or corrupt files", () => {
    const dir = makeTempDir()
    expect(loadWindowBounds(dir, [primaryDisplay])).toBeNull()

    writeFileSync(join(dir, WINDOW_BOUNDS_FILE), "{invalid json", "utf8")
    expect(loadWindowBounds(dir, [primaryDisplay])).toBeNull()

    const bounds: WindowBounds = { x: 120, y: 80, width: 1400, height: 900, maximized: false }
    saveWindowBounds(dir, bounds)
    expect(loadWindowBounds(dir, [primaryDisplay])).toStrictEqual(bounds)
  })

  test("debounces resize/move writes and flushes immediately on close", () => {
    vi.useFakeTimers()
    const dir = makeTempDir()
    const emitter = new EventEmitter()
    let current = { x: 40, y: 60, width: 1280, height: 820 }
    let maximized = false

    const fakeWindow: TrackableWindow = {
      isDestroyed: () => false,
      isMaximized: () => maximized,
      getNormalBounds: () => current,
      on: (event, listener) => emitter.on(event, listener),
    }

    const stop = trackWindowBounds(fakeWindow, dir, 200)

    current = { x: 80, y: 90, width: 1300, height: 840 }
    emitter.emit("move")
    vi.advanceTimersByTime(100)
    expect(loadWindowBounds(dir, [primaryDisplay])).toBeNull()

    current = { x: 150, y: 110, width: 1440, height: 900 }
    emitter.emit("resize")
    vi.advanceTimersByTime(200)
    expect(loadWindowBounds(dir, [primaryDisplay])).toStrictEqual({
      x: 150,
      y: 110,
      width: 1440,
      height: 900,
      maximized: false,
    })

    maximized = true
    emitter.emit("maximize")
    emitter.emit("close")
    expect(loadWindowBounds(dir, [primaryDisplay])).toStrictEqual({
      x: 150,
      y: 110,
      width: 1440,
      height: 900,
      maximized: true,
    })

    stop()
  })
})

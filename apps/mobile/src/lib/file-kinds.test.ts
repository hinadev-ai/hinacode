import { describe, expect, it } from "vitest"
import { extension, svgAspectRatio } from "./file-kinds"

describe("extension", () => {
  it("lowercases the last extension and ignores dots in folders", () => {
    expect(extension("src/app.v2/Logo.PNG")).toBe("png")
    expect(extension("archive.tar.gz")).toBe("gz")
    expect(extension("src.d/Makefile")).toBe("")
    expect(extension(".gitignore")).toBe("gitignore")
  })
})

describe("svgAspectRatio", () => {
  it("reads the viewBox first", () => {
    expect(svgAspectRatio(`<?xml version="1.0"?><svg width="10" viewBox="0 0 200 100"></svg>`)).toBe(2)
    expect(svgAspectRatio(`<svg viewBox='0,0,24,48'/>`)).toBe(0.5)
  })

  it("falls back to width and height", () => {
    expect(svgAspectRatio(`<svg width="300px" height="150"></svg>`)).toBe(2)
  })

  it("is null without a usable size", () => {
    expect(svgAspectRatio(`<svg width="100%" height="100%"></svg>`)).toBeNull()
    expect(svgAspectRatio("not an svg")).toBeNull()
  })
})

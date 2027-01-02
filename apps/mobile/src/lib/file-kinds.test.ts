import { describe, expect, it } from "vitest"
import { extension, fileKind, isWebPage, previewMime, svgAspectRatio } from "./file-kinds"

describe("extension", () => {
  it("lowercases the last extension and ignores dots in folders", () => {
    expect(extension("src/app.v2/Logo.PNG")).toBe("png")
    expect(extension("archive.tar.gz")).toBe("gz")
    expect(extension("src.d/Makefile")).toBe("")
    expect(extension(".gitignore")).toBe("gitignore")
  })
})

describe("fileKind", () => {
  it.each([
    ["photo.PNG", undefined, "image"],
    ["IMG_0001.heic", undefined, "image"],
    ["clip.mov", undefined, "video"],
    ["報告書（最終版）.pdf", undefined, "document"],
    ["src.zip", undefined, "document"],
    ["memo.m4a", undefined, "document"],
    ["main.rs", undefined, "text"],
    ["Makefile", undefined, "text"],
    ["README.md", undefined, "markdown"],
  ] as const)("reads %s by its name", (name, mime, kind) => {
    expect(fileKind(name, mime)).toBe(kind)
  })

  it.each([
    ["scan", "image/png", "image"],
    ["scan", "video/mp4; codecs=avc1", "video"],
    ["scan", "application/pdf", "document"],
    ["scan", "application/octet-stream", "text"],
    ["index.ts", "video/mp2t", "text"],
    ["photo.jpg", "application/octet-stream", "image"],
    ["server.key", undefined, "text"],
    ["slides.key", "application/vnd.apple.keynote", "document"],
    ["notes #1.txt", undefined, "text"],
  ] as const)("falls back to the type only when the name of %s (%s) says nothing", (name, mime, kind) => {
    expect(fileKind(name, mime)).toBe(kind)
  })

  it.each([
    ["app-release.apk", undefined],
    ["app.APK. ", undefined],
    ["bundle.xapk", undefined],
    ["app-release.apk#1", undefined],
    ["report.pdf", "application/vnd.android.package-archive"],
  ])("never opens the Android package %s (%s)", (name, mime) => {
    expect(fileKind(name, mime)).toBe("blocked")
  })

  it.each([
    ["page.html", undefined],
    ["page.HTM ", undefined],
    ["page.html.", undefined],
    ["page.html#top", undefined],
    ["page.xhtml", undefined],
    ["saved.webarchive", undefined],
    ["report.pdf", "Text/HTML; charset=utf-8"],
  ])("keeps the web page %s (%s) as source", (name, mime) => {
    expect(isWebPage(name, mime)).toBe(true)
    expect(fileKind(name, mime)).toBe("text")
  })

  it("keeps an SVG away from other apps, whatever it is called", () => {
    expect(fileKind("logo.svg")).toBe("svg")
    expect(fileKind("logo.png", "image/svg+xml")).toBe("svg")
    expect(isWebPage("logo.svg")).toBe(true)
    expect(isWebPage("logo.svgz")).toBe(true)
  })
})

describe("previewMime", () => {
  it("trusts the name before the type the sender declared", () => {
    expect(previewMime("report.pdf", "application/octet-stream")).toBe("application/pdf")
    expect(previewMime("report", "application/pdf")).toBe("application/pdf")
    expect(previewMime("data.bin", "application/octet-stream")).toBeUndefined()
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

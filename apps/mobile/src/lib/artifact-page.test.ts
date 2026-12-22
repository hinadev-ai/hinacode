import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { Artifact } from "@shared/artifact.ts"
import { type ArtifactTheme, THEME_TOKENS } from "@shared/artifactTheme.ts"
import { parseHTML } from "linkedom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

let cacheRoot = ""
const filesByKey = new Map<string, string>()
const rpcCall = vi.fn(async (_method: string, payload: { id: string; path: string }) => {
  const dataUrl = filesByKey.get(`${payload.id}:${payload.path}`)
  if (dataUrl === undefined) throw new Error(`missing ${payload.id}:${payload.path}`)
  return { dataUrl }
})

const toFsPath = (input: string) => (input.startsWith("file://") ? fileURLToPath(input) : input)

const joinParts = (parts: Array<string | { uri: string }>) => {
  const [first, ...rest] = parts
  const head = typeof first === "string" ? toFsPath(first) : toFsPath(first!.uri)
  return join(head, ...rest.map((part) => (typeof part === "string" ? part : toFsPath(part.uri))))
}

class MockDirectory {
  uri: string
  constructor(...parts: Array<string | { uri: string }>) {
    this.uri = pathToFileURL(joinParts(parts)).href
  }
  get name() {
    const path = toFsPath(this.uri)
    return path.split("/").filter(Boolean).at(-1) ?? ""
  }
  get exists() {
    try {
      return statSync(toFsPath(this.uri)).isDirectory()
    } catch {
      return false
    }
  }
  create(options?: { intermediates?: boolean; idempotent?: boolean }) {
    mkdirSync(toFsPath(this.uri), { recursive: options?.intermediates ?? false })
  }
  delete() {
    rmSync(toFsPath(this.uri), { recursive: true, force: true })
  }
  moveSync(destination: MockDirectory) {
    if (destination.exists) throw new Error("destination exists")
    renameSync(toFsPath(this.uri), toFsPath(destination.uri))
    this.uri = destination.uri
  }
  list() {
    return readdirSync(toFsPath(this.uri), { withFileTypes: true }).map((entry) =>
      entry.isDirectory()
        ? new MockDirectory(join(toFsPath(this.uri), entry.name))
        : new MockFile(join(toFsPath(this.uri), entry.name)),
    )
  }
}

class MockFile {
  uri: string
  constructor(...parts: Array<string | { uri: string }>) {
    this.uri = pathToFileURL(joinParts(parts)).href
  }
  get parentDirectory() {
    return new MockDirectory(dirname(toFsPath(this.uri)))
  }
  get exists() {
    try {
      return statSync(toFsPath(this.uri)).isFile()
    } catch {
      return false
    }
  }
  async text() {
    return readFileSync(toFsPath(this.uri), "utf8")
  }
  async write(content: string, options?: { encoding?: "utf8" | "base64" }) {
    writeFileSync(toFsPath(this.uri), Buffer.from(content, options?.encoding ?? "utf8"))
  }
  async copy(destination: MockFile) {
    copyFileSync(toFsPath(this.uri), toFsPath(destination.uri))
  }
  delete() {
    rmSync(toFsPath(this.uri), { force: true })
  }
}

vi.mock("expo-file-system", () => ({
  Directory: MockDirectory,
  File: MockFile,
  Paths: {
    get cache() {
      return new MockDirectory(cacheRoot)
    },
  },
}))

vi.mock("./connection", () => ({ call: rpcCall }))

const { stagePage, themePage } = await import("./artifact-page")

const makeTheme = (scheme: "light" | "dark", background: string, foreground: string): ArtifactTheme => ({
  scheme,
  tokens: {
    ...(Object.fromEntries(THEME_TOKENS.map((token) => [token, "#888888"])) as ArtifactTheme["tokens"]),
    "--background": background,
    "--foreground": foreground,
  },
})

const dataUrlOf = (text: string, type = "text/html") =>
  `data:${type};base64,${Buffer.from(text, "utf8").toString("base64")}`

const makeArtifact = (overrides: Partial<Artifact> = {}): Artifact => ({
  id: "report-1",
  kind: "page",
  title: "Report",
  entry: "index.html",
  version: 1,
  files: [{ path: "index.html", type: "text/html; charset=utf-8", size: 100 }],
  createdAt: "2026-12-07T00:00:00Z",
  updatedAt: "2026-12-07T00:00:00Z",
  ...overrides,
})

beforeEach(() => {
  cacheRoot = mkdtempSync(join(tmpdir(), "hinacode-artifact-page-"))
  filesByKey.clear()
  rpcCall.mockClear()
})

afterEach(() => {
  rmSync(cacheRoot, { recursive: true, force: true })
})

describe("stagePage and themePage", () => {
  it("injects charset and theme style as real head elements even after a comment containing <head>", async () => {
    const rawHtml =
      '<!doctype html><!-- template: <head> --><html><head><style>.sub{color:var(--muted-foreground)}</style><script>window.x=1</script></head><body><p>検証結果</p></body></html>'
    filesByKey.set("report-1:index.html", dataUrlOf(rawHtml))

    const page = await stagePage(makeArtifact(), undefined)
    const themed = await themePage(page, makeTheme("dark", "#1c2e2e", "#f7f7f2"))

    expect(themed.entry.startsWith(themed.directory)).toBe(true)
    expect(themed.entry.endsWith("/dark/index.html")).toBe(true)

    const html = readFileSync(fileURLToPath(themed.entry), "utf8")
    const { document } = parseHTML(html)
    const meta = document.head.querySelector("meta[charset]")
    const themeStyle = document.getElementById("hinacode-theme")
    const children = [...document.head.children]

    expect(meta?.getAttribute("charset")).toBe("utf-8")
    expect(themeStyle?.textContent).toContain("color-scheme:dark;")
    expect(themeStyle?.textContent).toContain("--background:#1c2e2e;")
    expect(themeStyle?.textContent).toContain("--foreground:#f7f7f2;")
    expect(children.indexOf(meta!)).toBeLessThan(children.indexOf(themeStyle!))
    expect(children.indexOf(themeStyle!)).toBeLessThan(children.indexOf(document.head.querySelector("script")!))
    expect(document.body.textContent).toContain("検証結果")
    expect(readFileSync(fileURLToPath(page.entry), "utf8")).toBe(rawHtml)
  })

  it("themes all HTML files and preserves filenames for internal navigation and assets", async () => {
    const indexHtml =
      '<!doctype html><html><head><link rel="stylesheet" href="extra.css"></head><body><a href="index.html#top">Top</a><a href="sub/details.html">Details</a></body></html>'
    const detailsHtml = "<!doctype html><html><head><title>Details</title></head><body>More</body></html>"
    filesByKey.set("report-1:index.html", dataUrlOf(indexHtml))
    filesByKey.set("report-1:sub/details.html", dataUrlOf(detailsHtml))
    filesByKey.set("report-1:extra.css", dataUrlOf("body{margin:0}", "text/css"))

    const page = await stagePage(
      makeArtifact({
        files: [
          { path: "index.html", type: "text/html", size: indexHtml.length },
          { path: "sub/details.html", type: "text/html", size: detailsHtml.length },
          { path: "extra.css", type: "text/css", size: 14 },
        ],
      }),
      undefined,
    )
    const dark = await themePage(page, makeTheme("dark", "#1c2e2e", "#f7f7f2"))

    const resolvedSelf = new URL("index.html#top", dark.entry)
    expect(resolvedSelf.href.startsWith(dark.directory)).toBe(true)
    expect(parseHTML(readFileSync(fileURLToPath(resolvedSelf), "utf8")).document.getElementById("hinacode-theme")).not.toBeNull()

    const resolvedDetails = new URL("sub/details.html", dark.entry)
    expect(resolvedDetails.href.startsWith(dark.directory)).toBe(true)
    const detailsStyle = parseHTML(readFileSync(fileURLToPath(resolvedDetails), "utf8")).document.getElementById(
      "hinacode-theme",
    )
    expect(detailsStyle?.textContent).toContain("color-scheme:dark;")

    const resolvedCss = new URL("extra.css", dark.entry)
    expect(readFileSync(fileURLToPath(resolvedCss), "utf8")).toBe("body{margin:0}")
  })

  it("keeps raw files isolated when switching themes even if an entry is named .hinacode-dark.html", async () => {
    const rawHtml = "<!doctype html><html><head><title>A</title></head><body>Hello</body></html>"
    filesByKey.set("report-1:.hinacode-dark.html", dataUrlOf(rawHtml))

    const page = await stagePage(
      makeArtifact({
        entry: ".hinacode-dark.html",
        files: [{ path: ".hinacode-dark.html", type: "text/html", size: rawHtml.length }],
      }),
      undefined,
    )
    const dark = await themePage(page, makeTheme("dark", "#1c2e2e", "#f7f7f2"))
    const light = await themePage(page, makeTheme("light", "#f7f7f2", "#233737"))

    expect(dark.entry).not.toBe(light.entry)
    expect(rpcCall).toHaveBeenCalledTimes(1)
    expect(readFileSync(fileURLToPath(page.entry), "utf8")).toBe(rawHtml)

    const lightDoc = parseHTML(readFileSync(fileURLToPath(light.entry), "utf8")).document
    expect(lightDoc.querySelectorAll("#hinacode-theme")).toHaveLength(1)
    expect(lightDoc.getElementById("hinacode-theme")?.textContent).toContain("color-scheme:light;")
    expect(lightDoc.getElementById("hinacode-theme")?.textContent).not.toContain("--background:#1c2e2e;")
    expect(parseHTML(readFileSync(fileURLToPath(dark.entry), "utf8")).document.getElementById("hinacode-theme")?.textContent).toContain(
      "color-scheme:dark;",
    )
  })

  it("leaves non-HTML artifacts untouched without duplicating files", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>'
    filesByKey.set("report-1:diagram.svg", dataUrlOf(svg, "image/svg+xml"))

    const page = await stagePage(
      makeArtifact({
        entry: "diagram.svg",
        files: [{ path: "diagram.svg", type: "image/svg+xml", size: svg.length }],
      }),
      undefined,
    )
    const themed = await themePage(page, makeTheme("dark", "#1c2e2e", "#f7f7f2"))

    expect(themed).toEqual({ directory: page.directory, entry: page.entry })
    expect(readFileSync(fileURLToPath(themed.entry), "utf8")).toBe(svg)
  })

  it("migrates a legacy flat version directory into the raw/scheme layout", async () => {
    const legacyDir = join(cacheRoot, "artifact-pages", "report-1", "v1")
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(join(legacyDir, "index.html"), "<html><body>stale</body></html>")

    const freshHtml = "<!doctype html><html><head></head><body>fresh</body></html>"
    filesByKey.set("report-1:index.html", dataUrlOf(freshHtml))

    const page = await stagePage(makeArtifact(), undefined)
    const dark = await themePage(page, makeTheme("dark", "#1c2e2e", "#f7f7f2"))

    expect(readFileSync(fileURLToPath(page.entry), "utf8")).toBe(freshHtml)
    expect(parseHTML(readFileSync(fileURLToPath(dark.entry), "utf8")).document.body.textContent).toBe("fresh")
  })
})

import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const directory = import.meta.dirname
const index = readFileSync(join(directory, "index.ts"), "utf8")
const icons = readdirSync(directory)
  .filter((file) => file.endsWith("Icon.tsx"))
  .map((file) => ({ name: file.replace(".tsx", ""), source: readFileSync(join(directory, file), "utf8") }))

const withoutMasks = (source: string) => source.replace(/<Mask[\s\S]*?<\/Mask>/g, "")
const pathData = (source: string) => [...source.matchAll(/\sd="([^"]+)"/g)].map(([, d]) => d ?? "")
const arcRadii = (d: string) => [...d.matchAll(/[aA]\s*([\d.]+)[\s,]+([\d.]+)/g)].map(([, rx, ry]) => [rx, ry])

describe.each(icons)("$name", ({ name, source }) => {
  it("is exported from index.ts", () => {
    expect(index).toMatch(new RegExp(`\\b${name}\\b`))
  })

  it("draws with the shared primitives, so the desktop and the phone render the same file", () => {
    const imports = [...source.matchAll(/from "([^"]+)"/g)].map(([, from]) => from)
    expect(imports.filter((from) => from !== "./primitives" && from !== "react")).toEqual([])
    expect(source).not.toMatch(/<(svg|path|circle|rect|g|mask)\b/)
  })

  it("keeps the set's 2.4 round stroke outside masks", () => {
    expect(withoutMasks(source)).not.toMatch(/strokeWidth|strokeLinecap|strokeLinejoin/)
  })

  it("curves only with circle arcs", () => {
    const curves = pathData(source).filter((d) => /[CcSsQqTt]/.test(d))
    const ellipses = pathData(source)
      .flatMap(arcRadii)
      .filter(([rx, ry]) => rx !== ry)
    expect({ curves, ellipses }).toEqual({ curves: [], ellipses: [] })
  })

  it("takes mask ids from useId", () => {
    if (source.includes("<Mask")) expect(source).toMatch(/useId\(\)/)
    expect(source).not.toMatch(/<Mask[^>]*\sid="/)
  })

  it("is not a sparkle", () => {
    expect(name).not.toMatch(/Sparkl/)
  })
})

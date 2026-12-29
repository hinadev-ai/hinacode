import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, test } from "vitest"

const cssPath = join(dirname(fileURLToPath(import.meta.url)), "index.css")

const DISALLOWED_INFINITE_PROPERTY =
  /^(?:background-position(?:-[xy])?|background-size|width|height|top|left|right|bottom|margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|border(?:-[a-z]+)?|box-shadow|filter)$/i

const PERF_ALLOW_RE = /\/\*\s*perf-allow:\s*\S[\s\S]*?\*\//

interface Violation {
  readonly keyframe: string
  readonly property: string
}

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "")

const readBalancedBlock = (source: string, openBrace: number): { readonly body: string; readonly end: number } => {
  let depth = 0
  for (let index = openBrace; index < source.length; index++) {
    const ch = source[index]
    if (ch === "{") depth++
    else if (ch === "}") {
      depth--
      if (depth === 0) return { body: source.slice(openBrace + 1, index), end: index + 1 }
    }
  }
  return { body: source.slice(openBrace + 1), end: source.length }
}

const hasPerfAllowBefore = (source: string, index: number): boolean => {
  const prefix = source.slice(Math.max(0, index - 300), index)
  const trimmed = prefix.trimEnd()
  if (!trimmed.endsWith("*/")) return false
  const commentStart = trimmed.lastIndexOf("/*")
  return commentStart !== -1 && PERF_ALLOW_RE.test(trimmed.slice(commentStart))
}

const findInfiniteKeyframeNames = (css: string): Set<string> => {
  const names = new Set<string>()
  const cleaned = stripComments(css)
  const animDecl = /(?:--animate-[a-z0-9-]+|animation)\s*:\s*([^;{}]+);/gi
  for (const match of cleaned.matchAll(animDecl)) {
    const value = match[1] ?? ""
    if (!/\binfinite\b/i.test(value)) continue
    for (const part of value.split(",")) {
      if (!/\binfinite\b/i.test(part)) continue
      const tokens = part.trim().split(/\s+/)
      for (const token of tokens) {
        if (
          /^[a-z_-][a-z0-9_-]*$/i.test(token) &&
          !/^(?:infinite|linear|ease|ease-in|ease-out|ease-in-out|normal|reverse|alternate|alternate-reverse|none|forwards|backwards|both|running|paused|step-start|step-end)$/i.test(
            token,
          )
        ) {
          names.add(token)
        }
      }
    }
  }
  return names
}

const extractProperties = (body: string): Array<string> => {
  const properties: Array<string> = []
  const cleaned = stripComments(body)
  const declRe = /(?:^|[{;])\s*([a-z-]+)\s*:/gi
  for (const match of cleaned.matchAll(declRe)) {
    const prop = match[1]
    if (prop) properties.push(prop)
  }
  return properties
}

export const findInfinitePaintOrLayoutKeyframes = (css: string): ReadonlyArray<Violation> => {
  const infiniteNames = findInfiniteKeyframeNames(css)
  const violations: Array<Violation> = []
  const keyframeRe = /@keyframes\s+([a-z0-9_-]+)\s*\{/gi
  for (const match of css.matchAll(keyframeRe)) {
    const name = match[1]!
    if (!infiniteNames.has(name)) continue
    const start = match.index
    const openBrace = start + match[0].length - 1
    const { body } = readBalancedBlock(css, openBrace)
    if (hasPerfAllowBefore(css, start) || PERF_ALLOW_RE.test(body)) continue
    for (const property of extractProperties(body)) {
      if (DISALLOWED_INFINITE_PROPERTY.test(property)) {
        violations.push({ keyframe: name, property })
      }
    }
  }
  return violations
}

describe("index.css infinite animations", () => {
  test("has no unannotated infinite keyframes mutating paint or layout properties", () => {
    const css = readFileSync(cssPath, "utf8")
    expect(findInfinitePaintOrLayoutKeyframes(css)).toStrictEqual([])
  })

  test("flags infinite animations mutating paint/layout properties", () => {
    const sample = `
      .shimmer { animation: bad-shimmer 2s linear infinite; }
      @keyframes bad-shimmer {
        from { background-position: 200% 0; }
        to { background-position: -200% 0; }
      }
    `
    expect(findInfinitePaintOrLayoutKeyframes(sample)).toStrictEqual([
      { keyframe: "bad-shimmer", property: "background-position" },
      { keyframe: "bad-shimmer", property: "background-position" },
    ])
  })

  test("allows infinite animations annotated with perf-allow", () => {
    const sample = `
      .glow { animation: soft-glow 2s ease-in-out infinite; }
      /* perf-allow: subtle focus halo on single active button */
      @keyframes soft-glow {
        0%, 100% { box-shadow: 0 0 0 0 transparent; }
        50% { box-shadow: 0 0 8px 0 currentColor; }
      }
    `
    expect(findInfinitePaintOrLayoutKeyframes(sample)).toStrictEqual([])
  })

  test("never blocks finite one-shot animations or composited infinite animations", () => {
    const sample = `
      .swipe { animation: swipe 1s linear both; }
      @keyframes swipe {
        from { left: 0px; top: 0px; }
        to { left: 100px; top: 50px; }
      }
      .pulse { animation: pulse-op 1.2s ease-in-out infinite; }
      @keyframes pulse-op {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.3; transform: scale(0.95); }
      }
    `
    expect(findInfinitePaintOrLayoutKeyframes(sample)).toStrictEqual([])
  })
})

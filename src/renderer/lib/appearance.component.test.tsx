import { afterEach, describe, expect, test } from "vitest"
import { getResolvedOrResolveTheme } from "@pierre/diffs"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { ThemeId } from "../../shared/domain.ts"
import { Button } from "../components/ui/button.tsx"
import { Input } from "../components/ui/input.tsx"
import "../index.css"
import { applyAppearance, themes } from "./appearance.ts"
import "./codeThemes.ts"
import { currentTheme } from "./artifactTheme.ts"
import { parseArtifactTheme } from "../../shared/artifactTheme.ts"

type Pair = readonly [ink: string, surface: string]

const THEMES = (Object.keys(themes) as Array<ThemeId>).filter((theme) => theme !== "system")
const SURFACES = ["background", "sidebar", "popover", "muted"] as const
const ROWS = ["sidebar", "sidebar-row-hover", "sidebar-row-selected"] as const

const ANSI_COLORS = Array.from({ length: 16 }, (_, index) => `term-color-${index}`)
const ANSI_TEXT_COLORS = ANSI_COLORS.slice(1)

const FIND_MATCH = "color-mix(in oklab, var(--syntax-token) 12%, transparent)"

const on = (inks: ReadonlyArray<string>, surfaces: ReadonlyArray<string>): ReadonlyArray<Pair> =>
  inks.flatMap((ink) => surfaces.map((surface) => [ink, surface] as const))

const PRIMARY_TEXT = [
  ...on(["foreground"], SURFACES),
  ...on(["sidebar-foreground"], ROWS),
  ["chat-foreground", "background"],
  ["accent-foreground", "accent"],
] satisfies ReadonlyArray<Pair>

const TEXT = [
  ...on(["muted-foreground"], [...SURFACES, "accent"]),
  ...on(["receding-foreground", "ignored-foreground"], ["background"]),
  ...on(["sidebar-title", "sidebar-title-read", "sidebar-meta"], ["sidebar"]),
  ...on(["sidebar-meta-raised"], ["sidebar-row-hover", "sidebar-row-selected"]),
  ...on(["primary-foreground"], ["primary", "primary-hover"]),
  ...on(["destructive", "attention", "success", "vcs-added", "vcs-modified"], SURFACES),
  ["destructive", "destructive-tint"],
  ["success", "success-tint"],
  ...on(["pr-open", "pr-merged"], ["background"]),
  ...on(["syntax-token"], [...SURFACES, "syntax-token-tint"]),
  ...on(ANSI_TEXT_COLORS, ["background"]),
  ...ANSI_COLORS.map((label) => [`contrast-color(var(--${label}))`, label] as const),
  ["background", "syntax-token"],
  ["foreground", `${FIND_MATCH} over background`],
  ["foreground", `${FIND_MATCH} over muted`],
] satisfies ReadonlyArray<Pair>

const diffLine = (theme: ThemeId, change: "addition" | "deletion") =>
  `color-mix(in lab, var(--background) ${themes[theme].scheme === "dark" ? 80 : 88}%, var(--diffs-bg-${change}-override))`

const codeSurfaces = (theme: ThemeId) => [
  "background",
  "muted",
  diffLine(theme, "addition"),
  diffLine(theme, "deletion"),
  "diffs-bg-addition-emphasis-override",
  "diffs-bg-deletion-emphasis-override",
]

const EDGES_AND_MARKS = [
  ...on(["input", "ring"], SURFACES),
  ...on(["primary", "working", "pr-open", "pr-merged"], ["background", "sidebar"]),
] satisfies ReadonlyArray<Pair>

const SELECTED_MARKS = on(["selected-mark"], ["sidebar-row-selected", "muted"])

const SEPARATION = [
  ...on(["border"], SURFACES).map((pair) => [pair, 1.3] as const),
  [["sidebar-row-hover", "sidebar"], 1.08],
  [["sidebar-row-selected", "sidebar-row-hover"], 1.12],
  [["sidebar-row-selected", "sidebar"], 1.25],
  [["accent", "popover"], 1.15],
  [["primary-hover", "primary"], 1.1],
] satisfies ReadonlyArray<readonly [Pair, number]>

afterEach(() => {
  const root = document.documentElement
  root.classList.remove("dark")
  delete root.dataset.theme
  root.style.colorScheme = ""
  root.style.fontSize = ""
  root.style.removeProperty("--ui-font")
  root.style.removeProperty("--mono-font")
  root.style.removeProperty("--contrast")
})

function contrastOf([ink, surface]: Pair): number {
  const context = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })
  if (!context) throw new Error("Canvas is unavailable")
  const probe = document.createElement("i")
  probe.className = "ansi-output"
  document.body.append(probe)
  const paint = (color: string) => {
    if (/^[a-z0-9-]+$/.test(color) && getComputedStyle(probe).getPropertyValue(`--${color}`) === "")
      throw new Error(`--${color} is not defined`)
    probe.style.color = /^[a-z0-9-]+$/.test(color) ? `var(--${color})` : color
    context.fillStyle = getComputedStyle(probe).color
    context.fillRect(0, 0, 1, 1)
  }
  const luminance = () => {
    const [red = 0, green = 0, blue = 0] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((channel) => {
      const value = channel / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return red * 0.2126 + green * 0.7152 + blue * 0.0722
  }
  for (const layer of surface.split(" over ").reverse()) paint(layer)
  const under = luminance()
  paint(ink)
  const over = luminance()
  probe.remove()
  return (Math.max(under, over) + 0.05) / (Math.min(under, over) + 0.05)
}

const below = (pairs: ReadonlyArray<Pair>, minimum: number) =>
  pairs.flatMap((pair) => {
    const ratio = contrastOf(pair)
    return ratio >= minimum ? [] : [`${pair.join(" on ")}: ${ratio.toFixed(2)}, needs ${minimum}`]
  })

const apply = (theme: ThemeId, contrast: number) =>
  applyAppearance({ theme, fontSize: 16, uiFont: null, monoFont: null, contrast })

describe.each(THEMES)("theme %s", (theme) => {
  test("keeps text, edges, marks and row states apart", () => {
    apply(theme, 0)
    expect([
      ...below(PRIMARY_TEXT, 7),
      ...below(TEXT, 4.5),
      ...below([...EDGES_AND_MARKS, ...SELECTED_MARKS], 3),
      ...SEPARATION.flatMap(([pair, minimum]) => below([pair], minimum)),
    ]).toStrictEqual([])
  })

  test("keeps every syntax color readable in code and diffs", async () => {
    apply(theme, 0)
    const { fg, settings } = await getResolvedOrResolveTheme(themes[theme].codeTheme!)
    const inks = new Set([fg, ...settings.flatMap((rule) => rule.settings.foreground ?? [])])
    expect(below(on([...inks], codeSurfaces(theme)), 4.5)).toStrictEqual([])
    expect(below(on([diffLine(theme, "addition"), diffLine(theme, "deletion")], ["background"]), 1.1)).toStrictEqual([])
  })

  test.each([-100, 100])("keeps text readable at contrast %i", (contrast) => {
    apply(theme, contrast)
    expect([...below([...PRIMARY_TEXT, ...TEXT], 4.5), ...below(SELECTED_MARKS, 3)]).toStrictEqual([])
  })

  test("hands artifacts a theme they accept", () => {
    apply(theme, 0)
    expect(parseArtifactTheme(JSON.stringify(currentTheme()))).toBeDefined()
  })

  test("draws a visible keyboard focus ring", async () => {
    apply(theme, 0)
    await render(
      <>
        <Button>Focus target</Button>
        <Input aria-label="Invalid target" aria-invalid />
      </>,
    )
    for (const locator of [
      page.getByRole("button", { name: "Focus target" }),
      page.getByRole("textbox", { name: "Invalid target" }),
    ]) {
      const target = locator.element() as HTMLElement
      target.focus({ focusVisible: true })
      expect(target.matches(":focus-visible")).toBe(true)
      const ring = getComputedStyle(target).getPropertyValue("--tw-ring-color")
      expect(ring).not.toBe("")
      expect(below(on([ring], SURFACES), 3)).toStrictEqual([])
    }
  })
})

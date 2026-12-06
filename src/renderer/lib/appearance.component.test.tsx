import { afterEach, expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { ThemeId } from "../../shared/domain.ts"
import { Button } from "../components/ui/button.tsx"
import "../index.css"
import { applyAppearance } from "./appearance.ts"

const SURFACES = ["background", "muted", "sidebar", "popover"] as const

const CASES: ReadonlyArray<readonly [ThemeId, number]> = [
  ["hina-light", 0],
  ["hina-light", 100],
  ["hina-dark", 0],
  ["hina-dark", 100],
  ["light", 0],
  ["light", 100],
  ["default", 0],
  ["default", 100],
]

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

function contrastRatios(pairs: ReadonlyArray<readonly [string, string]>): number[] {
  const context = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })
  if (!context) throw new Error("Canvas is unavailable")
  const style = getComputedStyle(document.documentElement)
  const color = (name: string) => {
    if (name !== "focus-ring") return style.getPropertyValue(`--${name}`)
    const focused = document.activeElement
    const ring = focused ? getComputedStyle(focused).getPropertyValue("--tw-ring-color") : ""
    if (!ring) throw new Error("Focus ring is missing")
    return ring
  }
  const luminance = (foreground: string, background: string) => {
    context.fillStyle = background
    context.fillRect(0, 0, 1, 1)
    context.fillStyle = foreground
    context.fillRect(0, 0, 1, 1)
    const [red = 0, green = 0, blue = 0] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((channel) => {
      const value = channel / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return red * 0.2126 + green * 0.7152 + blue * 0.0722
  }
  return pairs.map(([foreground, background]) => {
    const a = luminance(color(foreground), color(background))
    const b = luminance(color(background), color(background))
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  })
}

test.each(CASES)("theme %s at contrast %i keeps text and keyboard focus readable", async (theme, contrast) => {
  applyAppearance({ theme, fontSize: 16, uiFont: null, monoFont: null, contrast })
  await render(<Button>Focus target</Button>)
  const button = page.getByRole("button", { name: "Focus target" }).element() as HTMLElement
  button.focus({ focusVisible: true })
  expect(button.matches(":focus-visible"), "Keyboard focus indicator is missing").toBe(true)

  const ratios = contrastRatios(
    SURFACES.flatMap((surface) => [
      ["foreground", surface] as const,
      ["muted-foreground", surface] as const,
      ["focus-ring", surface] as const,
    ]),
  )
  SURFACES.forEach((surface, index) => {
    expect(ratios[index * 3], `Text on ${surface}`).toBeGreaterThanOrEqual(4.5)
    expect(ratios[index * 3 + 1], `Muted text on ${surface}`).toBeGreaterThanOrEqual(4.5)
    expect(ratios[index * 3 + 2], `Focus on ${surface}`).toBeGreaterThanOrEqual(3)
  })
})

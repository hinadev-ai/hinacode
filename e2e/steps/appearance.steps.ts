import { expect } from "@playwright/test"
import { Then, When } from "../support/fixtures.ts"
import { rpc } from "../support/rpc.ts"

When("I open appearance settings", async ({ app }) => {
  await app.page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("button", { name: "Appearance" })
    .click()
})

When("I choose the theme {string}", async ({ app }, theme: string) => {
  await app.page.getByText(theme, { exact: true }).click()
  await expect(app.page.getByRole("radio", { name: theme, exact: true })).toBeChecked()
})

When("the system appearance changes to {string}", async ({ app }, scheme: string) => {
  if (scheme !== "dark" && scheme !== "light") throw new Error(`Unknown appearance ${scheme}`)
  await app.page.emulateMedia({ colorScheme: scheme })
})

Then("the app uses the {string} appearance", async ({ app }, scheme: string) => {
  await expect
    .poll(() => app.page.evaluate(() => (document.documentElement.classList.contains("dark") ? "dark" : "light")))
    .toBe(scheme)
})

Then("the app paints the {string} theme", async ({ app }, theme: string) => {
  await expect(app.page.locator("html")).toHaveAttribute("data-theme", theme)
})

Then("the theme {string} is saved", async ({ app }, theme: string) => {
  await expect.poll(async () => (await rpc(app.page, "clientSettings.get", undefined)).appearance.theme).toBe(theme)
})

const sliderKeys: Record<string, string> = { Lowest: "Home", Highest: "End" }

When("I move the contrast slider to {string}", async ({ app }, position: string) => {
  const key = sliderKeys[position]
  if (key === undefined) throw new Error(`Unknown contrast position ${position}`)
  await app.page.getByRole("slider", { name: "Contrast" }).press(key)
})

Then("the contrast {int} is saved", async ({ app }, contrast: number) => {
  await expect
    .poll(async () => (await rpc(app.page, "clientSettings.get", undefined)).appearance.contrast)
    .toBe(contrast)
})

Then("text reads at higher contrast than the palette", async ({ app }) => {
  const [text, palette, mutedText, mutedPalette] = await app.page.evaluate(contrastRatios, [
    ["foreground", "background"],
    ["palette-foreground", "background"],
    ["muted-foreground", "background"],
    ["palette-muted-foreground", "background"],
  ])
  expect(text).toBeGreaterThan(palette ?? Infinity)
  expect(mutedText).toBeGreaterThan(mutedPalette ?? Infinity)
})

function contrastRatios(pairs: ReadonlyArray<ReadonlyArray<string>>): number[] {
  const context = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })
  if (!context) throw new Error("Canvas is unavailable")
  const style = getComputedStyle(document.documentElement)
  const color = (name: string) => style.getPropertyValue(`--${name}`)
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
  return pairs.map(([foreground = "", background = ""]) => {
    const a = luminance(color(foreground), color(background))
    const b = luminance(color(background), color(background))
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  })
}

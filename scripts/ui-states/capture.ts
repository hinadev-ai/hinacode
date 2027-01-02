#!/usr/bin/env node
import { spawn } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import type axe from "axe-core"
import { chromium, type Page } from "playwright"
import "./check.ts"
import { scenarios } from "./scenarios.ts"

const [label, only = "."] = process.argv.slice(2).filter((arg) => arg !== "--check")
const failOnContrast = process.argv.includes("--check")
if (!label) {
  console.error("Usage: node scripts/ui-states/capture.ts <label> [scenario-regex] [--check]")
  process.exit(2)
}

const PARALLEL_PAGES = 4
const port = Number(process.env["UI_STATES_PORT"] ?? 4431)
const themes = (process.env["THEMES"] ?? "hina-light,hina-dark").split(",")
const out = resolve(import.meta.dirname, "../../.context/hill", label)
const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8")
const origin = `http://127.0.0.1:${port}`
mkdirSync(out, { recursive: true })

interface UiStateWindow {
  readonly __uiState?: { readonly ready: boolean; readonly error: string | null; readonly hover: string | null }
}

const startServer = async () => {
  const server = spawn(process.execPath, [join(import.meta.dirname, "server.ts")], {
    env: { ...process.env, UI_STATES_PORT: String(port) },
    stdio: ["ignore", "ignore", "inherit"],
  })
  for (let tries = 0; tries < 100; tries++) {
    if (server.exitCode !== null) throw new Error("the ui-states server stopped")
    if (await fetch(`${origin}/scenarios`).catch(() => null)) return server
    await new Promise((done) => setTimeout(done, 300))
  }
  server.kill()
  throw new Error("the ui-states server did not start")
}

const open = async (page: Page, scenario: string, theme: string) => {
  await page.goto(`${origin}/?scenario=${scenario}&theme=${theme}`)
  await page.waitForFunction(
    () => {
      const state = (window as unknown as UiStateWindow).__uiState
      const rendered = document.body.innerText.trim() !== "" || document.querySelector("[data-slot=skeleton]") !== null
      return state?.error || (state?.ready && rendered)
    },
    undefined,
    { timeout: 60_000 },
  )
  const { error, hover } = await page.evaluate(() => {
    const state = (window as unknown as UiStateWindow).__uiState!
    return { error: state.error, hover: state.hover }
  })
  if (error !== null) throw new Error(error)
  if (hover === null) await page.mouse.move(1400, 900)
  else {
    const box = await page.locator(hover).first().boundingBox()
    if (!box) throw new Error(`nothing to hover at ${hover}`)
    await page.mouse.move(box.x + 40, box.y + box.height / 2)
  }
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every(
            (each) =>
              each.playState !== "running" ||
              each.timeline !== document.timeline ||
              each.effect?.getTiming().iterations === Infinity,
          ),
      undefined,
      { timeout: 5000 },
    )
    .catch(() => undefined)
  await page.waitForTimeout(hover === null ? 300 : 800)
  if (await page.evaluate(() => document.querySelector("#root")?.childElementCount === 0)) throw new Error("blank page")
}

const audit = async (page: Page) => {
  await page.evaluate(axeSource)
  const { violations } = await page.evaluate(() =>
    (window as unknown as { axe: typeof axe }).axe.run(document, { resultTypes: ["violations"] }),
  )
  return violations.map(({ id, impact, nodes }) => ({
    id,
    impact,
    nodes: nodes.map((node) => `${node.target.join(" ")} :: ${node.any[0]?.message ?? ""}`),
  }))
}

const shots = scenarios
  .filter((each) => new RegExp(only).test(each.name))
  .flatMap(({ name, width }) => themes.map((theme) => ({ name, theme, width: width ?? 1600 })))
if (shots.length === 0) {
  console.error(`No scenario matches ${only}`)
  process.exit(2)
}

const server = await startServer()
const browser = await chromium.launch(
  process.env["CHROMIUM_PATH"] ? { executablePath: process.env["CHROMIUM_PATH"] } : {},
)
const contrast: Record<string, ReadonlyArray<string>> = {}
const errors: Array<string> = []

const capture = async ({ name, theme, width }: (typeof shots)[number]) => {
  const shot = `${name}-${theme}`
  const page = await browser.newPage({ viewport: { width, height: 1000 }, deviceScaleFactor: 1 })
  try {
    await open(page, name, theme)
    await page.screenshot({ path: join(out, `${shot}.png`) })
    const violations = await audit(page)
    writeFileSync(join(out, `${shot}.axe.json`), JSON.stringify(violations, null, 1))
    const failing = violations.find(({ id }) => id === "color-contrast")?.nodes ?? []
    if (failing.length > 0) contrast[shot] = failing
    console.log(`${shot}: ${failing.length} text elements below the contrast minimum`)
  } catch (cause) {
    errors.push(`${shot}: ${String(cause)}`)
  } finally {
    await page.close()
  }
}

const captureQueued = async () => {
  for (let next = shots.shift(); next !== undefined; next = shots.shift()) await capture(next)
}

try {
  const [first] = shots
  if (first) {
    const warmUp = await browser.newPage()
    await open(warmUp, first.name, first.theme).catch(() => undefined)
    await warmUp.close()
  }
  await Promise.all(Array.from({ length: PARALLEL_PAGES }, captureQueued))
} finally {
  await browser.close()
  server.kill()
}
writeFileSync(join(out, "summary.json"), JSON.stringify({ contrast, errors }, null, 1))
for (const error of errors) console.error(error)
if (errors.length > 0 || (failOnContrast && Object.keys(contrast).length > 0)) process.exit(1)

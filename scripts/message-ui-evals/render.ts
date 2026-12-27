import { mkdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { chromium } from "playwright"
import { createServer, type Plugin } from "vite"
import { lazyLocales, paraglide } from "../../vite.paraglide.ts"

export interface Reply {
  readonly id: string
  readonly text: string
  readonly blocks: number
}

export interface Rendered {
  readonly shown: number
  readonly violations: ReadonlyArray<string>
  readonly fitsNarrow: boolean
  readonly pageErrors: ReadonlyArray<string>
}

const repo = resolve(import.meta.dirname, "../..")
const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8")

const PAGES = 4
const WARM_UP =
  '```ui\n<chart label="a" x="x" series={["y"]} rows={[{ x: "a", y: 1 }]} />\n<audio label="a" src="a.mp3" />\n```'

const SAMPLES: Readonly<Record<string, string>> = {
  image: "take-2.jpg",
  video: "take-2.webm",
  audio: "voice-warm.mp3",
}

const sampleMedia: Plugin = {
  name: "sample-media",
  configureServer: ({ middlewares }) => {
    middlewares.use("/_r/hinacode-media", (request, response) => {
      const sample = SAMPLES[request.url?.split("/")[3] ?? ""]
      if (sample === undefined) response.writeHead(404).end()
      else response.end(readFileSync(join(repo, "packages/message-ui/examples/media", sample)))
    })
  },
}

const VIEWS = [
  { name: "light", width: 680, dark: false },
  { name: "dark", width: 360, dark: true },
] as const

export const renderReplies = async (
  replies: ReadonlyArray<Reply>,
  shots: string,
): Promise<Record<string, Rendered>> => {
  mkdirSync(shots, { recursive: true })
  const server = await createServer({
    root: repo,
    configFile: false,
    logLevel: "error",
    cacheDir: join(repo, "node_modules/.vite/message-ui-evals"),
    resolve: { alias: { "@": resolve(repo, "src/renderer") } },
    plugins: [react(), tailwindcss(), paraglide(), lazyLocales(), sampleMedia],
    optimizeDeps: {
      entries: ["scripts/message-ui-evals/page.html"],
      include: [
        "@observablehq/plot",
        "@effect/atom-react",
        "@tanstack/react-router",
        "effect/reactivity",
        "@hinacode/message-ui > acorn",
        "@hinacode/message-ui > acorn-jsx",
        "@hinacode/message-ui > quickjs-emscripten-core",
        "@hinacode/message-ui > @jitl/quickjs-singlefile-mjs-release-sync",
      ],
    },
    worker: { format: "es" },
    server: { host: "127.0.0.1", port: 0, hmr: false },
  })
  await server.listen()
  const browser = await chromium.launch()
  try {
    const address = `${server.resolvedUrls?.local[0]}scripts/message-ui-evals/page.html`
    const open = async () => {
      const page = await browser.newPage()
      await page.goto(address)
      await page.waitForFunction("typeof window.showReply === 'function'", undefined, { timeout: 60_000 })
      return page
    }
    const warm = await open()
    await warm.evaluate(`window.showReply("warm", ${JSON.stringify(WARM_UP)}, false)`)
    await warm.waitForSelector("[data-message-ui] svg")
    await warm.waitForLoadState("networkidle")
    await warm.close()

    const renderOne = async ({ id, text, blocks }: Reply): Promise<Rendered> => {
      const page = await open()
      const pageErrors: Array<string> = []
      page.on("pageerror", (error) => pageErrors.push(error.message))
      const violations = new Set<string>()
      let shown = blocks
      let fitsNarrow = true
      try {
        for (const view of VIEWS) {
          await page.setViewportSize({ width: view.width, height: 900 })
          await page.evaluate(
            `window.showReply(${JSON.stringify(`${id}-${view.name}`)}, ${JSON.stringify(text)}, ${String(view.dark)})`,
          )
          await page.waitForFunction(
            "document.querySelector('#reply').childElementCount > 0 && document.querySelector('[data-message-ui-pending]') === null",
            undefined,
            { timeout: 10_000 },
          )
          await page.waitForLoadState("networkidle")
          await page.screenshot({ path: join(shots, `${id}-${view.name}.png`), fullPage: true, animations: "disabled" })
          await page.evaluate(axeSource)
          const drawn = await page.locator("[data-message-ui]").count()
          if (drawn !== blocks) pageErrors.push(`Shows ${drawn} of ${blocks} blocks at ${view.width}px.`)
          shown = Math.min(shown, drawn)
          const found = (await page.evaluate(
            "axe.run('#reply', { rules: { 'heading-order': { enabled: false } } }).then((r) => r.violations.map((v) => v.id))",
          )) as ReadonlyArray<string>
          for (const violation of found) violations.add(violation)
          fitsNarrow &&= (await page.evaluate(
            "[...document.querySelectorAll('[data-message-ui]')].every((ui) => ui.scrollWidth <= ui.clientWidth)",
          )) as boolean
        }
      } catch (error) {
        pageErrors.push(`Did not render: ${error instanceof Error ? error.message : String(error)}`)
        shown = 0
        fitsNarrow = false
      } finally {
        await page.close()
      }
      return { shown, violations: [...violations], fitsNarrow, pageErrors }
    }

    const rendered: Record<string, Rendered> = {}
    const waiting = [...replies]
    await Promise.all(
      Array.from({ length: PAGES }, async () => {
        for (let reply = waiting.shift(); reply !== undefined; reply = waiting.shift())
          rendered[reply.id] = await renderOne(reply)
      }),
    )
    return rendered
  } finally {
    await browser.close()
    await server.close()
  }
}

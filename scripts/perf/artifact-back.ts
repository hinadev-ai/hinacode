#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { WebSocket } from "ws"
import { connect, launch, median, type Page, round, sleep, stop } from "./app.ts"
import { documentOfSize } from "./documents.ts"

type Kind = "page" | "document" | "sheet" | "whiteboard"
type Way = "button" | "history"
type Target = { name: string; kind: Kind; id: string }
type Seeded = { threadId: string; otherThreadId: string; targets: ReadonlyArray<Target> }
type InPage = {
  paint: number
  usable: number
  longTaskMs: number
  longestTaskMs: number
  commits: number
  renders: number
  cards: number
  nodes: number
}
type Sample = InPage & {
  target: string
  way: Way
  previews: "cached" | "expired"
  mainBlockedMs: number
  mainMaxGapMs: number
  rpc: Record<string, number>
}

const here = dirname(fileURLToPath(import.meta.url))
const resultsDir = join(here, "..", "..", ".context", "perf")
const port = Number(process.env["PORT"] ?? 9317)
const inspectPort = Number(process.env["INSPECT_PORT"] ?? port + 1000)
const rounds = Number(process.env["ROUNDS"] ?? 3)
const visits = Number(process.env["VISITS"] ?? 4)

const ENTRY = {
  page: "index.html",
  document: "document.md",
  sheet: "workbook.sheet.json",
  whiteboard: "scene.excalidraw",
} satisfies Record<Kind, string>

const html = (index: number, images: ReadonlyArray<string>) =>
  `<!doctype html><meta charset="utf-8"><title>Report ${index}</title><body><h1>Report ${index}</h1>${Array.from(
    { length: 40 },
    (_, line) => `<p>Row ${line} compares build ${index} with build ${line}.</p>`,
  ).join("")}${images.map((image) => `<img alt="" src="${image}">`).join("")}</body>`

const workbook = (rows: number) =>
  JSON.stringify({
    tabs: [
      {
        id: "data",
        name: "Data",
        cells: Object.fromEntries(
          Array.from({ length: rows }, (_, row) =>
            ["A", "B", "C", "D", "E", "F"].map((column, at) => [
              `${column}${row + 1}`,
              { input: at === 0 ? `row ${row}` : row * at },
            ]),
          ).flat(),
        ),
      },
    ],
  })

const scene = (count: number) =>
  JSON.stringify({
    type: "excalidraw",
    version: 2,
    elements: Array.from({ length: count }, (_, i) => ({
      id: `box-${i}`,
      type: "rectangle",
      x: (i % 12) * 220,
      y: Math.floor(i / 12) * 120,
      width: 180,
      height: 80,
      label: { text: `Step ${i}` },
    })),
  })

const contentOf = (kind: Kind, index: number, large: boolean, image: string) => {
  switch (kind) {
    case "page":
      return html(index, large ? Array.from({ length: 100 }, () => image) : [])
    case "document":
      return documentOfSize(large ? 60_000 : 9_000)
    case "sheet":
      return workbook(large ? 2_000 : 200)
    case "whiteboard":
      return scene(large ? 150 : 20)
  }
}

const kindAt = (index: number): Kind => {
  const slot = index % 100
  return slot < 62 ? "page" : slot < 96 ? "document" : slot < 98 ? "whiteboard" : "sheet"
}

const drawPreviews = (page: Page) =>
  page.evaluate<ReadonlyArray<string>>(`(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 640
    canvas.height = 400
    const context = canvas.getContext("2d")
    return Array.from({ length: 24 }, (_, image) => {
      context.fillStyle = "hsl(" + image * 15 + " 30% 94%)"
      context.fillRect(0, 0, 640, 400)
      context.font = "11px sans-serif"
      for (let line = 0; line < 30; line++) {
        context.fillStyle = "hsl(" + (image * 15 + line * 9) + " 50% 30%)"
        context.fillText("render scroll thread worktree process memory list markdown diff patch " + image * line, 12, 14 + line * 13)
      }
      return canvas.toDataURL("image/jpeg", 0.4)
    })
  })()`)

const seedArtifacts = (data: string, count: number, images: ReadonlyArray<string>): Seeded => {
  const db = new DatabaseSync(join(data, "hinacode.sqlite"))
  const now = Date.now()
  const iso = (ago: number) => new Date(now - ago).toISOString()
  const root = join(data, "repo")
  execFileSync("git", ["init", "--quiet", "-b", "main", root])
  const author = ["-c", "user.name=perf", "-c", "user.email=perf@example.invalid", "-c", "commit.gpgsign=false"]
  execFileSync("git", ["-C", root, ...author, "commit", "--quiet", "--allow-empty", "-m", "initial"])
  const projectId = randomUUID()
  db.prepare("INSERT INTO project (id, name, root_path, created_at, updated_at) VALUES (?, 'perf', ?, ?, ?)").run(
    projectId,
    root,
    iso(0),
    iso(0),
  )
  const threads = Array.from({ length: Math.max(2, Math.round(count / 3)) }, (_, index) => {
    const id = randomUUID()
    db.prepare(
      `INSERT INTO thread (id, project_id, title, provider, model, status, sort_index, created_at, updated_at)
       VALUES (?, ?, ?, 'claude', 'claude-sonnet-5-5', ?, ?, ?, ?)`,
    ).run(id, projectId, `Thread ${index}`, index < 2 ? "idle" : "archived", index, iso(0), iso(0))
    return id
  })
  db.close()

  const write = (index: number, kind: Kind, large: boolean, threadId: string, title: string) => {
    const id = `perf${String(index).padStart(8, "0")}`
    const directory = join(data, "artifacts", id)
    const entry = ENTRY[kind]
    const content = contentOf(kind, index, large, images[index % images.length]!)
    mkdirSync(join(directory, "1"), { recursive: true })
    writeFileSync(join(directory, "1", entry), content)
    writeFileSync(
      join(directory, "artifact.json"),
      JSON.stringify({
        id,
        kind,
        title,
        entry,
        version: 1,
        revision: 1,
        author: "agent",
        files: [{ path: entry, type: "text/plain; charset=utf-8", size: content.length }],
        createdAt: iso(index * 60_000),
        updatedAt: iso(index * 60_000),
        threadId,
      }),
    )
    if (kind === "page") {
      const image = Buffer.from(images[index % images.length]!.split(",")[1]!, "base64")
      for (const scheme of ["light", "dark"]) writeFileSync(join(directory, `.preview-v1-${scheme}.jpg`), image)
    }
    return id
  }
  const shapes: ReadonlyArray<readonly [string, Kind, boolean]> = [
    ["page", "page", false],
    ["page with images", "page", true],
    ["document", "document", true],
    ["sheet", "sheet", true],
    ["whiteboard", "whiteboard", true],
  ]
  const targets = shapes.map(([name, kind, large], index) => ({
    name,
    kind,
    id: write(index, kind, large, threads[0]!, `Target ${name}`),
  }))
  for (let index = targets.length; index < count; index++)
    write(index, kindAt(index), false, threads[1 + (index % (threads.length - 1))]!, `Artifact ${index}`)
  return { threadId: threads[0]!, otherThreadId: threads[1]!, targets }
}

const mainProcess = async () => {
  const [target] = (await fetch(`http://127.0.0.1:${inspectPort}/json`).then((reply) => reply.json())) as Array<{
    webSocketDebuggerUrl: string
  }>
  const ws = new WebSocket(target!.webSocketDebuggerUrl)
  await new Promise((done) => ws.addEventListener("open", done, { once: true }))
  const waiting = new Map<number, (value: unknown) => void>()
  ws.addEventListener("message", (event) => {
    const reply = JSON.parse(event.data.toString())
    waiting.get(reply.id)?.(reply.result?.result?.value)
    waiting.delete(reply.id)
  })
  let next = 1
  const evaluate = <T>(expression: string) =>
    new Promise<T>((done) => {
      waiting.set(next, done as (value: unknown) => void)
      ws.send(JSON.stringify({ id: next++, method: "Runtime.evaluate", params: { expression, returnByValue: true } }))
    })
  await evaluate(`(() => {
    const gaps = globalThis.__gaps = []
    let last = performance.now()
    setInterval(() => { const now = performance.now(); if (now - last > 5) gaps.push([Date.now(), now - last]); last = now }, 1)
  })()`)
  return { evaluate, close: () => ws.close() }
}

// FIXME: another window on the same X display makes Chromium treat this one as hidden and run its frames seconds apart.
const UNTHROTTLED = [
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-background-timer-throttling",
]

const BACK = `[data-slot=button][aria-label="Back to artifacts"]`

const goBack = (way: Way, otherThreadId: string) => `(async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
  const longTasks = []
  const observer = new PerformanceObserver((list) => longTasks.push(...list.getEntries().map(({ duration }) => duration)))
  observer.observe({ type: "longtask" })
  const back = document.querySelector(${JSON.stringify(BACK)})
  if (!back) throw new Error("no open artifact")
  window.__reactCommits.start()
  const start = performance.now()
  ${way === "button" ? "back.click()" : `window.dispatchEvent(new MouseEvent("mouseup", { button: 3, bubbles: true }))`}
  const cards = () => [...document.querySelectorAll("button")].filter((button) => button.classList.contains("group/card"))
  const arrived = () => ${
    way === "button"
      ? `document.querySelector(${JSON.stringify(BACK)}) === null && cards().length > 0`
      : `location.href.includes(${JSON.stringify(otherThreadId)}) || document.querySelector('a[href="/thread/${otherThreadId}"][aria-current]') !== null`
  }
  const settled = () => cards().every((card) => {
    const box = card.getBoundingClientRect()
    if (box.bottom < 0 || box.top > innerHeight) return true
    return card.querySelector(".surface-shimmer") === null && [...card.querySelectorAll("img")].every((image) => image.complete)
  })
  let paint, stable = 0
  while (stable < 2) {
    await frame()
    if (performance.now() - start > 30000) throw new Error("timed out going back")
    if (!arrived()) continue
    paint ??= performance.now() - start
    stable = settled() ? stable + 1 : 0
  }
  const usable = performance.now() - start
  await new Promise((resolve) => setTimeout(resolve, 1000))
  const commits = window.__reactCommits.stop()
  observer.disconnect()
  return { paint, usable, longTaskMs: longTasks.reduce((a, b) => a + b, 0), longestTaskMs: Math.max(0, ...longTasks),
    commits: commits.length, renders: commits.reduce((total, { rendered }) => total + rendered.length, 0),
    cards: cards().length, nodes: document.querySelectorAll("*").length }
})()`

const withApp = async <T>(checkout: string, data: string, trace: string, body: (page: Page) => Promise<T>) => {
  const home = join(data, "home")
  mkdirSync(home, { recursive: true })
  for (const used of [port, inspectPort])
    if (await fetch(`http://127.0.0.1:${used}/json/version`).catch(() => null))
      throw new Error(`port ${used} is already in use, maybe by an app from an interrupted run`)
  const child = launch(checkout, data, port, { HOME: home, HINACODE_TRACE: trace }, [
    `--inspect=${inspectPort}`,
    ...UNTHROTTLED,
  ])
  const interrupted = () => void stop(child).finally(() => process.exit(130))
  process.once("SIGINT", interrupted)
  process.once("SIGTERM", interrupted)
  try {
    const page = await connect(port, Date.now() + 60_000)
    try {
      await page.waitFor(`window.hinacode.rpc("settings.get").then(() => true)`, Date.now() + 60_000)
      return await body(page)
    } finally {
      page.close()
    }
  } finally {
    process.off("SIGINT", interrupted)
    process.off("SIGTERM", interrupted)
    await stop(child)
  }
}

const seed = async (checkout: string, data: string, count: number) => {
  mkdirSync(data, { recursive: true })
  const images = await withApp(checkout, data, "/dev/null", async (page) => {
    await page.evaluate(
      `window.hinacode.rpc("settings.set", { routines: { bindHost: "127.0.0.1", port: ${40000 + port} } }).then(() => null)`,
    )
    return drawPreviews(page)
  })
  writeFileSync(join(data, "targets.json"), JSON.stringify(seedArtifacts(data, count, images)))
}

const run = async (checkout: string, data: string, label: string) => {
  const { threadId, otherThreadId, targets } = JSON.parse(readFileSync(join(data, "targets.json"), "utf8")) as Seeded
  const samples: Array<Sample> = []
  for (let index = 0; index < rounds; index++) {
    const trace = join(data, `trace-${label}-${index}.jsonl`)
    writeFileSync(trace, "")
    await withApp(checkout, data, trace, async (page) => {
      const wait = (expression: string) => page.waitFor(expression, Date.now() + 60_000)
      await page.send("Page.enable")
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: readFileSync(join(here, "react-commits.js"), "utf8"),
      })
      await page.send("Emulation.setDeviceMetricsOverride", {
        width: 1600,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
      })
      const main = await mainProcess()
      const open = async (path: string) => {
        await wait(`document.querySelector('a[href="${path}"]') !== null`)
        await page.evaluate(`document.querySelector('a[href="${path}"]').click()`)
        await wait(`document.querySelector('a[href="${path}"][aria-current]') !== null`)
      }
      const start = async (selected: string | null) => {
        await page.evaluate(`(() => {
          localStorage.setItem("hinacode.location", "/")
          localStorage.setItem("hinacode.selectedArtifacts", ${JSON.stringify(
            JSON.stringify({ state: { selected: selected === null ? {} : { [threadId]: selected } }, version: 0 }),
          )})
        })()`)
        await page.send("Page.reload")
        await wait(`window.__reactCommits !== undefined`)
        await open(`/thread/${threadId}`)
        await wait(`document.querySelector('[role=tab][aria-label="Artifacts"]') !== null`)
        await page.evaluate(`(() => {
          const tab = document.querySelector('[role=tab][aria-label="Artifacts"]')
          if (tab.getAttribute("aria-selected") !== "true") tab.click()
        })()`)
      }
      const shown = async ({ kind }: Target) => {
        await wait(`document.querySelector(${JSON.stringify(BACK)}) !== null`)
        if (kind === "page") await wait(`document.querySelector("iframe") !== null`)
        if (kind === "document") await wait(`document.querySelector(".ProseMirror h1") !== null`)
        if (kind === "sheet" || kind === "whiteboard") await wait(`document.querySelector("canvas") !== null`)
        await sleep(1000)
      }
      const measure = async (target: Target, way: Way, previews: Sample["previews"]) => {
        await main.evaluate("globalThis.__gaps.splice(0), 0")
        const from = Date.now()
        const result = await page.evaluate<InPage>(goBack(way, otherThreadId))
        const gaps = await main.evaluate<Array<[number, number]>>("globalThis.__gaps.splice(0)")
        await sleep(200)
        const rpc: Record<string, number> = {}
        for (const line of readFileSync(trace, "utf8").split("\n").slice(0, -1)) {
          const span = JSON.parse(line) as { name: string; startMs: number }
          if (span.startMs >= from && span.name.startsWith("rpc "))
            rpc[span.name.slice(4)] = (rpc[span.name.slice(4)] ?? 0) + 1
        }
        samples.push({
          ...result,
          target: target.name,
          way,
          previews,
          mainBlockedMs: gaps.reduce((total, [, ms]) => total + ms, 0),
          mainMaxGapMs: Math.max(0, ...gaps.map(([, ms]) => ms)),
          rpc,
        })
      }
      for (const target of targets) {
        await start(target.id)
        await shown(target)
        await measure(target, "button", "expired")
      }
      for (let visit = 0; visit < visits; visit++)
        for (const target of targets) {
          await page.evaluate(
            `[...document.querySelectorAll("button")].find((button) => button.classList.contains("group/card") && button.querySelector('[title="Target ${target.name}"]')).click()`,
          )
          await shown(target)
          await measure(target, "button", "cached")
        }
      for (const target of targets) {
        await start(target.id)
        await shown(target)
        await open(`/thread/${otherThreadId}`)
        await sleep(500)
        await open(`/thread/${threadId}`)
        await shown(target)
        await measure(target, "history", "cached")
      }
      main.close()
    })
  }
  mkdirSync(resultsDir, { recursive: true })
  writeFileSync(join(resultsDir, `${label}-artifact-back.json`), `${JSON.stringify(samples, null, 1)}\n`)
  report(label)
}

const p90 = (values: ReadonlyArray<number>) =>
  values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * 0.9))] ?? 0

const report = (...labels: ReadonlyArray<string>) => {
  const samples = labels.flatMap(
    (label) =>
      JSON.parse(readFileSync(join(resultsDir, `${label}-artifact-back.json`), "utf8")) as ReadonlyArray<Sample>,
  )
  const groups = Map.groupBy(samples, ({ target, way, previews }) =>
    way === "history" ? `${target}, mouse back` : `${target}, previews ${previews}`,
  )
  console.log(`\n${labels.join(", ")}: median / p90\n
| Back from | n | First paint ms | Usable ms | Long tasks ms | Longest task ms | Main blocked ms | Longest main gap ms | Commits | Renders | Cards | DOM nodes | RPC |
| --- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |`)
  for (const [name, group] of groups) {
    const cell = (value: (sample: Sample) => number) =>
      `${round(median(group.map(value)))} / ${round(p90(group.map(value)))}`
    const cells = [
      name,
      group.length,
      cell((s) => s.paint),
      cell((s) => s.usable),
      cell((s) => s.longTaskMs),
      cell((s) => s.longestTaskMs),
      cell((s) => s.mainBlockedMs),
      cell((s) => s.mainMaxGapMs),
      median(group.map((s) => s.commits)),
      median(group.map((s) => s.renders)),
      median(group.map((s) => s.cards)),
      median(group.map((s) => s.nodes)),
      median(group.map((s) => Object.values(s.rpc).reduce((a, b) => a + b, 0))),
    ]
    console.log(`| ${cells.join(" | ")} |`)
  }
}

const isolated = (path: string) => {
  const data = resolve(path)
  if (!data.startsWith("/tmp/kk-"))
    throw new Error("the data dir must start with /tmp/kk- so a real profile is never used")
  return data
}

const [command, ...args] = process.argv.slice(2)
if (command === "seed" && args.length === 3) await seed(resolve(args[0]!), isolated(args[1]!), Number(args[2]))
else if (command === "run" && args.length === 3) await run(resolve(args[0]!), isolated(args[1]!), args[2]!)
else if (command === "report" && args.length > 0) report(...args)
else {
  console.error(
    "usage: artifact-back.ts seed <checkout> <data-dir> <count>\n       artifact-back.ts run <checkout> <data-dir> <label>\n       artifact-back.ts report <label...>",
  )
  process.exit(2)
}

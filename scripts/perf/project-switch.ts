#!/usr/bin/env node
import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { median, round, sleep } from "./app.ts"
import {
  dropPageCache,
  isolated,
  mainProcess,
  p90,
  port,
  profileWriter,
  spansSince,
  text,
  withApp,
  words,
} from "./switch-app.ts"

type Kind = "project" | "folder"
type Target = { kind: Kind; threadId: string; title: string; messages: number; kb: number }
type Shape = { archivedMb: number; chats: ReadonlyArray<number>; folders: ReadonlyArray<number> }
type Sample = {
  kind: Kind
  warm: boolean
  stallMs: number
  paintMs: number
  usableMs: number
  mainBlockedMs: number
  mainMaxGapMs: number
  longTaskMs: number
  commits: number
  renders: number
  rpc: Record<string, number>
  queries: number
  queryMs: number
}

const here = dirname(fileURLToPath(import.meta.url))
const resultsDir = join(here, "..", "..", ".context", "perf")
const rounds = Number(process.env["ROUNDS"] ?? 5)
const FULL: Shape = {
  archivedMb: Number(process.env["ARCHIVED_MB"] ?? 1100),
  chats: [0.8, 1, 1.3, 1.5, 1.7],
  folders: [0.1, 0.3, 0.6, 0.6, 2, 4, 8, 12],
}

const assistantParts = (bytes: number, salt: number) =>
  JSON.stringify([
    ...Array.from({ length: Math.max(1, Math.round(bytes / 6000)) }, (_, call) => ({
      type: "tool_call",
      callId: `toolu_${randomUUID()}`,
      name: "Bash",
      input: { command: `rg -n ${words[(salt + call) % words.length]} src` },
      status: "done",
      output: text(Math.min(bytes, 5800), salt + call),
    })),
    { type: "text", text: `## Step ${salt}\n\n${text(500, salt)}\n\n- \`one.ts\`\n- \`two.ts\`` },
  ])

const seedProfile = (data: string, shape: Shape): ReadonlyArray<Target> => {
  const { addThread, addProject, finish } = profileWriter(data, assistantParts)
  const targets: Array<Target> = []
  shape.chats.forEach((mb, index) => {
    const title = `Project ${index}`
    const threadId = addThread(addProject(title, "bot"), title, "idle", mb, 45 + index * 17, true)
    targets.push({ kind: "project", threadId, title, messages: (45 + index * 17) * 2, kb: Math.round(mb * 1000) })
  })
  const folders = shape.folders.map((mb, index) => {
    const projectId = addProject(`folder-${index}`, "folder")
    const title = `Folder thread ${index}`
    const turns = Math.min(145, Math.max(4, Math.round(mb * 20)))
    const threadId = addThread(projectId, title, "idle", mb, turns, false)
    targets.push({ kind: "folder", threadId, title, messages: turns * 2, kb: Math.round(mb * 1000) })
    return projectId
  })
  const archivedThreads = Math.round(shape.archivedMb * 0.7)
  for (let i = 0; i < archivedThreads; i++)
    addThread(folders[i % folders.length]!, `Archived ${i}`, "archived", shape.archivedMb / archivedThreads, 8, false)
  finish()
  return targets
}

const switchTo = (target: Target, at: number) => `(async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
  const row = ${
    target.kind === "project"
      ? `[...document.querySelectorAll("[data-current] > button")].find((button) => button.textContent.includes(${JSON.stringify(target.title)}))`
      : `document.querySelector('a[href="/thread/${target.threadId}"]')`
  }
  if (!row) throw new Error("no sidebar row for ${target.title}")
  const longTasks = []
  const observer = new PerformanceObserver((list) => longTasks.push(...list.getEntries().map(({ duration }) => duration)))
  observer.observe({ type: "longtask" })
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, ${at} - Date.now())))
  window.__reactCommits.start()
  const start = performance.now()
  row.click()
  let paint, last = -1, stable = 0
  while (stable < 2) {
    await frame()
    if (performance.now() - start > 30000) throw new Error("timed out opening ${target.title}")
    if (document.querySelector("main h1")?.textContent !== ${JSON.stringify(target.title)}) continue
    paint ??= performance.now() - start
    const articles = document.querySelectorAll("main article")
    const shown = articles.length > 0 && articles[articles.length - 1].checkVisibility({ opacityProperty: true })
    stable = shown && articles.length === last ? stable + 1 : 0
    last = articles.length
  }
  const usable = performance.now() - start
  await new Promise((resolve) => setTimeout(resolve, 400))
  const commits = window.__reactCommits.stop()
  observer.disconnect()
  return { paint, usable, longTaskMs: longTasks.reduce((a, b) => a + b, 0), commits: commits.length,
    renders: commits.reduce((total, { rendered }) => total + rendered.length, 0) }
})()`

const seed = async (checkout: string, data: string) => {
  mkdirSync(data, { recursive: true })
  await withApp(checkout, data, "/dev/null", (page) =>
    page.evaluate(
      `window.hinacode.rpc("settings.set", { routines: { bindHost: "127.0.0.1", port: ${40000 + port} } }).then(() => null)`,
    ),
  )
  writeFileSync(join(data, "targets.json"), JSON.stringify(seedProfile(data, FULL)))
}

const run = async (checkout: string, data: string, label: string, stalls: ReadonlyArray<number>) => {
  const targets = JSON.parse(readFileSync(join(data, "targets.json"), "utf8")) as ReadonlyArray<Target>
  const samples: Array<Sample> = []
  for (let index = 0; index < rounds; index++) {
    const trace = join(data, `trace-${label}-${index}.jsonl`)
    writeFileSync(trace, "")
    dropPageCache(data)
    await withApp(checkout, data, trace, async (page) => {
      await page.send("Page.enable")
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: readFileSync(join(here, "react-commits.js"), "utf8"),
      })
      await page.evaluate(`localStorage.setItem("hinacode.location", "/")`)
      await page.send("Emulation.setDeviceMetricsOverride", {
        width: 1600,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
      })
      await page.send("Page.reload")
      await page.waitFor(
        `window.__reactCommits && document.querySelector('[data-current] > button') !== null`,
        Date.now() + 60_000,
      )
      await sleep(3000)
      const main = await mainProcess()
      const visit = async (target: Target, warm: boolean, stallMs: number) => {
        const from = Date.now() + 250
        if (stallMs > 0)
          await main.evaluate(
            `setTimeout(() => { const end = performance.now() + ${stallMs}; while (performance.now() < end); }, ${from} - Date.now()), 0`,
          )
        const result = await page.evaluate<{
          paint: number
          usable: number
          longTaskMs: number
          commits: number
          renders: number
        }>(switchTo(target, from + 20))
        const gaps = (await main.evaluate<Array<[number, number]>>("globalThis.__gaps.splice(0)")).filter(
          ([at]) => at >= from,
        )
        await sleep(200)
        const { rpc, queries, queryMs } = spansSince(trace, from)
        samples.push({
          kind: target.kind,
          warm,
          stallMs,
          paintMs: round(result.paint),
          usableMs: round(result.usable),
          mainBlockedMs: round(gaps.reduce((total, [, ms]) => total + ms, 0)),
          mainMaxGapMs: round(Math.max(0, ...gaps.map(([, ms]) => ms))),
          longTaskMs: round(result.longTaskMs),
          commits: result.commits,
          renders: result.renders,
          rpc,
          queries,
          queryMs: round(queryMs),
        })
      }
      for (const kind of ["project", "folder"] as const) {
        const own = targets.filter((target) => target.kind === kind)
        for (const warm of [false, true]) for (const target of own) await visit(target, warm, 0)
        for (const stallMs of stalls) for (const target of own) await visit(target, true, stallMs)
      }
      const ofKind = (kind: Kind) => targets.filter((target) => target.kind === kind)
      for (const stallMs of stalls) {
        for (const target of ofKind("project")) await visit(target, false, stallMs)
        for (const target of ofKind("folder")) await page.evaluate(switchTo(target, 0))
      }
      main.close()
    })
  }
  mkdirSync(resultsDir, { recursive: true })
  writeFileSync(join(resultsDir, `${label}-project-switch.json`), `${JSON.stringify(samples, null, 1)}\n`)
  report(label)
}

const report = (label: string) => {
  const samples = JSON.parse(
    readFileSync(join(resultsDir, `${label}-project-switch.json`), "utf8"),
  ) as ReadonlyArray<Sample>
  const groups = Map.groupBy(
    samples,
    ({ kind, warm, stallMs }) => `${kind} ${warm ? "warm" : "cold"}${stallMs > 0 ? `, ${stallMs} ms stall` : ""}`,
  )
  console.log(`\n${label}: median / p90\n
| Switch | n | First paint ms | Usable ms | Main blocked ms | Longest gap ms | Long tasks ms | Commits | Renders | RPC | SQL |
| --- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |`)
  for (const [name, group] of groups) {
    const cell = (value: (sample: Sample) => number) =>
      `${round(median(group.map(value)))} / ${round(p90(group.map(value)))}`
    const cells = [
      name,
      group.length,
      cell((s) => s.paintMs),
      cell((s) => s.usableMs),
      cell((s) => s.mainBlockedMs),
      cell((s) => s.mainMaxGapMs),
      cell((s) => s.longTaskMs),
      median(group.map((s) => s.commits)),
      median(group.map((s) => s.renders)),
      median(group.map((s) => Object.values(s.rpc).reduce((a, b) => a + b, 0))),
      median(group.map((s) => s.queries)),
    ]
    console.log(`| ${cells.join(" | ")} |`)
  }
}

const [command, ...args] = process.argv.slice(2)
if (command === "seed" && args.length === 2) await seed(resolve(args[0]!), isolated(args[1]!))
else if (command === "run" && args.length >= 3)
  await run(
    resolve(args[0]!),
    isolated(args[1]!),
    args[2]!,
    (process.env["STALLS"] ?? "").split(",").filter(Boolean).map(Number),
  )
else if (command === "report" && args.length === 1) report(args[0]!)
else {
  console.error(
    "usage: project-switch.ts seed <checkout> <data-dir>\n       project-switch.ts run <checkout> <data-dir> <label>\n       project-switch.ts report <label>",
  )
  process.exit(2)
}

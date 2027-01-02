#!/usr/bin/env node
import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { median, type Page, round, sleep } from "./app.ts"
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
} from "./switch-app.ts"

type Size = "short" | "medium" | "long" | "huge"
type Tab = {
  id: string
  kind: "thread" | "project" | "page"
  size: Size | "page"
  heading: string | null
  threadId?: string
}
type Panel = "closed" | "details" | "files" | "changes" | "artifacts" | "terminal"
type Input = "mouse" | "key" | "dom"
type Cache = "first" | "evicted" | "recent"
type Scenario = {
  name: string
  tabs: ReadonlyArray<Tab>
  panel: Panel
  input: Input
  stallMs?: number
  streaming?: boolean
  passes: ReadonlyArray<Cache | null>
}
type Timing = { active: number; paint: number; usable: number; longTasks: Array<number>; longestFrame: number }
type Sample = Timing & {
  scenario: string
  tab: string
  cache: Cache
  layouts: number
  styles: number
  layoutMs: number
  styleMs: number
  cpuMs: number
  scriptMs: number
  commits: number
  renders: number
  mounts: number
  top: ReadonlyArray<[string, number]>
  rpc: Record<string, number>
  queries: number
  mainBlockedMs: number
}

type Profile = { tabs: ReadonlyArray<Tab>; streaming: string }

const here = dirname(fileURLToPath(import.meta.url))
const resultsDir = join(here, "..", "..", ".context", "perf")
const rounds = Number(process.env["ROUNDS"] ?? 3)
const throttle = Number(process.env["CPU_THROTTLE"] ?? 1)
const only = process.env["ONLY"]
const profiled = process.env["PROFILE"] === "1"
const archivedMb = Number(process.env["ARCHIVED_MB"] ?? 1100)

const SIZES: ReadonlyArray<{ size: Size; count: number; turns: number; mb: number }> = [
  { size: "short", count: 5, turns: 4, mb: 0.6 },
  { size: "medium", count: 5, turns: 20, mb: 1.2 },
  { size: "long", count: 5, turns: 85, mb: 4.4 },
  { size: "huge", count: 1, turns: 145, mb: 11 },
]

const code = (salt: number, count: number) => Array.from({ length: count }, (_, i) => `\`file-${salt}-${i}.ts\``)

const reply = (salt: number) => `## Step ${salt}

${text(260, salt)} ${code(salt, 6).join(" and ")}. 目前的結果顯示切換分頁時會重新掛載整個畫面。

| Check | Before | After | Source |
| --- | --: | --: | --- |
${Array.from({ length: 6 }, (_, i) => `| \`check-${i}\` | ${i * 7 + salt} ms | ${i * 3} ms | [run ${i}](https://example.com/run/${salt}/${i}) |`).join("\n")}

${Array.from({ length: 9 }, (_, i) => `- **Item ${i}** ${text(70, salt + i)} \`value-${i}\``).join("\n")}
${salt % 3 === 0 ? `\n\`\`\`ts\n${Array.from({ length: 14 }, (_, i) => `export const step${i} = (value: string) => value.split("\\n").map((line) => line.trim())[${i}]`).join("\n")}\n\`\`\`\n` : ""}
${text(320, salt + 3)}`

const assistantParts = (bytes: number, turn: number) =>
  JSON.stringify([
    ...Array.from({ length: Math.max(1, Math.round(bytes / 6000)) }, (_, call) => ({
      type: "tool_call",
      callId: `toolu_${randomUUID()}`,
      name: "Bash",
      input: { command: `rg -n step src/${call} | head -40` },
      output: text(5400, call),
      status: "done",
    })),
    { type: "text", text: reply(turn) },
  ])

const seed = async (checkout: string, data: string) => {
  mkdirSync(data, { recursive: true })
  await withApp(checkout, data, "/dev/null", (page) =>
    page.evaluate(
      `window.hinacode.rpc("settings.set", { routines: { bindHost: "127.0.0.1", port: ${40000 + port} } }).then(() => null)`,
    ),
  )
  const { addProject, addThread, finish } = profileWriter(data, assistantParts)
  const folders = Array.from({ length: 6 }, (_, index) => addProject(`folder-${index}`, "folder"))
  const threads = SIZES.flatMap(({ size, count, turns, mb }) =>
    Array.from({ length: count }, (_, index): Tab => {
      const heading = `Tab ${size} ${index}`
      const threadId = addThread(folders[index % folders.length]!, heading, "idle", mb, turns, false)
      return { id: `thread:${threadId}`, kind: "thread", size, heading, threadId }
    }),
  )
  const streaming = addThread(folders[0]!, "Streaming", "idle", 0.6, 4, false)
  const chat = addThread(addProject("Project 0", "bot"), "Project 0", "idle", 1, 45, true)
  for (let i = 0; i < 180; i++) addThread(folders[i % folders.length]!, `Sidebar ${i}`, "idle", 0.02, 2, false)
  const archived = Math.round(archivedMb * 0.7)
  for (let i = 0; i < archived; i++)
    addThread(folders[i % folders.length]!, `Archived ${i}`, "archived", archivedMb / archived, 8, false)
  finish()
  const tabs: ReadonlyArray<Tab> = [
    ...threads,
    { id: `thread:${chat}`, kind: "project", size: "medium", heading: "Project 0", threadId: chat },
    ...["home", "pull-requests", "projects"].map((id): Tab => ({ id, kind: "page", size: "page", heading: null })),
  ]
  await withApp(checkout, data, "/dev/null", (page) =>
    page.evaluate(`(async () => {
      const rpc = async (method, payload) => {
        const reply = await window.hinacode.rpc(method, payload)
        if (reply.error) throw new Error(method + ": " + JSON.stringify(reply.error))
        return reply.result
      }
      for (const threadId of ${JSON.stringify(threads.slice(0, 8).map((tab) => tab.threadId))})
        for (let i = 0; i < 4; i++) {
          const { id } = await rpc("artifacts.createDocument", { threadId, title: "Report " + i })
          const { revision } = await rpc("artifacts.readDocument", { id })
          await rpc("artifacts.saveDocument", { id, baseRevision: revision, markdown: ${JSON.stringify(reply(3))} })
        }
      return null
    })()`),
  )
  writeFileSync(join(data, "tabs.json"), JSON.stringify({ tabs, streaming } satisfies Profile))
}

const readProfile = (data: string) => JSON.parse(readFileSync(join(data, "tabs.json"), "utf8")) as Profile

const watch = (tab: Tab, at: number | null) => `(async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
  const selected = () =>
    document.querySelector(${JSON.stringify(`[data-workspace-tab-id="${tab.id}"] [role=tab]`)})?.getAttribute("aria-selected") === "true"
  const longTasks = [], frames = []
  const tasks = new PerformanceObserver((list) => longTasks.push(...list.getEntries()))
  tasks.observe({ type: "longtask" })
  const loaf = new PerformanceObserver((list) => frames.push(...list.getEntries()))
  loaf.observe({ type: "long-animation-frame" })
  window.__reactCommits.start()
  let start
  const begun = new Promise((resolve) => {
    const seen = (event) => {
      if (event.key === "Control") return
      window.removeEventListener("pointerdown", seen, true)
      window.removeEventListener("keydown", seen, true)
      resolve(event.timeStamp)
    }
    window.addEventListener("pointerdown", seen, true)
    window.addEventListener("keydown", seen, true)
  })
  window.__armed = true
  if (${at} === null) start = await begun
  else {
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, ${at} - Date.now())))
    start = performance.now()
    document.querySelector(${JSON.stringify(`[data-workspace-tab-id="${tab.id}"] [role=tab]`)}).click()
  }
  let active, paint, last = -1, stable = 0
  while (stable < 2) {
    await frame()
    if (performance.now() - start > 30000) throw new Error("timed out opening ${tab.id}")
    if (active === undefined && selected()) active = performance.now() - start
    if (active === undefined) continue
    if (${tab.heading !== null} && document.querySelector("main h1")?.textContent !== ${JSON.stringify(tab.heading)}) continue
    paint ??= performance.now() - start
    const content = document.querySelectorAll(${JSON.stringify(tab.kind === "page" ? "main *" : "main article")})
    const shown = content.length > 0 && content[content.length - 1].checkVisibility({ opacityProperty: ${tab.kind !== "page"} })
    stable = (shown || ${tab.kind === "page"}) && content.length === last ? stable + 1 : 0
    last = content.length
  }
  const usable = performance.now() - start
  await new Promise((resolve) => setTimeout(resolve, 500))
  tasks.disconnect()
  loaf.disconnect()
  window.__armed = false
  const commits = window.__reactCommits.stop()
  const names = {}
  for (const { rendered } of commits) for (const name of rendered) names[name] = (names[name] ?? 0) + 1
  const own = (entry) => entry.startTime + entry.duration >= start
  return {
    active, paint, usable,
    longTasks: longTasks.filter(own).map(({ duration }) => duration),
    longestFrame: Math.max(0, ...frames.filter(own).map(({ duration }) => duration)),
    commits: commits.length,
    renders: commits.reduce((total, { rendered }) => total + rendered.length, 0),
    mounts: commits.reduce((total, { rendered }) => total + rendered.filter((name) => name.endsWith("(mount)")).length, 0),
    top: Object.entries(names).toSorted((a, b) => b[1] - a[1]).slice(0, 25),
  }
})()`

const metricsOf = async (page: Page) => {
  const { metrics } = await page.send<{ metrics: Array<{ name: string; value: number }> }>("Performance.getMetrics")
  return Object.fromEntries(metrics.map(({ name, value }) => [name, value]))
}

const press = async (page: Page, tab: Tab, input: "mouse" | "key", position: number) => {
  if (input === "key") {
    const key = { key: String(position + 1), code: `Digit${position + 1}`, windowsVirtualKeyCode: 49 + position }
    await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", modifiers: 2, ...key })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", modifiers: 2, ...key })
    return
  }
  const { x, y } = await page.evaluate<{ x: number; y: number }>(`(async () => {
    const tab = document.querySelector(${JSON.stringify(`[data-workspace-tab-id="${tab.id}"] [role=tab]`)})
    tab.scrollIntoView({ inline: "nearest" })
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const { left, top, height } = tab.getBoundingClientRect()
    return { x: left + 24, y: top + height / 2 }
  })()`)
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
  await sleep(60)
  const button = { x, y, button: "left", clickCount: 1 }
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", buttons: 1, ...button })
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", buttons: 0, ...button })
}

const preparePanel = async (page: Page, panel: Panel, tabs: ReadonlyArray<Tab>) => {
  const click = (label: string) =>
    page.evaluate(`document.querySelector('[aria-label="${label}"]')?.click()`).then(() => sleep(1500))
  if (panel === "closed") await click("Hide thread details")
  if (panel !== "terminal") return
  await click("Hide thread details")
  for (const tab of tabs) {
    await page.evaluate(`document.querySelector('[data-workspace-tab-id="${tab.id}"] [role=tab]').click()`)
    await page.waitFor(
      `document.querySelector("main h1")?.textContent === ${JSON.stringify(tab.heading)}`,
      Date.now() + 10_000,
    )
    await page.evaluate(`document.querySelector('[aria-label="Show terminal"]').click()`)
    await page.waitFor(`document.querySelector("main .terminal-screen") !== null`, Date.now() + 10_000)
    await sleep(500)
  }
}

const scenarios = (tabs: ReadonlyArray<Tab>): ReadonlyArray<Scenario> => {
  const some = (size: Size, count: number) =>
    tabs.filter((tab) => tab.size === size && tab.kind === "thread").slice(0, count)
  const three = [...some("short", 1), ...some("medium", 1), ...some("long", 1)]
  const six = [...some("short", 2), ...some("medium", 2), ...some("long", 2)]
  const warm: Scenario["passes"] = [null, "recent", "recent"]
  const each = { panel: "closed", input: "mouse", passes: warm } as const
  return [
    { ...each, name: "3 tabs", tabs: three, passes: ["first", "recent", "recent"] },
    { ...each, name: "20 tabs", tabs, passes: ["first", "evicted"] },
    { ...each, name: "20 tabs, 6 in use", tabs: six },
    ...(["details", "files", "changes", "artifacts", "terminal"] as const).map((panel) => ({
      ...each,
      name: `panel ${panel}`,
      tabs: six,
      panel,
    })),
    { ...each, name: "long session", tabs: six, passes: Array.from({ length: 30 }, () => "recent" as const) },
    { ...each, name: "another thread streams", tabs: six, streaming: true },
    { ...each, name: "keyboard", tabs: six, input: "key" },
    { ...each, name: "1 s stall, recent", tabs: six, input: "dom", stallMs: 1000, passes: [null, "recent"] },
    { ...each, name: "1 s stall, evicted", tabs, input: "dom", stallMs: 1000, passes: [null, "evicted"] },
    { ...each, name: "1 s stall, real mouse", tabs: three, stallMs: 1000, passes: [null, "recent"] },
  ]
}

const runScenario = async (checkout: string, data: string, scenario: Scenario, all: ReadonlyArray<Tab>) => {
  const samples: Array<Sample> = []
  const trace = join(data, "trace.jsonl")
  writeFileSync(trace, "")
  dropPageCache(data)
  const others = all.filter((tab) => !scenario.tabs.includes(tab))
  const open = [...scenario.tabs, ...(scenario.name.startsWith("3 tabs") ? [] : others)]
  await withApp(
    checkout,
    data,
    trace,
    async (page) => {
      await page.send("Page.enable")
      await page.send("Performance.enable")
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: readFileSync(join(here, "react-commits.js"), "utf8"),
      })
      const { panel } = scenario
      const views = Object.fromEntries(
        all.flatMap((tab) =>
          tab.kind === "thread" ? [[tab.threadId, panel === "closed" || panel === "terminal" ? "details" : panel]] : [],
        ),
      )
      const launched = scenario.tabs.findLast((tab) => tab.threadId)!
      const stored = {
        tabs: open.map(({ id, kind, threadId }) => ({
          id,
          kind: kind === "page" ? id : "thread",
          threadId,
          pinned: false,
        })),
        activeId: launched.id,
        closed: [],
        splitThreadId: null,
      }
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `localStorage.setItem("hinacode.location", ${JSON.stringify(`/thread/${launched.threadId}`)})
          localStorage.setItem("hinacode.workspaceTabs", ${JSON.stringify(JSON.stringify({ state: stored, version: 1 }))})
          localStorage.setItem("hinacode.sidePanelViews", ${JSON.stringify(JSON.stringify({ state: { sidePanelViews: views }, version: 0 }))})`,
      })
      await page.send("Emulation.setDeviceMetricsOverride", {
        width: 1900,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
      })
      await page.send("Page.reload")
      await page.waitFor(
        `window.__reactCommits && document.querySelector("main article") !== null`,
        Date.now() + 60_000,
      )
      await sleep(3000)
      await preparePanel(page, panel, scenario.tabs)
      const main = await mainProcess()
      if (scenario.streaming) {
        const { streaming: target } = readProfile(data)
        await page.evaluate(
          `window.hinacode.rpc("threads.send", { threadId: "${target}", prompt: "go" }).then(() => null)`,
        )
        await sleep(2000)
      }
      await page.send("Emulation.setCPUThrottlingRate", { rate: throttle })
      if (profiled) {
        await page.send("Profiler.enable")
        await page.send("Profiler.setSamplingInterval", { interval: 200 })
        await page.send("Profiler.start")
      }
      for (const cache of scenario.passes)
        for (const [position, tab] of scenario.tabs.entries()) {
          const before = await metricsOf(page)
          const from = Date.now() + (scenario.stallMs ? 350 : 0)
          if (scenario.stallMs)
            await main.evaluate(
              `setTimeout(() => { const end = performance.now() + ${scenario.stallMs}; while (performance.now() < end); }, ${from} - Date.now()), 0`,
            )
          await page.waitFor("!window.__armed", Date.now() + 5000)
          const watching = page.evaluate<Timing & Pick<Sample, "commits" | "renders" | "mounts" | "top">>(
            watch(tab, scenario.input === "dom" ? from + 20 : null),
          )
          if (scenario.input !== "dom") {
            await page.waitFor("window.__armed", Date.now() + 5000)
            if (scenario.input === "mouse" || position < 8) await press(page, tab, scenario.input, position)
          }
          const timing = await watching
          const after = await metricsOf(page)
          const gaps = (await main.evaluate<Array<[number, number]>>("globalThis.__gaps.splice(0)")).filter(
            ([at]) => at >= from,
          )
          if (cache === null || (cache === "first" && tab === launched)) continue
          const spans = spansSince(trace, from)
          const delta = (name: string) => after[name]! - before[name]!
          samples.push({
            ...timing,
            scenario: scenario.name,
            tab: tab.kind === "thread" ? tab.size : tab.kind === "project" ? "project" : tab.id,
            cache,
            layouts: delta("LayoutCount"),
            styles: delta("RecalcStyleCount"),
            layoutMs: round(delta("LayoutDuration") * 1000),
            styleMs: round(delta("RecalcStyleDuration") * 1000),
            scriptMs: round(delta("ScriptDuration") * 1000),
            cpuMs: round(delta("ThreadTime") * 1000),
            rpc: spans.rpc,
            queries: spans.queries,
            mainBlockedMs: round(gaps.reduce((total, [, ms]) => total + ms, 0)),
          })
        }
      if (profiled) {
        const { profile } = await page.send<{ profile: object }>("Profiler.stop")
        writeFileSync(join(resultsDir, `${scenario.name.replaceAll(/\W+/g, "-")}.cpuprofile`), JSON.stringify(profile))
      }
      main.close()
    },
    scenario.streaming ? { HINACODE_MOCK_AGENTS: "long-turn" } : {},
  )
  return samples
}

const run = async (checkout: string, data: string, label: string) => {
  const { tabs } = readProfile(data)
  const samples: Array<Sample> = []
  for (let round = 0; round < rounds; round++)
    for (const scenario of scenarios(tabs)) {
      if (only && !new RegExp(only).test(scenario.name)) continue
      samples.push(...(await runScenario(checkout, data, scenario, tabs)))
      console.error(`${label} ${round + 1}/${rounds} ${scenario.name}`)
      writeFileSync(join(resultsDir, `${label}-tab-switch.json`), `${JSON.stringify(samples, null, 1)}\n`)
    }
  report(label)
}

type Step = { name: string; act: string | { key: string; code: string; vk: number }; paint: string; usable: string }

const others = async (checkout: string, data: string, label: string) => {
  const { tabs } = readProfile(data)
  const pair = [tabs.find(({ size }) => size === "medium")!, tabs.find(({ size }) => size === "long")!] as const
  const heading = (tab: Tab) => `document.querySelector("main h1")?.textContent === ${JSON.stringify(tab.heading)}`
  const transcript = `[...document.querySelectorAll("main article")].at(-1)?.checkVisibility({ opacityProperty: true }) === true`
  const click = (selector: string) => `document.querySelector(${JSON.stringify(selector)}).click()`
  const row = (tab: Tab) => click(`nav[data-workspace-pane=sidebar] a[href="/thread/${tab.threadId}"]`)
  const view = (name: string) => `[data-side-panel] [role=tab][aria-label="${name}"]`
  const chosen = (name: string) => `document.querySelector(${JSON.stringify(view(name))})?.ariaSelected === "true"`
  const leave = `Array.from(document.querySelectorAll("nav button")).find((button) => button.textContent === "Back to threads")`
  const settings = `${leave}?.checkVisibility() === true`
  const palette = `document.querySelector('[role=dialog][aria-label="Command palette"]') !== null`
  const open = `document.querySelector('[aria-label="Hide thread details"]') !== null`
  const always = "true"
  const steps: ReadonlyArray<Step> = [
    { name: "sidebar thread", act: row(pair[1]), paint: heading(pair[1]), usable: transcript },
    { name: "back", act: { key: "[", code: "BracketLeft", vk: 219 }, paint: heading(pair[0]), usable: transcript },
    { name: "forward", act: { key: "]", code: "BracketRight", vk: 221 }, paint: heading(pair[1]), usable: transcript },
    ...["Files", "Changes", "Artifacts", "Details"].map((name) => ({
      name: `side panel tab ${name}`,
      act: click(view(name)),
      paint: chosen(name),
      usable: always,
    })),
    { name: "close side panel", act: click('[aria-label="Hide thread details"]'), paint: `!(${open})`, usable: always },
    { name: "open side panel", act: click('[aria-label="Show thread details"]'), paint: open, usable: always },
    { name: "open settings", act: click('a[aria-label="Settings"]'), paint: settings, usable: always },
    {
      name: "settings back",
      act: `${leave}.click()`,
      paint: `!(${settings}) && ${heading(pair[1])}`,
      usable: transcript,
    },
    { name: "open palette", act: { key: "p", code: "KeyP", vk: 80 }, paint: palette, usable: always },
    { name: "close palette", act: { key: "Escape", code: "Escape", vk: 27 }, paint: `!(${palette})`, usable: always },
  ]
  const samples: Array<{ name: string; paint: number; usable: number; longTasks: number }> = []
  await withApp(checkout, data, "/dev/null", async (page) => {
    await page.send("Page.enable")
    await page.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `localStorage.setItem("hinacode.location", "/thread/${pair[0].threadId}")`,
    })
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: 1900,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await page.send("Page.reload")
    await page.waitFor(`document.querySelector("main article") !== null`, Date.now() + 60_000)
    await sleep(3000)
    await page.send("Emulation.setCPUThrottlingRate", { rate: throttle })
    for (let pass = 0; pass <= rounds; pass++) {
      for (const { name, act, paint, usable } of steps) {
        const watching = page.evaluate<{ paint: number; usable: number; longTasks: number }>(`(async () => {
          const tasks = []
          const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries()))
          observer.observe({ type: "longtask" })
          const pressed = new Promise((resolve) => window.addEventListener("keydown", function seen(event) {
            if (event.key === "Control") return
            window.removeEventListener("keydown", seen, true)
            resolve(event.timeStamp)
          }, true))
          window.__armed = true
          const start = ${typeof act === "string" ? "performance.now()" : "await pressed"}
          ${typeof act === "string" ? act : ""}
          const until = async (done) => {
            do {
              await new Promise((resolve) => requestAnimationFrame(resolve))
              if (performance.now() - start > 10000) throw new Error(${JSON.stringify(`timed out: ${name}`)})
            } while (!done())
            return performance.now() - start
          }
          const paint = await until(() => ${paint})
          const usable = ${usable === always ? "paint" : `(${usable}) ? paint : await until(() => ${usable})`}
          await new Promise((resolve) => setTimeout(resolve, 700))
          observer.disconnect()
          window.__armed = false
          return { paint, usable, longTasks: tasks.reduce((total, { duration }) => total + duration, 0) }
        })()`)
        if (typeof act !== "string") {
          await page.waitFor("window.__armed", Date.now() + 5000)
          const event = {
            modifiers: act.key === "Escape" ? 0 : 2,
            key: act.key,
            code: act.code,
            windowsVirtualKeyCode: act.vk,
          }
          await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event })
          await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...event })
        }
        samples.push({ name: pass === 0 ? `${name}, first time` : name, ...(await watching) })
      }
      await page.evaluate(row(pair[0]))
      await page.waitFor(heading(pair[0]), Date.now() + 10_000)
      await sleep(800)
    }
  })
  writeFileSync(join(resultsDir, `${label}-other-switches.json`), `${JSON.stringify(samples, null, 1)}\n`)
  console.log(`\n${label}: median / p90\n
| Switch | n | First paint ms | Usable ms | Long tasks ms |
| --- | --: | --: | --: | --: |`)
  for (const [name, group] of Map.groupBy(samples, (sample) => sample.name)) {
    const cell = (value: "paint" | "usable" | "longTasks") => {
      const values = group.map((sample) => sample[value])
      return `${round(median(values))} / ${round(p90(values))}`
    }
    console.log(`| ${name} | ${group.length} | ${cell("paint")} | ${cell("usable")} | ${cell("longTasks")} |`)
  }
}

const report = (label: string) => {
  const samples = JSON.parse(
    readFileSync(join(resultsDir, `${label}-tab-switch.json`), "utf8"),
  ) as ReadonlyArray<Sample>
  const groups = Map.groupBy(samples, ({ scenario, cache, tab }) => `${scenario} | ${cache} | ${tab}`)
  console.log(`\n${label}: median / p90\n
| Scenario | Cache | Tab | n | Tab active ms | First paint ms | Usable ms | Longest frame ms | Long tasks ms | Main thread CPU ms | Script ms | Style ms | Layout ms | Commits | Renders | Mounts | RPC | Main blocked ms |
| --- | --- | --- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |`)
  for (const [name, group] of groups) {
    const cell = (value: (sample: Sample) => number) =>
      `${round(median(group.map(value)))} / ${round(p90(group.map(value)))}`
    const cells = [
      name,
      group.length,
      cell((s) => s.active),
      cell((s) => s.paint),
      cell((s) => s.usable),
      cell((s) => s.longestFrame),
      cell((s) => s.longTasks.reduce((a, b) => a + b, 0)),
      cell((s) => s.cpuMs),
      round(median(group.map((s) => s.scriptMs))),
      cell((s) => s.styleMs),
      round(median(group.map((s) => s.layoutMs))),
      median(group.map((s) => s.commits)),
      median(group.map((s) => s.renders)),
      median(group.map((s) => s.mounts)),
      median(group.map((s) => Object.values(s.rpc).reduce((a, b) => a + b, 0))),
      cell((s) => s.mainBlockedMs),
    ]
    console.log(`| ${cells.join(" | ")} |`)
  }
}

mkdirSync(resultsDir, { recursive: true })
const [command, ...args] = process.argv.slice(2)
if (command === "seed" && args.length === 2) await seed(resolve(args[0]!), isolated(args[1]!))
else if (command === "run" && args.length === 3) await run(resolve(args[0]!), isolated(args[1]!), args[2]!)
else if (command === "others" && args.length === 3) await others(resolve(args[0]!), isolated(args[1]!), args[2]!)
else if (command === "report" && args.length === 1) report(args[0]!)
else {
  console.error(
    "usage: tab-switch.ts seed <checkout> <data-dir>\n       tab-switch.ts run <checkout> <data-dir> <label>\n       tab-switch.ts others <checkout> <data-dir> <label>\n       tab-switch.ts report <label>",
  )
  process.exit(2)
}

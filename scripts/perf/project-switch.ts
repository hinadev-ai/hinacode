#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { WebSocket } from "ws"
import { connect, launch, median, type Page, round, sleep, stop } from "./app.ts"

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
const port = Number(process.env["PORT"] ?? 9297)
const inspectPort = Number(process.env["INSPECT_PORT"] ?? port + 1000)
const rounds = Number(process.env["ROUNDS"] ?? 5)
const FULL: Shape = {
  archivedMb: Number(process.env["ARCHIVED_MB"] ?? 1100),
  chats: [0.8, 1, 1.3, 1.5, 1.7],
  folders: [0.1, 0.3, 0.6, 0.6, 2, 4, 8, 12],
}

const WORDS = "render scroll thread worktree sqlite electron renderer process memory list markdown diff patch commit"
const words = WORDS.split(" ")
const text = (bytes: number, salt: number) => {
  let out = ""
  for (let i = salt; out.length < bytes; i++)
    out += `${words[(i * 7 + salt) % words.length]} ${i % 12 === 0 ? "\n" : ""}`
  return out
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
  const db = new DatabaseSync(join(data, "hinacode.sqlite"))
  const now = Date.now()
  const iso = (ago: number) => new Date(now - ago).toISOString()
  const project = db.prepare(
    "INSERT INTO project (id, name, root_path, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
  const thread = db.prepare(
    `INSERT INTO thread (id, project_id, title, provider, model, status, sort_index, created_at, updated_at, pinned_at)
     VALUES (?, ?, ?, 'claude', 'claude-sonnet-5-5', ?, ?, ?, ?, ?)`,
  )
  const message = db.prepare(
    "INSERT INTO message (id, thread_id, role, parts, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
  const targets: Array<Target> = []
  const pending: Array<{ threadId: string; turn: number; turns: number; bytes: number }> = []
  const addThread = (projectId: string, title: string, status: string, mb: number, turns: number, pinned: boolean) => {
    const threadId = randomUUID()
    thread.run(threadId, projectId, title, status, pending.length, iso(0), iso(0), pinned ? iso(0) : null)
    for (let turn = 0; turn < turns; turn++) pending.push({ threadId, turn, turns, bytes: (mb * 1e6) / turns })
    return threadId
  }
  const addProject = (name: string, kind: "bot" | "folder") => {
    const id = randomUUID()
    const root = join(data, "repos", name)
    mkdirSync(root, { recursive: true })
    execFileSync("git", ["init", "--quiet", "-b", "main", root])
    const author = ["-c", "user.name=perf", "-c", "user.email=perf@example.invalid", "-c", "commit.gpgsign=false"]
    execFileSync("git", ["-C", root, ...author, "commit", "--quiet", "--allow-empty", "-m", "initial"])
    project.run(id, name, root, kind, iso(0), iso(0))
    return id
  }
  db.exec("BEGIN")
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
  let seed = 7
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  for (const { threadId, turn, turns, bytes } of pending
    .map((row) => ({ ...row, at: random() * 0.2 + row.turn / row.turns }))
    .toSorted((a, b) => a.at - b.at)) {
    const ago = (turns - turn) * 60_000
    const prompt = JSON.stringify([{ type: "text", text: `${text(80, turn)}?` }])
    message.run(randomUUID(), threadId, "user", prompt, iso(ago), iso(ago))
    message.run(randomUUID(), threadId, "assistant", assistantParts(bytes, turn), iso(ago - 1), iso(ago - 30_000))
  }
  db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)")
  db.close()
  return targets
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

const dropPageCache = (data: string) => {
  for (const name of ["hinacode.sqlite", "hinacode.sqlite-wal"]) {
    const file = join(data, name)
    if (existsSync(file))
      execFileSync("dd", [`if=${file}`, "iflag=nocache", "count=0", "of=/dev/null"], { stdio: "ignore" })
  }
}

const withApp = async <T>(checkout: string, data: string, trace: string, body: (page: Page) => Promise<T>) => {
  const home = join(data, "home")
  mkdirSync(home, { recursive: true })
  for (const used of [port, inspectPort])
    if (await fetch(`http://127.0.0.1:${used}/json/version`).catch(() => null))
      throw new Error(`port ${used} is already in use, maybe by an app from an interrupted run`)
  const child = launch(checkout, data, port, { HOME: home, HINACODE_TRACE: trace }, [`--inspect=${inspectPort}`])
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
        const spans = readFileSync(trace, "utf8")
          .split("\n")
          .slice(0, -1)
          .map((line) => JSON.parse(line) as { name: string; startMs: number; ms: number; query?: string })
          .filter((span) => span.startMs >= from)
        const rpc: Record<string, number> = {}
        for (const { name } of spans) if (name.startsWith("rpc ")) rpc[name.slice(4)] = (rpc[name.slice(4)] ?? 0) + 1
        const queries = spans.filter(({ query }) => query !== undefined)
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
          queries: queries.length,
          queryMs: round(queries.reduce((total, { ms }) => total + ms, 0)),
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

const p90 = (values: ReadonlyArray<number>) =>
  values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * 0.9))] ?? 0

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

const isolated = (path: string) => {
  const data = resolve(path)
  if (!data.startsWith("/tmp/kk-"))
    throw new Error("the data dir must start with /tmp/kk- so a real profile is never used")
  return data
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

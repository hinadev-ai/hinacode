import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { WebSocket } from "ws"
import { connect, launch, type Page, stop } from "./app.ts"

export const port = Number(process.env["PORT"] ?? 9297)
const inspectPort = Number(process.env["INSPECT_PORT"] ?? port + 1000)

const WORDS = "render scroll thread worktree sqlite electron renderer process memory list markdown diff patch commit"
export const words = WORDS.split(" ")
export const text = (bytes: number, salt: number) => {
  let out = ""
  for (let i = salt; out.length < bytes; i++)
    out += `${words[(i * 7 + salt) % words.length]} ${i % 12 === 0 ? "\n" : ""}`
  return out
}

export const profileWriter = (data: string, assistantParts: (bytes: number, turn: number) => string) => {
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
  const finish = () => {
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
  }
  db.exec("BEGIN")
  return { addThread, addProject, finish }
}

export const mainProcess = async () => {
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

export const dropPageCache = (data: string) => {
  for (const name of ["hinacode.sqlite", "hinacode.sqlite-wal"]) {
    const file = join(data, name)
    if (existsSync(file))
      execFileSync("dd", [`if=${file}`, "iflag=nocache", "count=0", "of=/dev/null"], { stdio: "ignore" })
  }
}

export const withApp = async <T>(
  checkout: string,
  data: string,
  trace: string,
  body: (page: Page) => Promise<T>,
  env: Record<string, string> = {},
) => {
  const home = join(data, "home")
  mkdirSync(home, { recursive: true })
  for (const used of [port, inspectPort])
    if (await fetch(`http://127.0.0.1:${used}/json/version`).catch(() => null))
      throw new Error(`port ${used} is already in use, maybe by an app from an interrupted run`)
  const child = launch(checkout, data, port, { HOME: home, HINACODE_TRACE: trace, ...env }, [
    `--inspect=${inspectPort}`,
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

export const spansSince = (trace: string, from: number) => {
  const spans = readFileSync(trace, "utf8")
    .split("\n")
    .slice(0, -1)
    .map((line) => JSON.parse(line) as { name: string; startMs: number; ms: number; query?: string })
    .filter((span) => span.startMs >= from)
  const rpc: Record<string, number> = {}
  for (const { name } of spans) if (name.startsWith("rpc ")) rpc[name.slice(4)] = (rpc[name.slice(4)] ?? 0) + 1
  const queries = spans.filter(({ query }) => query !== undefined)
  return { rpc, queries: queries.length, queryMs: queries.reduce((total, { ms }) => total + ms, 0) }
}

export const p90 = (values: ReadonlyArray<number>) =>
  values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * 0.9))] ?? 0

export const isolated = (path: string) => {
  const data = resolve(path)
  if (!data.startsWith("/tmp/kk-"))
    throw new Error("the data dir must start with /tmp/kk- so a real profile is never used")
  return data
}

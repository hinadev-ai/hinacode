#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { loadavg, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { Effect, Layer, ManagedRuntime } from "effect"

type Block = { medianMs: number; maxMs: number }
type Workload = { longestBlock: Block; medianTotalMs: number }
type Report = {
  label: string
  at: string
  commit: string
  runtime: string
  load: number
  peakRssMb: number
  workloads: Record<string, Workload>
}

const script = fileURLToPath(import.meta.url)
const repo = join(dirname(script), "..", "..")
const source = join(repo, "src")
const resultsDir = join(repo, ".context", "perf")
const profile = process.env["PROFILE_DIR"] ?? join(resultsDir, "stalls-profile")
const runs = Number(process.env["RUNS"] ?? 7)
const rawScale = Number(process.env["STALLS_SCALE"] ?? 1)
const scale = Number.isFinite(rawScale) && rawScale > 0 ? Math.min(rawScale, 1) : 1

const KIB = 1024
const MIB = KIB * KIB
const PROJECTS = {
  repositories: Math.max(2, Math.round(16 * scale)),
  plainFolders: Math.max(1, Math.round(6 * scale)),
  withoutCommits: Math.max(1, Math.round(2 * scale)),
}
const COMMANDS_AT_ONCE = Math.max(4, Math.round(24 * scale))
const THREADS = Math.max(20, Math.round(720 * scale))
const MESSAGES = Math.max(300, Math.round(10_500 * scale))
const TOOL_CALL_BYTES = 3700
const HEAVY_THREAD_MB =
  scale < 1
    ? [2.0, 1.5, ...Array.from({ length: Math.max(8, Math.round(52 * scale)) }, () => 0.12)]
    : [8.2, 6.1, 1.9, 1.9, ...Array.from({ length: 52 }, () => 0.12)]
const ORPHAN_FILES = Math.max(10, Math.round(85 * scale))
const ORPHAN_MENTIONS = Math.max(2, Math.round(9 * scale))
const ARTIFACT_FILES_MB = Array.from({ length: Math.max(4, Math.round(30 * scale)) }, (_, index) =>
  Math.max(0.5, (14.6 - index * 0.06) * scale),
)
const MESSAGE_KIB_BY_QUANTILE = [
  [0, 0.03],
  [0.1, 0.05],
  [0.25, 0.11],
  [0.5, 1.4],
  [0.75, 17],
  [0.9, 82],
  [0.95, 225],
  [0.99, 1256],
  [0.995, 1939],
  [0.999, 5813],
  [1, 11_132],
] as const

const heavyThread = "stalls-heavy-thread"
const projectId = (index: number) => `stalls-project-${index}`

let state = 42
const random = () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
const words =
  "render scroll thread worktree sqlite effect main process memory list tool call diff patch branch const return await".split(
    " ",
  )
const line = () =>
  `${Array.from({ length: 9 }, () => words[Math.floor(random() * words.length)]).join(" ")} "x"${random() < 0.02 ? " …" : ""}\n`
const prose = Array.from({ length: 2000 }, line).join("")
const text = (length: number) => {
  const from = Math.floor(random() * (prose.length / 2))
  return prose
    .slice(from)
    .repeat(Math.ceil(length / (prose.length - from)))
    .slice(0, length)
}

const messageBytes = (quantile: number) => {
  const above = Math.max(
    1,
    MESSAGE_KIB_BY_QUANTILE.findIndex(([edge]) => edge >= quantile),
  )
  const [lowEdge, low] = MESSAGE_KIB_BY_QUANTILE[above - 1]!
  const [highEdge, high] = MESSAGE_KIB_BY_QUANTILE[above]!
  return low * (high / low) ** ((quantile - lowEdge) / (highEdge - lowEdge)) * KIB
}

let calls = 0
const cjkSamples = [
  "檢查主執行緒效能與資料庫查詢計畫避免阻塞事件迴圈。",
  "検索インデックスの更新処理とレンダラーの再描画を確認します。",
  "批量更新中文訊息內容並確認記憶體與磁碟寫入量穩定。",
]
const partsOf = (bytes: number, mention = "", index = 0) => {
  const cjk = index % 10 === 0 ? `\n${cjkSamples[index % cjkSamples.length]}\n` : ""
  if (bytes < 500) return JSON.stringify([{ type: "text", text: text(bytes) + cjk + mention }])
  const count = Math.ceil(bytes / TOOL_CALL_BYTES)
  return JSON.stringify(
    Array.from({ length: count }, (_, partIndex) => ({
      type: "tool_call",
      callId: `toolu_${calls++}`,
      name: "Bash",
      input: { command: "rg -n thread src | head -40" },
      status: "done",
      output: text(bytes / count - 200) + (partIndex === 0 ? cjk + mention : ""),
    })),
  )
}

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", [
    "-C",
    cwd,
    "-c",
    "user.name=perf",
    "-c",
    "user.email=perf@example.invalid",
    "-c",
    "commit.gpgsign=false",
    ...args,
  ])

const loadAssetsAsText = () =>
  registerHooks({
    load: (url, context, next) => {
      const path = url.startsWith("file:") ? fileURLToPath(url) : ""
      return path.startsWith(source) && !/\.([cm]?[jt]sx?|json)$/.test(path)
        ? {
            format: "module",
            shortCircuit: true,
            source: `export default ${JSON.stringify(readFileSync(path, "utf8"))}`,
          }
        : next(url, context)
    },
  })

const boot = async (userData: string) => {
  process.env["HINACODE_USER_DATA"] = userData
  process.env["HINACODE_MOCK_AGENTS"] = "stream"
  loadAssetsAsText()
  const { makeAppLayer } = await import("../../src/main/app.ts")
  const { dispatch } = await import("../../src/main/rpc.ts")
  const { noKeyring } = await import("../../src/main/services/Secrets.ts")
  const { unsupported, Updates } = await import("../../src/main/services/Updates.ts")
  const { Attachments } = await import("../../src/main/services/Attachments.ts")
  const { Git } = await import("../../src/main/services/Git.ts")
  const runtime = ManagedRuntime.make(
    makeAppLayer({
      userData,
      sbxConfigPath: join(userData, "sbx.json"),
      keyring: noKeyring,
      updates: Layer.succeed(Updates, unsupported("0.0.0")),
      toWindows: () => {},
    }),
  )
  return {
    rpc: (method: string, payload?: unknown) => runtime.runPromise(dispatch({ method, payload }, null)),
    prune: () => runtime.runPromise(Effect.flatMap(Attachments, (attachments) => attachments.prune)),
    commands: (cwd: string, count: number) =>
      runtime.runPromise(
        Effect.flatMap(Git, (service) =>
          Effect.all(
            Array.from({ length: count }, () => service.run(cwd, ["rev-parse", "HEAD"])),
            { concurrency: "unbounded", discard: true },
          ),
        ),
      ),
    stop: () => runtime.dispose(),
  }
}

const projectKinds = Object.entries(PROJECTS).flatMap(([kind, count]) => Array.from({ length: count }, () => kind))

const makeProjectFolders = () => {
  const root = mkdtempSync(join(tmpdir(), "kk-perf-stalls-"))
  const folders = projectKinds.map((_, index) => join(root, `project-${index}`))
  for (const [index, folder] of folders.entries()) {
    mkdirSync(folder)
    if (projectKinds[index] !== "plainFolders") git(folder, "init", "-q", "-b", "main")
    if (projectKinds[index] === "repositories") git(folder, "commit", "-q", "--allow-empty", "-m", "first")
  }
  return { root, folders }
}

const pointProjectsAt = (folders: ReadonlyArray<string>) => {
  const db = new DatabaseSync(join(profile, "hinacode.sqlite"))
  const update = db.prepare("UPDATE project SET root_path = ? WHERE id = ?")
  for (const [index, folder] of folders.entries()) update.run(folder, projectId(index))
  db.close()
}

const seedAttachments = (userData: string) => {
  const orphan = join(userData, "attachments", randomUUID())
  mkdirSync(orphan, { recursive: true })
  const files = Array.from({ length: ORPHAN_FILES }, (_, index) => join(orphan, `${randomUUID()}-shot-${index}.png`))
  for (const file of files) writeFileSync(file, "")
  return files
}

const seedArtifacts = (userData: string, mentionedInLast: string) => {
  for (const [index, megabytes] of ARTIFACT_FILES_MB.entries()) {
    const folder = join(userData, "artifacts", `artifact-${index}`)
    mkdirSync(folder, { recursive: true })
    const mention = index === ARTIFACT_FILES_MB.length - 1 ? mentionedInLast : ""
    writeFileSync(join(folder, "index.html"), text(megabytes * MIB) + mention)
  }
}

const seedMessages = (db: DatabaseSync, userData: string, orphanFiles: ReadonlyArray<string>) => {
  const now = new Date().toISOString()
  const project = db.prepare(
    "INSERT INTO project (id, name, root_path, created_at, updated_at, kind) VALUES (?, ?, ?, ?, ?, 'folder')",
  )
  for (const index of projectKinds.keys()) project.run(projectId(index), `project-${index}`, `/${index}`, now, now)
  const thread = db.prepare(
    `INSERT INTO thread (id, project_id, title, provider, model, status, sort_index, created_at, updated_at)
     VALUES (?, ?, 'perf', 'claude', 'm', 'idle', 0, ?, ?)`,
  )
  const message = db.prepare(
    "INSERT INTO message (id, thread_id, role, parts, created_at, completed_at) VALUES (?, ?, 'assistant', ?, ?, ?)",
  )
  const addMessage = (threadId: string, index: number, bytes: number, mention?: string) =>
    message.run(randomUUID(), threadId, partsOf(bytes, mention, index), new Date(index * 1000).toISOString(), now)

  const threadIds = Array.from({ length: THREADS }, (_, index) => `stalls-thread-${index}`)
  for (const id of [...threadIds, heavyThread]) thread.run(id, projectId(0), now, now)
  const liveFile = join(userData, "attachments", threadIds[0]!, `${randomUUID()}-live.png`)
  const perMention = Math.ceil(ORPHAN_FILES / ORPHAN_MENTIONS)
  for (let index = 0; index < MESSAGES; index++) {
    const bytes = messageBytes(random())
    const mentioned = orphanFiles.slice(index * perMention, (index + 1) * perMention).join("\n")
    const mention = mentioned || (bytes > 16 * KIB && index % 2 === 0 ? liveFile : "")
    addMessage(threadIds[index % THREADS]!, index, bytes, mention)
  }
  for (const [index, megabytes] of HEAVY_THREAD_MB.entries()) addMessage(heavyThread, index, megabytes * MIB)
}

const seed = async () => {
  rmSync(profile, { recursive: true, force: true })
  const pending = `${profile}.pending`
  rmSync(pending, { recursive: true, force: true })
  mkdirSync(pending, { recursive: true })
  const app = await boot(pending)
  await app.rpc("projects.list")
  await app.stop()
  const db = new DatabaseSync(join(pending, "hinacode.sqlite"))
  db.exec("BEGIN")
  const orphanFiles = seedAttachments(profile)
  seedArtifacts(profile, orphanFiles.at(-1)!)
  seedMessages(db, profile, orphanFiles.slice(0, -1))
  db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)")
  db.close()
  renameSync(join(pending, "hinacode.sqlite"), join(profile, "hinacode.sqlite"))
  rmSync(pending, { recursive: true, force: true })
}

const median = (values: ReadonlyArray<number>) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN
const round = (value: number) => Math.round(value * 10) / 10

const watchLoop = async (work: () => Promise<unknown>) => {
  let last = performance.now()
  let longestBlockMs = 0
  const tick = () => {
    const now = performance.now()
    longestBlockMs = Math.max(longestBlockMs, now - last)
    last = now
  }
  const timer = setInterval(tick, 1)
  await sleep(25)
  longestBlockMs = 0
  const startedAt = performance.now()
  await work()
  const totalMs = performance.now() - startedAt
  await sleep(10)
  clearInterval(timer)
  return { longestBlockMs, totalMs }
}

const measure = async (label: string) => {
  if (!existsSync(join(profile, "hinacode.sqlite"))) {
    console.log(`Seeding ${profile}. This happens once.`)
    execFileSync(process.execPath, [script, "seed"], { stdio: "inherit" })
  }
  const projects = makeProjectFolders()
  pointProjectsAt(projects.folders)
  const app = await boot(profile)
  const workloads: Record<string, () => Promise<unknown>> = {
    "clean up attachments": app.prune,
    [`read the branch of ${projects.folders.length} projects`]: () =>
      Promise.all(projects.folders.map((_, index) => app.rpc("projects.currentBranch", { id: projectId(index) }))),
    [`run ${COMMANDS_AT_ONCE} git commands`]: () => app.commands(projects.folders[0]!, COMMANDS_AT_ONCE),
    "open the heaviest thread on the desktop": () => app.rpc("threads.transcript", { threadId: heavyThread }),
    "open the heaviest thread on the phone": () =>
      app.rpc("threads.transcript", { threadId: heavyThread, compact: true, page: {} }),
  }
  const report: Report = {
    label,
    at: new Date().toISOString(),
    commit: execFileSync("git", ["-C", repo, "describe", "--always", "--dirty"], { encoding: "utf8" }).trim(),
    runtime: process.versions["electron"]
      ? `Electron ${process.versions["electron"]}`
      : `Node ${process.versions.node}`,
    load: round(loadavg()[0]!),
    peakRssMb: 0,
    workloads: {},
  }
  for (const [name, work] of Object.entries(workloads)) {
    await work()
    const samples = []
    for (let run = 0; run < runs; run++) samples.push(await watchLoop(work))
    const blocks = samples.map((sample) => sample.longestBlockMs)
    report.workloads[name] = {
      longestBlock: { medianMs: round(median(blocks)), maxMs: round(Math.max(...blocks)) },
      medianTotalMs: round(median(samples.map((sample) => sample.totalMs))),
    }
  }
  report.peakRssMb = Math.round(process.resourceUsage().maxRSS / KIB)
  await app.stop()
  rmSync(projects.root, { recursive: true, force: true })
  mkdirSync(resultsDir, { recursive: true })
  writeFileSync(join(resultsDir, `${label}-stalls.json`), `${JSON.stringify(report, null, 2)}\n`)
  console.table(
    Object.fromEntries(
      Object.entries(report.workloads).map(([name, { longestBlock, medianTotalMs }]) => [
        name,
        { "block median ms": longestBlock.medianMs, "block max ms": longestBlock.maxMs, "total ms": medianTotalMs },
      ]),
    ),
  )
  console.log(`${report.runtime}, load ${report.load}, peak memory ${report.peakRssMb} MB`)
}

const load = (label: string) => JSON.parse(readFileSync(join(resultsDir, `${label}-stalls.json`), "utf8")) as Report

const compare = (before: Report, after: Report) => {
  console.table(
    Object.fromEntries(
      Object.entries(before.workloads).map(([name, { longestBlock, medianTotalMs }]) => {
        const changed = after.workloads[name]!
        return [
          name,
          {
            "block before ms": longestBlock.medianMs,
            "block after ms": changed.longestBlock.medianMs,
            times: round(longestBlock.medianMs / changed.longestBlock.medianMs),
            "total before ms": medianTotalMs,
            "total after ms": changed.medianTotalMs,
          },
        ]
      }),
    ),
  )
  console.log(`peak memory ${before.peakRssMb} MB before, ${after.peakRssMb} MB after`)
}

const [first, ...labels] = process.argv.slice(2)
if (first === "seed") await seed()
else if (first === "compare" && labels.length === 2) compare(load(labels[0]!), load(labels[1]!))
else if (first !== undefined && first !== "compare") await measure(first)
else {
  console.error("usage: stalls.ts <label> | stalls.ts compare <before-label> <after-label>")
  process.exit(2)
}
process.exit(0)

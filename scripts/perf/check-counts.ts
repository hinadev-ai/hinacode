#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { connect, launch, median, round, sleep, stop } from "./app.ts"

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repo = join(scriptDir, "..", "..")
const resultsDir = join(repo, ".context", "perf")

export interface TraceCounts {
  readonly paints: number
  readonly layerizes: number
}

export interface CountCheck {
  readonly metric: string
  readonly value: number
  readonly limit: number
  readonly unit?: string
}

export interface InfoMetric {
  readonly metric: string
  readonly value: string
}

export const CEILINGS = {
  typingRendersPerKey: 4,
  typingLayouts: 150,
  typingStyleRecalcs: 150,
  typingPaints: 250,
  typingLayerizes: 250,
  switchMaxLayouts: 120,
  switchMaxStyleRecalcs: 150,
  replyLayouts: 250,
  replyStyleRecalcs: 350,
  replyPaints: 600,
  replyLayerizes: 600,
  startupQueries: 40,
  startupGit: 6,
  openColdRpcQueries: 20,
  openWarmRpcQueries: 10,
  idleQueries: 5,
  idleGit: 1,
} as const

export const countTraceEvents = (trace: {
  readonly traceEvents?: ReadonlyArray<{ readonly name?: string }>
}): TraceCounts => {
  let paints = 0
  let layerizes = 0
  for (const event of trace.traceEvents ?? []) {
    if (event.name === "Paint") paints++
    else if (event.name === "Layerize") layerizes++
  }
  return { paints, layerizes }
}

const readTraceCounts = (file: string): TraceCounts => {
  if (!existsSync(file)) return { paints: 0, layerizes: 0 }
  return countTraceEvents(JSON.parse(readFileSync(file, "utf8")) as { traceEvents?: Array<{ name?: string }> })
}

export const evaluateChecks = (checks: ReadonlyArray<CountCheck>) =>
  checks.map((check) => ({ ...check, passed: check.value <= check.limit }))

export const formatCountsSummary = (
  checks: ReadonlyArray<CountCheck & { readonly passed: boolean }>,
  info: ReadonlyArray<InfoMetric>,
): string => {
  const lines: Array<string> = [
    "### Perf counts (deterministic PR gate)",
    "",
    "| Metric | Observed | Ceiling | Status |",
    "| --- | --: | --: | :-: |",
  ]
  for (const check of checks) {
    const suffix = check.unit ? ` ${check.unit}` : ""
    lines.push(
      `| ${check.metric} | ${check.value}${suffix} | <= ${check.limit}${suffix} | ${check.passed ? "PASS" : "FAIL"} |`,
    )
  }
  if (info.length > 0) {
    lines.push("", "#### Informational timings (non-gating)", "", "| Metric | Observed |", "| --- | --: |")
    for (const row of info) lines.push(`| ${row.metric} | ${row.value} |`)
  }
  return `${lines.join("\n")}\n`
}

const freePort = () =>
  new Promise<number>((resolvePort, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (typeof address !== "object" || address === null) return reject(new Error("no port"))
      server.close(() => resolvePort(address.port))
    })
  })

const runNode = (script: string, args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
  execFileSync(process.execPath, [join(scriptDir, script), ...args], {
    cwd: repo,
    env: { ...process.env, ...env },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  })

interface MeasureTyping {
  readonly rendersPerKey: number
  readonly work: { readonly layouts: number; readonly styleRecalcs: number; readonly taskMs: number }
  readonly keyToPaint: { readonly p50: number; readonly p95: number; readonly max: number }
}

interface MeasureSwitch {
  readonly rounds: ReadonlyArray<{
    readonly round: number
    readonly id: string
    readonly ms: number
    readonly work: { readonly layouts: number; readonly styleRecalcs: number }
    readonly renders: { readonly renders: number }
  }>
}

interface MeasureReply {
  readonly work: { readonly layouts: number; readonly styleRecalcs: number; readonly taskMs: number }
  readonly frames: { readonly p50: number; readonly p95: number; readonly max: number }
  readonly toolToWriting: { readonly toPaint: number }
}

interface MainReport {
  readonly startups: ReadonlyArray<{ readonly sidebarMs: number; readonly queries: number; readonly git: number }>
  readonly opens: ReadonlyArray<{ readonly round: number; readonly ms: number; readonly rpcQueries: number }>
  readonly idle: { readonly seconds: number; readonly queries: number; readonly git: number }
}

const main = async () => {
  const skipMemory = process.env["PERF_SKIP_MEMORY"] === "1"
  if (!skipMemory) {
    console.log("Running memory.ts ci history --check ...")
    execFileSync(process.execPath, [join(scriptDir, "memory.ts"), "ci", "history", "--check"], {
      cwd: repo,
      stdio: "inherit",
    })
  }

  const data = mkdtempSync("/tmp/kk-perf-counts-")
  const testRepo = join(data, "repo")
  const cdpPort = await freePort()
  const webhookPort = await freePort()
  const label = "ci-counts"

  try {
    execFileSync("git", ["init", "--quiet", "-b", "main", testRepo])
    execFileSync("git", [
      "-C",
      testRepo,
      "-c",
      "user.name=perf",
      "-c",
      "user.email=perf@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "initial",
    ])

    {
      const boot = launch(repo, data, cdpPort)
      try {
        const page = await connect(cdpPort, Date.now() + 60_000)
        try {
          await page.waitFor(`window.hinacode.rpc("settings.get").then(() => true)`, Date.now() + 60_000)
          await page.evaluate(
            `window.hinacode.rpc("settings.set", { routines: { bindHost: "127.0.0.1", port: ${webhookPort} } })`,
          )
        } finally {
          page.close()
        }
      } finally {
        await stop(boot)
      }
    }

    const seeded = JSON.parse(runNode("seed.ts", [data, testRepo, "--list"])) as {
      threads: Record<string, string>
    }
    const longId = seeded.threads["long 200 turns"]!
    const mediumId = seeded.threads["medium 40 turns"]!
    const smallId = seeded.threads["small a"]!

    {
      const app = launch(repo, data, cdpPort, { HINACODE_MOCK_AGENTS: "stream" })
      try {
        const page = await connect(cdpPort, Date.now() + 60_000)
        await page.waitFor(`document.querySelector('a[href="/thread/${longId}"]') !== null`, Date.now() + 60_000)
        page.close()
        await sleep(300)

        console.log("Measuring typing with TRACE=1 ...")
        runNode("measure.ts", [String(cdpPort), label, "typing", longId], { TRACE: "1" })
        console.log("Measuring switch ...")
        runNode("measure.ts", [String(cdpPort), label, "switch", longId, mediumId, smallId])
        console.log("Measuring reply with TRACE=1 ...")
        runNode("measure.ts", [String(cdpPort), label, "reply", smallId], { TRACE: "1" })
      } finally {
        await stop(app)
      }
    }

    const mainPort = await freePort()
    console.log("Measuring main-process query/git counts (RUNS=1 IDLE_SECONDS=15) ...")
    runNode("main.ts", [label, data, longId, mediumId], {
      RUNS: "1",
      IDLE_SECONDS: "15",
      PORT: String(mainPort),
    })

    const typing = JSON.parse(readFileSync(join(resultsDir, `${label}-typing.json`), "utf8")) as MeasureTyping
    const switching = JSON.parse(readFileSync(join(resultsDir, `${label}-switch.json`), "utf8")) as MeasureSwitch
    const reply = JSON.parse(readFileSync(join(resultsDir, `${label}-reply.json`), "utf8")) as MeasureReply
    const mainReport = JSON.parse(readFileSync(join(resultsDir, `${label}-main.json`), "utf8")) as MainReport
    const typingTrace = readTraceCounts(join(resultsDir, `${label}-typing.trace.json`))
    const replyTrace = readTraceCounts(join(resultsDir, `${label}-reply.trace.json`))

    const switchMaxLayouts = Math.max(0, ...switching.rounds.map((r) => r.work.layouts))
    const switchMaxStyleRecalcs = Math.max(0, ...switching.rounds.map((r) => r.work.styleRecalcs))
    const startup = mainReport.startups[0]!
    const coldRpcQueries = Math.max(0, ...mainReport.opens.filter((o) => o.round === 0).map((o) => o.rpcQueries))
    const warmRpcQueries = Math.max(0, ...mainReport.opens.filter((o) => o.round > 0).map((o) => o.rpcQueries))

    const evaluated = evaluateChecks([
      { metric: "typing: renders / key", value: typing.rendersPerKey, limit: CEILINGS.typingRendersPerKey },
      { metric: "typing: LayoutCount", value: typing.work.layouts, limit: CEILINGS.typingLayouts },
      { metric: "typing: RecalcStyleCount", value: typing.work.styleRecalcs, limit: CEILINGS.typingStyleRecalcs },
      { metric: "typing: Paint events", value: typingTrace.paints, limit: CEILINGS.typingPaints },
      { metric: "typing: Layerize events", value: typingTrace.layerizes, limit: CEILINGS.typingLayerizes },
      { metric: "switch: max LayoutCount", value: switchMaxLayouts, limit: CEILINGS.switchMaxLayouts },
      { metric: "switch: max RecalcStyleCount", value: switchMaxStyleRecalcs, limit: CEILINGS.switchMaxStyleRecalcs },
      { metric: "reply: LayoutCount", value: reply.work.layouts, limit: CEILINGS.replyLayouts },
      { metric: "reply: RecalcStyleCount", value: reply.work.styleRecalcs, limit: CEILINGS.replyStyleRecalcs },
      { metric: "reply: Paint events", value: replyTrace.paints, limit: CEILINGS.replyPaints },
      { metric: "reply: Layerize events", value: replyTrace.layerizes, limit: CEILINGS.replyLayerizes },
      { metric: "main startup: SQL queries", value: startup.queries, limit: CEILINGS.startupQueries },
      { metric: "main startup: git processes", value: startup.git, limit: CEILINGS.startupGit },
      { metric: "main open (cold): RPC SQL queries", value: coldRpcQueries, limit: CEILINGS.openColdRpcQueries },
      { metric: "main open (warm): RPC SQL queries", value: warmRpcQueries, limit: CEILINGS.openWarmRpcQueries },
      {
        metric: `main idle (${mainReport.idle.seconds}s): SQL queries`,
        value: mainReport.idle.queries,
        limit: CEILINGS.idleQueries,
      },
      {
        metric: `main idle (${mainReport.idle.seconds}s): git processes`,
        value: mainReport.idle.git,
        limit: CEILINGS.idleGit,
      },
    ])

    const info: Array<InfoMetric> = [
      {
        metric: "typing: key-to-paint p50 / p95 / max",
        value: `${typing.keyToPaint.p50} / ${typing.keyToPaint.p95} / ${typing.keyToPaint.max} ms`,
      },
      { metric: "switch: median open", value: `${round(median(switching.rounds.map((r) => r.ms)))} ms` },
      { metric: "reply: frame p95 / max", value: `${reply.frames.p95} / ${reply.frames.max} ms` },
      { metric: "reply: tool-to-writing", value: `${reply.toolToWriting.toPaint} ms` },
      { metric: "main startup: sidebar rendered", value: `${startup.sidebarMs} ms` },
    ]

    const markdown = formatCountsSummary(evaluated, info)
    console.log(`\n${markdown}`)
    const summaryPath = process.env["GITHUB_STEP_SUMMARY"]
    if (summaryPath) appendFileSync(summaryPath, `\n${markdown}\n`)

    const failed = evaluated.filter((check) => !check.passed)
    if (failed.length > 0) {
      console.error(`Perf count gate failed (${failed.length} metric(s) above ceiling):`)
      for (const check of failed) {
        console.error(`  - ${check.metric}: ${check.value} > ${check.limit}`)
      }
      process.exitCode = 1
    }
  } finally {
    rmSync(data, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}

#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { basename, join } from "node:path"
import { pathToFileURL } from "node:url"

export interface MainStallSpan {
  readonly name: string
  readonly detail?: string
  readonly ms: number
}

export interface MainStallRecord {
  readonly at: string
  readonly ms: number
  readonly spans?: ReadonlyArray<MainStallSpan>
  readonly kind?: undefined
}

export interface StormRecord {
  readonly kind: "storm"
  readonly at: string
  readonly windowMs: number
  readonly tripped: ReadonlyArray<{ readonly metric: string; readonly count: number; readonly threshold: number }>
}

export interface LoafRecord {
  readonly kind: "loaf"
  readonly at: string
  readonly duration: number
  readonly blockingDuration: number
  readonly styleAndLayoutDuration: number
  readonly route?: string
  readonly lastInteraction?: string
  readonly scripts?: ReadonlyArray<{
    readonly invoker: string
    readonly invokerType: string
    readonly sourceURL: string
    readonly sourceFunctionName: string
    readonly duration: number
    readonly forcedStyleAndLayoutDuration: number
  }>
}

export type ParsedRecord = MainStallRecord | StormRecord | LoafRecord

export interface GroupSummary {
  readonly key: string
  readonly count: number
  readonly p50: number
  readonly p90: number
  readonly max: number
  readonly sum: number
}

export interface StormSummary {
  readonly metric: string
  readonly count: number
  readonly maxRate: number
  readonly threshold: number
}

export interface StallsReport {
  readonly files: ReadonlyArray<string>
  readonly mainStalls: ReadonlyArray<GroupSummary>
  readonly mainCount: number
  readonly mainMaxMs: number
  readonly storms: ReadonlyArray<StormSummary>
  readonly rendererLoafs: ReadonlyArray<GroupSummary>
  readonly rendererCount: number
  readonly rendererMaxMs: number
}

const round1 = (value: number) => Math.round(value * 10) / 10

const percentile = (sorted: ReadonlyArray<number>, q: number) => {
  if (sorted.length === 0) return 0
  return round1(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0)
}

const summarizeGroups = (groups: Map<string, Array<number>>, limit: number): Array<GroupSummary> =>
  [...groups.entries()]
    .map(([key, values]) => {
      const sorted = values.toSorted((a, b) => a - b)
      return {
        key,
        count: sorted.length,
        p50: percentile(sorted, 0.5),
        p90: percentile(sorted, 0.9),
        max: round1(sorted.at(-1) ?? 0),
        sum: round1(sorted.reduce((total, value) => total + value, 0)),
      }
    })
    .toSorted((a, b) => b.sum - a.sum || b.max - a.max)
    .slice(0, limit)

const normalizeDetail = (detail: string) =>
  detail
    .replace(/'[^']*'/g, "'?'")
    .replace(/\b\d+\b/g, "?")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)

const mainGroupKey = (record: MainStallRecord): string => {
  const top = record.spans?.[0]
  if (!top) return "(unattributed)"
  return top.detail ? `${top.name}: ${normalizeDetail(top.detail)}` : top.name
}

const normalizeRoute = (raw: string): string => {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  return trimmed
    .replace(/^\/thread\/[^/?#]+/, "/thread/:id")
    .replace(/^\/projects\/[^/?#]+/, "/projects/:id")
    .replace(/^\/pull-requests\/[^/?#]+/, "/pull-requests/:id")
}

const loafGroupKey = (record: LoafRecord): string => {
  const top = record.scripts?.[0]
  if (top) {
    if (top.sourceFunctionName && top.sourceURL) {
      return `${basename(top.sourceURL)}:${top.sourceFunctionName}`
    }
    if (top.sourceURL) return basename(top.sourceURL)
    if (top.invoker || top.invokerType) return top.invoker || top.invokerType
  }
  const route = normalizeRoute(record.route ?? "")
  const interaction = record.lastInteraction?.trim() || ""
  if (route && interaction) return `${route} (${interaction})`
  if (route) return route
  if (interaction) return interaction
  return "(no script attribution)"
}

export const parseNdjson = (text: string): Array<ParsedRecord> => {
  const records: Array<ParsedRecord> = []
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      if (parsed.kind === "storm" && Array.isArray(parsed.tripped)) {
        records.push(parsed as unknown as StormRecord)
      } else if (parsed.kind === "loaf" && typeof parsed.duration === "number") {
        records.push(parsed as unknown as LoafRecord)
      } else if (typeof parsed.ms === "number") {
        records.push(parsed as unknown as MainStallRecord)
      }
    } catch {
      continue
    }
  }
  return records
}

export const aggregateStalls = (
  records: ReadonlyArray<ParsedRecord>,
  options: { readonly files?: ReadonlyArray<string>; readonly limit?: number; readonly sinceMs?: number } = {},
): StallsReport => {
  const limit = options.limit ?? 20
  const filtered =
    options.sinceMs === undefined
      ? records
      : records.filter((record) => {
          const ts = Date.parse(record.at)
          return Number.isNaN(ts) || ts >= options.sinceMs!
        })

  const mainGroups = new Map<string, Array<number>>()
  const rendererGroups = new Map<string, Array<number>>()
  const stormMap = new Map<string, { count: number; maxRate: number; threshold: number }>()
  let mainCount = 0
  let mainMaxMs = 0
  let rendererCount = 0
  let rendererMaxMs = 0

  for (const record of filtered) {
    if (record.kind === "storm") {
      for (const trip of record.tripped) {
        const current = stormMap.get(trip.metric) ?? { count: 0, maxRate: 0, threshold: trip.threshold }
        current.count++
        current.maxRate = Math.max(current.maxRate, trip.count)
        current.threshold = trip.threshold
        stormMap.set(trip.metric, current)
      }
    } else if (record.kind === "loaf") {
      rendererCount++
      rendererMaxMs = Math.max(rendererMaxMs, record.duration)
      const key = loafGroupKey(record)
      const bucket = rendererGroups.get(key) ?? []
      bucket.push(record.duration)
      rendererGroups.set(key, bucket)
    } else {
      mainCount++
      mainMaxMs = Math.max(mainMaxMs, record.ms)
      const key = mainGroupKey(record)
      const bucket = mainGroups.get(key) ?? []
      bucket.push(record.ms)
      mainGroups.set(key, bucket)
    }
  }

  return {
    files: options.files ?? [],
    mainStalls: summarizeGroups(mainGroups, limit),
    mainCount,
    mainMaxMs: round1(mainMaxMs),
    storms: [...stormMap.entries()]
      .map(([metric, info]) => ({ metric, ...info }))
      .toSorted((a, b) => b.count - a.count || b.maxRate - a.maxRate),
    rendererLoafs: summarizeGroups(rendererGroups, limit),
    rendererCount,
    rendererMaxMs: round1(rendererMaxMs),
  }
}

export const collectStallFiles = (targets: ReadonlyArray<string>): Array<string> => {
  const files: Array<string> = []
  const visit = (target: string) => {
    if (!existsSync(target)) return
    const stats = statSync(target)
    if (stats.isFile()) {
      files.push(target)
      return
    }
    if (!stats.isDirectory()) return
    for (const entry of readdirSync(target, { withFileTypes: true })) {
      const full = join(target, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (/^(?:stalls|renderer-stalls)\.ndjson(?:\.1)?$/.test(entry.name)) files.push(full)
    }
  }
  for (const target of targets) visit(target)
  return [...new Set(files)].toSorted()
}

export const formatMarkdown = (report: StallsReport, heading = "Stall summary"): string => {
  const lines: Array<string> = [`### ${heading}`, ""]
  lines.push(
    `Scanned ${report.files.length} log file(s). Main stalls: **${report.mainCount}** (max ${report.mainMaxMs} ms). Renderer LoAF stalls: **${report.rendererCount}** (max ${report.rendererMaxMs} ms). Storms: **${report.storms.reduce((total, s) => total + s.count, 0)}**.`,
  )

  if (report.mainStalls.length > 0) {
    lines.push(
      "",
      "#### Main-process stalls",
      "",
      "| Top span / query | Count | p50 ms | p90 ms | Max ms | Sum ms |",
      "| --- | --: | --: | --: | --: | --: |",
    )
    for (const row of report.mainStalls) {
      lines.push(
        `| \`${row.key.replaceAll("|", "\\|")}\` | ${row.count} | ${row.p50} | ${row.p90} | ${row.max} | ${row.sum} |`,
      )
    }
  }

  if (report.storms.length > 0) {
    lines.push(
      "",
      "#### Rolling 1-minute storms",
      "",
      "| Metric | Trips | Peak / min | Threshold |",
      "| --- | --: | --: | --: |",
    )
    for (const row of report.storms) {
      lines.push(`| \`${row.metric}\` | ${row.count} | ${row.maxRate} | ${row.threshold} |`)
    }
  }

  if (report.rendererLoafs.length > 0) {
    lines.push(
      "",
      "#### Renderer LoAF stalls",
      "",
      "| Top script / invoker | Count | p50 ms | p90 ms | Max ms | Sum ms |",
      "| --- | --: | --: | --: | --: | --: |",
    )
    for (const row of report.rendererLoafs) {
      lines.push(
        `| \`${row.key.replaceAll("|", "\\|")}\` | ${row.count} | ${row.p50} | ${row.p90} | ${row.max} | ${row.sum} |`,
      )
    }
  }

  return `${lines.join("\n")}\n`
}

const main = () => {
  const args = process.argv.slice(2)
  let json = false
  let markdown = false
  let limit = 20
  let sinceMinutes: number | undefined
  let failOverMs: number | undefined
  let heading = "Stall summary"
  const targets: Array<string> = []

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === "--json") json = true
    else if (arg === "--markdown") markdown = true
    else if (arg === "--limit" && args[i + 1]) limit = Number(args[++i])
    else if (arg === "--since-minutes" && args[i + 1]) sinceMinutes = Number(args[++i])
    else if (arg === "--fail-over-ms" && args[i + 1]) failOverMs = Number(args[++i])
    else if (arg === "--heading" && args[i + 1]) heading = args[++i]!
    else targets.push(arg)
  }

  const effectiveTargets =
    targets.length > 0 ? targets : process.env["HINACODE_USER_DATA"] ? [process.env["HINACODE_USER_DATA"]] : []
  const files = collectStallFiles(effectiveTargets)
  const records = files.flatMap((file) => parseNdjson(readFileSync(file, "utf8")))
  const sinceMs =
    sinceMinutes !== undefined && Number.isFinite(sinceMinutes) ? Date.now() - sinceMinutes * 60_000 : undefined
  const report = aggregateStalls(records, { files, limit, sinceMs })

  if (json) {
    console.log(JSON.stringify(report, null, 2))
  } else if (markdown) {
    process.stdout.write(formatMarkdown(report, heading))
  } else {
    process.stdout.write(formatMarkdown(report, heading))
  }

  if (failOverMs !== undefined && Number.isFinite(failOverMs)) {
    const worst = Math.max(report.mainMaxMs, report.rendererMaxMs)
    if (worst > failOverMs) {
      console.error(`Stall ceiling exceeded: observed ${worst} ms > ${failOverMs} ms`)
      process.exitCode = 1
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}

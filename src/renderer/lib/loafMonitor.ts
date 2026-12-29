import type { RendererStall, RendererStallScript } from "../../shared/contract.ts"

export const LOAF_STALL_MS = 100
const LOAF_WINDOW_MS = 60_000
const LOAF_MAX_PER_WINDOW = 5
const MAX_SCRIPTS = 3

interface LoafScriptLike {
  readonly invoker?: string
  readonly invokerType?: string
  readonly sourceURL?: string
  readonly sourceFunctionName?: string
  readonly duration?: number
  readonly forcedStyleAndLayoutDuration?: number
}

interface LoafEntryLike {
  readonly duration: number
  readonly blockingDuration?: number
  readonly renderStart?: number
  readonly styleAndLayoutStart?: number
  readonly startTime?: number
  readonly scripts?: ReadonlyArray<LoafScriptLike>
}

const round1 = (value: number) => Math.round(value * 10) / 10

const topScripts = (scripts: ReadonlyArray<LoafScriptLike> | undefined): ReadonlyArray<RendererStallScript> => {
  if (!scripts || scripts.length === 0) return []
  return [...scripts]
    .toSorted((a, b) => (b.duration ?? 0) - (a.duration ?? 0))
    .slice(0, MAX_SCRIPTS)
    .map((script) => ({
      invoker: script.invoker ?? "",
      invokerType: script.invokerType ?? "",
      sourceURL: script.sourceURL ?? "",
      sourceFunctionName: script.sourceFunctionName ?? "",
      duration: round1(script.duration ?? 0),
      forcedStyleAndLayoutDuration: round1(script.forcedStyleAndLayoutDuration ?? 0),
    }))
}

export const toRendererStall = (entry: LoafEntryLike, at: string): RendererStall | null => {
  if (!Number.isFinite(entry.duration) || entry.duration < LOAF_STALL_MS) return null
  const end = (entry.startTime ?? 0) + entry.duration
  const styleStart = entry.styleAndLayoutStart ?? 0
  const styleAndLayoutDuration = styleStart > 0 && end >= styleStart ? end - styleStart : 0
  return {
    kind: "loaf",
    at,
    duration: round1(entry.duration),
    blockingDuration: round1(entry.blockingDuration ?? 0),
    styleAndLayoutDuration: round1(styleAndLayoutDuration),
    scripts: topScripts(entry.scripts),
  }
}

export const createLoafReporter = (
  report: (entry: RendererStall) => void,
  now: () => number = Date.now,
): ((entries: ReadonlyArray<LoafEntryLike>) => void) => {
  let windowStart = now()
  let reportedInWindow = 0

  return (entries) => {
    for (const raw of entries) {
      const current = now()
      if (current - windowStart >= LOAF_WINDOW_MS) {
        windowStart = current
        reportedInWindow = 0
      }
      if (reportedInWindow >= LOAF_MAX_PER_WINDOW) return
      const stall = toRendererStall(raw, new Date(current).toISOString())
      if (stall === null) continue
      reportedInWindow++
      report(stall)
    }
  }
}

export const startLoafMonitor = (): (() => void) => {
  if (
    typeof PerformanceObserver === "undefined" ||
    !Array.isArray(PerformanceObserver.supportedEntryTypes) ||
    !PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")
  ) {
    return () => {}
  }
  const emit = createLoafReporter((entry) => window.hinacode.reportStall?.(entry))
  const observer = new PerformanceObserver((list) => {
    emit(list.getEntries() as unknown as ReadonlyArray<LoafEntryLike>)
  })
  try {
    observer.observe({ type: "long-animation-frame", buffered: false })
  } catch {
    return () => {}
  }
  return () => observer.disconnect()
}

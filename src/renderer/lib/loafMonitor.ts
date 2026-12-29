import type { RendererStall, RendererStallScript } from "../../shared/contract.ts"

export const LOAF_STALL_MS = 100
const LOAF_WINDOW_MS = 60_000
const LOAF_MAX_PER_WINDOW = 5
const MAX_SCRIPTS = 3
const INTERACTION_RECENCY_MS = 1_000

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

export interface LoafContext {
  readonly route: string
  readonly lastInteraction: string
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

const describeTarget = (target: EventTarget | null): string => {
  if (!(target instanceof Element)) return ""
  const slot = target.getAttribute("data-slot")
  if (slot) return `[data-slot=${slot}]`
  const role = target.getAttribute("role")
  if (role) return `[role=${role}]`
  return target.tagName.toLowerCase()
}

const currentRoute = (): string => {
  if (typeof window === "undefined") return ""
  const stored = window.localStorage?.getItem("hinacode.location")
  if (stored) return stored
  return window.location.hash || window.location.pathname
}

export const toRendererStall = (
  entry: LoafEntryLike,
  at: string,
  context: LoafContext = { route: "", lastInteraction: "" },
): RendererStall | null => {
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
    route: context.route,
    lastInteraction: context.lastInteraction,
    scripts: topScripts(entry.scripts),
  }
}

export const createLoafReporter = (
  report: (entry: RendererStall) => void,
  now: () => number = Date.now,
  readContext: () => LoafContext = () => ({ route: currentRoute(), lastInteraction: "" }),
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
      const stall = toRendererStall(raw, new Date(current).toISOString(), readContext())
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

  let interactionLabel = ""
  let interactionAt = 0
  const recordInteraction = (event: Event) => {
    const target = describeTarget(event.target)
    interactionLabel = target ? `${event.type} ${target}` : event.type
    interactionAt = Date.now()
  }

  if (typeof window !== "undefined") {
    window.addEventListener("keydown", recordInteraction, { capture: true, passive: true })
    window.addEventListener("pointerdown", recordInteraction, { capture: true, passive: true })
    window.addEventListener("input", recordInteraction, { capture: true, passive: true })
  }

  const emit = createLoafReporter(
    (entry) => window.hinacode.reportStall?.(entry),
    Date.now,
    () => ({
      route: currentRoute(),
      lastInteraction: Date.now() - interactionAt <= INTERACTION_RECENCY_MS ? interactionLabel : "",
    }),
  )
  const observer = new PerformanceObserver((list) => {
    emit(list.getEntries() as unknown as ReadonlyArray<LoafEntryLike>)
  })
  try {
    observer.observe({ type: "long-animation-frame", buffered: false })
  } catch {
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", recordInteraction, true)
      window.removeEventListener("pointerdown", recordInteraction, true)
      window.removeEventListener("input", recordInteraction, true)
    }
    return () => {}
  }
  return () => {
    observer.disconnect()
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", recordInteraction, true)
      window.removeEventListener("pointerdown", recordInteraction, true)
      window.removeEventListener("input", recordInteraction, true)
    }
  }
}

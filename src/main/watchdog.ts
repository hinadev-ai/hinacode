import { monitorEventLoopDelay, performance } from "node:perf_hooks"
import { Clock, DateTime, Effect, Layer, Schedule } from "effect"
import type { SlowSpan, SpanLedger, StormCounts } from "./trace.ts"

export const STALL_MS = 100
const CHECK_INTERVAL = "1 second"
const BUDGET_WINDOW_MS = 60_000
const BUDGET_BURST = 5
const NAMED_SPANS = 3
const RESUME_GRACE_MS = 2_000

export const STORM_THRESHOLDS = {
  sqlQueries: 3000,
  sqlWrites: 1000,
  execGit: 120,
  execGh: 60,
  rpcMethod: 600,
} as const

export interface StormThresholds {
  readonly sqlQueries: number
  readonly sqlWrites: number
  readonly execGit: number
  readonly execGh: number
  readonly rpcMethod: number
}

export type DelayHistogram = Pick<ReturnType<typeof monitorEventLoopDelay>, "max" | "reset" | "enable" | "disable">

export interface Stall {
  readonly at: string
  readonly ms: number
  readonly spans: ReadonlyArray<SlowSpan>
}

export interface StormTrip {
  readonly metric: string
  readonly count: number
  readonly threshold: number
}

export interface Storm {
  readonly kind: "storm"
  readonly at: string
  readonly windowMs: number
  readonly tripped: ReadonlyArray<StormTrip>
  readonly counts: StormCounts
}

export type StallEntry = Stall | Storm

export interface EluDelta {
  readonly active: number
  readonly idle: number
}

export interface WatchdogOptions {
  readonly eluDelta?: () => EluDelta
  readonly onSuspend?: (listener: () => void) => () => void
  readonly onResume?: (listener: () => void) => () => void
  readonly stormThresholds?: StormThresholds
}

export interface Budget {
  readonly windowStart: number
  readonly reported: number
  readonly suppressed: number
}

const rollBudget = (budget: Budget, now: number) =>
  now - budget.windowStart < BUDGET_WINDOW_MS
    ? { budget, suppressed: 0 }
    : { budget: { windowStart: now, reported: 0, suppressed: 0 }, suppressed: budget.suppressed }

const spendBudget = (budget: Budget) =>
  budget.reported < BUDGET_BURST
    ? { budget: { ...budget, reported: budget.reported + 1 }, report: true }
    : { budget: { ...budget, suppressed: budget.suppressed + 1 }, report: false }

const describeSpan = (span: SlowSpan) =>
  `${span.name}${span.detail ? ` ${span.detail}` : ""} (${Math.round(span.ms)}ms)`

const closestSpans = (stallMs: number, slow: ReadonlyArray<SlowSpan>) =>
  slow.toSorted((a, b) => Math.abs(a.ms - stallMs) - Math.abs(b.ms - stallMs)).slice(0, NAMED_SPANS)

const stallMessage = ({ ms, spans }: Stall) => {
  const stalled = `main event loop stalled for ${Math.round(ms)}ms`
  return spans.length === 0 ? stalled : `${stalled}, spans open around it: ${spans.map(describeSpan).join(", ")}`
}

const stormMessage = (tripped: ReadonlyArray<StormTrip>) =>
  `main-process 1m storm threshold exceeded: ${tripped.map(({ metric, count, threshold }) => `${metric}=${count} (limit ${threshold})`).join(", ")}`

const createEluTracker = (): (() => EluDelta) => {
  let previous = performance.eventLoopUtilization()
  return () => {
    const current = performance.eventLoopUtilization()
    const delta = performance.eventLoopUtilization(previous, current)
    previous = current
    return { active: delta.active, idle: delta.idle }
  }
}

const isSleepByElu = (delta: EluDelta | undefined, stallMs: number): boolean => {
  if (delta === undefined) return false
  if (delta.active + delta.idle <= 0) return false
  return delta.active < stallMs * 0.25 && delta.idle > stallMs * 0.5
}

const detectStorms = (counts: StormCounts, thresholds: StormThresholds): Array<StormTrip> => {
  const tripped: Array<StormTrip> = []
  if (counts.sqlQueries >= thresholds.sqlQueries) {
    tripped.push({ metric: "sqlQueries", count: counts.sqlQueries, threshold: thresholds.sqlQueries })
  }
  if (counts.sqlWrites >= thresholds.sqlWrites) {
    tripped.push({ metric: "sqlWrites", count: counts.sqlWrites, threshold: thresholds.sqlWrites })
  }
  if (counts.execGit >= thresholds.execGit) {
    tripped.push({ metric: "execGit", count: counts.execGit, threshold: thresholds.execGit })
  }
  if (counts.execGh >= thresholds.execGh) {
    tripped.push({ metric: "execGh", count: counts.execGh, threshold: thresholds.execGh })
  }
  if (counts.topRpc !== null && counts.topRpc.count >= thresholds.rpcMethod) {
    tripped.push({
      metric: `rpc:${counts.topRpc.method}`,
      count: counts.topRpc.count,
      threshold: thresholds.rpcMethod,
    })
  }
  return tripped
}

export const watchdogLayer = (
  ledger: SpanLedger,
  save: (entry: StallEntry) => Effect.Effect<void>,
  delays?: DelayHistogram,
  options?: WatchdogOptions,
) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const usingRealHistogram = delays === undefined
      const histogram = delays ?? monitorEventLoopDelay()
      const readEluDelta = options?.eluDelta ?? (usingRealHistogram ? createEluTracker() : undefined)
      const stormThresholds = options?.stormThresholds ?? STORM_THRESHOLDS
      const lastStormByMetric = new Map<string, number>()
      let suspended = false
      let resumePending = false
      let resumedAtMs = -RESUME_GRACE_MS

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          histogram.enable()
          const offSuspend = options?.onSuspend?.(() => {
            suspended = true
            histogram.reset()
          })
          const offResume = options?.onResume?.(() => {
            suspended = false
            resumePending = true
            histogram.reset()
          })
          return () => {
            offSuspend?.()
            offResume?.()
          }
        }),
        (unsubscribe) =>
          Effect.sync(() => {
            unsubscribe()
            histogram.disable()
          }),
      )
      let budget: Budget = { windowStart: yield* Clock.currentTimeMillis, reported: 0, suppressed: 0 }

      const check = Effect.gen(function* () {
        const stallMs = histogram.max / 1e6
        const elu = readEluDelta?.()
        const now = yield* Clock.currentTimeNanos
        const nowMs = Number(now / 1_000_000n)
        const slow = ledger.drainSlow(now)
        const rolled = rollBudget(budget, nowMs)
        budget = rolled.budget
        if (rolled.suppressed > 0)
          yield* Effect.logWarning(`main event loop watchdog suppressed ${rolled.suppressed} stalls`)

        if (resumePending) {
          resumePending = false
          resumedAtMs = nowMs
        }

        const tripped = detectStorms(ledger.stormCounts(now), stormThresholds).filter(
          ({ metric }) => nowMs - (lastStormByMetric.get(metric) ?? -BUDGET_WINDOW_MS) >= BUDGET_WINDOW_MS,
        )
        if (tripped.length > 0) {
          for (const { metric } of tripped) lastStormByMetric.set(metric, nowMs)
          const storm: Storm = {
            kind: "storm",
            at: DateTime.formatIso(yield* DateTime.now),
            windowMs: BUDGET_WINDOW_MS,
            tripped,
            counts: ledger.stormCounts(now),
          }
          yield* Effect.logWarning(stormMessage(tripped))
          yield* save(storm)
        }

        if (stallMs < STALL_MS) return
        histogram.reset()
        if (suspended || nowMs - resumedAtMs < RESUME_GRACE_MS) return
        if (isSleepByElu(elu, stallMs)) return

        const stall: Stall = {
          at: DateTime.formatIso(yield* DateTime.now),
          ms: stallMs,
          spans: closestSpans(stallMs, slow),
        }
        const spent = spendBudget(budget)
        budget = spent.budget
        if (spent.report) yield* Effect.logWarning(stallMessage(stall))
        yield* save(stall)
      })

      yield* Effect.schedule(check, Schedule.spaced(CHECK_INTERVAL)).pipe(Effect.forkScoped)
    }),
  )

import { createWriteStream, type WriteStream } from "node:fs"
import { finished } from "node:stream/promises"
import { Effect, type Exit, Layer, Option, Tracer } from "effect"

const QUERY_TEXT = "db.query.text"
const PREVIEW_CHARS = 200
const STORM_WINDOW_SECONDS = 60
const SQL_WRITE_RE = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i

const preview = (value: unknown) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, PREVIEW_CHARS) : undefined

const nanosToMs = (nanos: bigint) => Number(nanos) / 1e6

export interface SlowSpan {
  readonly name: string
  readonly detail: string | undefined
  readonly ms: number
}

export interface StormCounts {
  readonly sqlQueries: number
  readonly sqlWrites: number
  readonly execGit: number
  readonly execGh: number
  readonly topRpc: { readonly method: string; readonly count: number } | null
}

interface StormBucket {
  second: number
  sqlQueries: number
  sqlWrites: number
  execGit: number
  execGh: number
  rpcByMethod: Map<string, number>
}

const makeBucket = (): StormBucket => ({
  second: -1,
  sqlQueries: 0,
  sqlWrites: 0,
  execGit: 0,
  execGh: 0,
  rpcByMethod: new Map(),
})

const slowSpan = (span: Tracer.Span, ms: number): SlowSpan => ({
  name: span.name,
  detail: preview(span.attributes.get(QUERY_TEXT)) ?? preview(span.attributes.get("command")),
  ms,
})

export class SpanLedger {
  readonly #open = new Set<Tracer.NativeSpan>()
  readonly #buckets: ReadonlyArray<StormBucket> = Array.from({ length: STORM_WINDOW_SECONDS }, makeBucket)
  #endedSinceDrain: Array<SlowSpan> = []
  readonly slowMs: number

  constructor(slowMs: number) {
    this.slowMs = slowMs
  }

  started(span: Tracer.NativeSpan) {
    this.#open.add(span)
  }

  ended(span: Tracer.NativeSpan, endTime: bigint) {
    this.#open.delete(span)
    this.#count(span, endTime)
    const ms = nanosToMs(endTime - span.startTime)
    if (ms >= this.slowMs) this.#endedSinceDrain.push(slowSpan(span, ms))
  }

  #count(span: Tracer.NativeSpan, endTime: bigint) {
    const second = Math.floor(Number(endTime / 1_000_000_000n))
    const slot = ((second % STORM_WINDOW_SECONDS) + STORM_WINDOW_SECONDS) % STORM_WINDOW_SECONDS
    const bucket = this.#buckets[slot]!
    if (bucket.second !== second) {
      bucket.second = second
      bucket.sqlQueries = 0
      bucket.sqlWrites = 0
      bucket.execGit = 0
      bucket.execGh = 0
      bucket.rpcByMethod.clear()
    }
    const query = span.attributes.get(QUERY_TEXT)
    if (typeof query === "string") {
      bucket.sqlQueries++
      if (SQL_WRITE_RE.test(query)) bucket.sqlWrites++
    }
    if (span.name === "exec git") bucket.execGit++
    else if (span.name === "exec gh") bucket.execGh++
    else if (span.name.startsWith("rpc ")) {
      const method = span.name.slice("rpc ".length)
      bucket.rpcByMethod.set(method, (bucket.rpcByMethod.get(method) ?? 0) + 1)
    }
  }

  stormCounts(now: bigint): StormCounts {
    const currentSecond = Math.floor(Number(now / 1_000_000_000n))
    let sqlQueries = 0
    let sqlWrites = 0
    let execGit = 0
    let execGh = 0
    const rpcTotals = new Map<string, number>()

    for (const bucket of this.#buckets) {
      if (bucket.second < 0) continue
      const age = currentSecond - bucket.second
      if (age < 0 || age >= STORM_WINDOW_SECONDS) continue
      sqlQueries += bucket.sqlQueries
      sqlWrites += bucket.sqlWrites
      execGit += bucket.execGit
      execGh += bucket.execGh
      for (const [method, count] of bucket.rpcByMethod) {
        rpcTotals.set(method, (rpcTotals.get(method) ?? 0) + count)
      }
    }

    let topRpc: { readonly method: string; readonly count: number } | null = null
    for (const [method, count] of rpcTotals) {
      if (topRpc === null || count > topRpc.count) topRpc = { method, count }
    }

    return { sqlQueries, sqlWrites, execGit, execGh, topRpc }
  }

  drainSlow(now: bigint): ReadonlyArray<SlowSpan> {
    const open = [...this.#open]
      .map((span) => slowSpan(span, nanosToMs(now - span.startTime)))
      .filter((span) => span.ms >= this.slowMs)
    const slow = [...this.#endedSinceDrain, ...open]
    this.#endedSinceDrain = []
    return slow
  }
}

const makeTracer = (ledger: SpanLedger, out?: WriteStream) => {
  class RecordedSpan extends Tracer.NativeSpan {
    constructor(options: ConstructorParameters<typeof Tracer.NativeSpan>[0]) {
      super(options)
      ledger.started(this)
    }

    override end(endTime: bigint, exit: Exit.Exit<unknown, unknown>) {
      super.end(endTime, exit)
      ledger.ended(this, endTime)
      if (!out) return
      const record = {
        id: this.spanId,
        parent: Option.getOrUndefined(this.parent)?.spanId,
        name: this.name,
        startMs: Number(this.startTime / 1000n) / 1000,
        ms: nanosToMs(endTime - this.startTime),
        query: preview(this.attributes.get(QUERY_TEXT)),
        command: preview(this.attributes.get("command")),
      }
      out.write(`${JSON.stringify(record)}\n`)
    }
  }

  return Tracer.make({ span: (options) => new RecordedSpan(options) })
}

export const traceLayer = (file: string | undefined, ledger: SpanLedger) => {
  if (!file) return Layer.succeed(Tracer.Tracer, makeTracer(ledger))
  const stream = Effect.acquireRelease(
    Effect.sync(() => createWriteStream(file, { flags: "a" })),
    (out) => Effect.promise(() => finished(out.end())),
  )
  return Layer.effect(
    Tracer.Tracer,
    Effect.map(stream, (out) => makeTracer(ledger, out)),
  )
}

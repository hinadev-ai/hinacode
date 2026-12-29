import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { appendStall } from "./stallLog.ts"

const dir = mkdtempSync(join(tmpdir(), "kk-stall-log-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const stall = (ms: number) => ({ at: "2026-01-01T00:00:00.000Z", ms, spans: [] })

it.effect("appends one line per stall and starts a new file once the old one is full", () =>
  Effect.gen(function* () {
    const file = join(dir, "stalls.ndjson")
    const save = appendStall(file)

    yield* save(stall(120))
    yield* save(stall(340))

    const lines = readFileSync(file, "utf8").trim().split("\n")
    expect(lines.map((line) => JSON.parse(line))).toEqual([stall(120), stall(340)])

    const full = "x".repeat(1024 * 1024)
    writeFileSync(file, full)
    yield* save(stall(560))

    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(stall(560))
    expect(readFileSync(`${file}.1`, "utf8")).toBe(full)
  }),
)

it.effect("serializes concurrent appends across the rotation boundary without losing entries", () =>
  Effect.gen(function* () {
    const file = join(dir, "concurrent-stalls.ndjson")
    const save = appendStall(file)
    writeFileSync(file, "x".repeat(1024 * 1024))

    yield* Effect.all(
      [101, 102, 103, 104, 105].map((ms) => save(stall(ms))),
      { concurrency: "unbounded", discard: true },
    )

    const lines = readFileSync(file, "utf8").trim().split("\n")
    expect(lines.map((line) => (JSON.parse(line) as { ms: number }).ms)).toStrictEqual([101, 102, 103, 104, 105])
  }),
)

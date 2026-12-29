import { afterEach, describe, expect, test, vi } from "vitest"
import { createTraySync, type TraySummary } from "./traySync.ts"

const summary = (attentionCount: number, runningCount: number, detail: string | null = null): TraySummary => ({
  attentionCount,
  runningCount,
  items: runningCount > 0 ? [{ id: "t1", title: "Fix perf", project: "hinacode", status: "working", detail }] : [],
})

describe("createTraySync", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  test("delivers runningCount changes immediately and coalesces rapid detail updates", () => {
    vi.useFakeTimers()
    const sent: Array<TraySummary> = []
    const sync = createTraySync((payload) => sent.push(payload), 750)

    sync.schedule(summary(0, 0))
    expect(sent).toHaveLength(0)
    vi.advanceTimersByTime(750)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.runningCount).toBe(0)

    sync.schedule(summary(0, 1, "Reading a.ts"))
    expect(sent).toHaveLength(2)
    expect(sent[1]?.runningCount).toBe(1)

    vi.advanceTimersByTime(200)
    sync.schedule(summary(0, 1, "Reading b.ts"))
    vi.advanceTimersByTime(200)
    sync.schedule(summary(0, 1, "Reading c.ts"))
    expect(sent).toHaveLength(2)

    vi.advanceTimersByTime(550)
    expect(sent).toHaveLength(3)
    expect(sent[2]?.items[0]?.detail).toBe("Reading c.ts")

    sync.schedule(summary(0, 1, "Reading c.ts"))
    vi.advanceTimersByTime(1000)
    expect(sent).toHaveLength(3)

    sync.schedule(summary(0, 1, "Reading d.ts"))
    vi.advanceTimersByTime(100)
    sync.schedule(summary(0, 1, "Reading c.ts"))
    vi.advanceTimersByTime(1000)
    expect(sent).toHaveLength(3)

    sync.schedule(summary(1, 0))
    expect(sent).toHaveLength(4)
    expect(sent[3]?.runningCount).toBe(0)

    sync.schedule(summary(2, 0))
    sync.cancel()
    vi.advanceTimersByTime(1000)
    expect(sent).toHaveLength(4)
  })
})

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

  test("coalesces rapid updates into one trailing sync and skips unchanged payloads", () => {
    vi.useFakeTimers()
    const sent: Array<TraySummary> = []
    const sync = createTraySync((payload) => sent.push(payload), 750)

    sync.schedule(summary(0, 1, "Reading a.ts"))
    vi.advanceTimersByTime(200)
    sync.schedule(summary(0, 1, "Reading b.ts"))
    vi.advanceTimersByTime(200)
    sync.schedule(summary(0, 1, "Reading c.ts"))
    expect(sent).toHaveLength(0)

    vi.advanceTimersByTime(350)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.items[0]?.detail).toBe("Reading c.ts")

    sync.schedule(summary(0, 1, "Reading c.ts"))
    vi.advanceTimersByTime(1000)
    expect(sent).toHaveLength(1)

    sync.schedule(summary(0, 1, "Reading d.ts"))
    vi.advanceTimersByTime(100)
    sync.schedule(summary(0, 1, "Reading c.ts"))
    vi.advanceTimersByTime(1000)
    expect(sent).toHaveLength(1)

    sync.schedule(summary(1, 0))
    sync.cancel()
    vi.advanceTimersByTime(1000)
    expect(sent).toHaveLength(1)
  })
})

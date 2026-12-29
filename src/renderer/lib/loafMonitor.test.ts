import { describe, expect, test } from "vitest"
import type { RendererStall } from "../../shared/contract.ts"
import { createLoafReporter, LOAF_STALL_MS, toRendererStall } from "./loafMonitor.ts"

describe("loafMonitor", () => {
  test("ignores frames below threshold, keeps top 3 scripts, and records route and interaction context", () => {
    expect(toRendererStall({ duration: LOAF_STALL_MS - 1 }, "2026-12-29T00:00:00.000Z")).toBeNull()

    const stall = toRendererStall(
      {
        startTime: 1000,
        duration: 145.67,
        blockingDuration: 95.44,
        styleAndLayoutStart: 1120,
        scripts: [
          { invoker: "a", invokerType: "event-listener", sourceURL: "a.js", sourceFunctionName: "fa", duration: 10 },
          {
            invoker: "b",
            invokerType: "user-callback",
            sourceURL: "b.js",
            sourceFunctionName: "fb",
            duration: 80,
            forcedStyleAndLayoutDuration: 22.3,
          },
          { invoker: "c", invokerType: "user-callback", sourceURL: "c.js", sourceFunctionName: "fc", duration: 40 },
          { invoker: "d", invokerType: "user-callback", sourceURL: "d.js", sourceFunctionName: "fd", duration: 25 },
        ],
      },
      "2026-12-29T00:00:00.000Z",
      { route: "/thread/t-1", lastInteraction: "keydown [role=combobox]" },
    )

    expect(stall).toStrictEqual({
      kind: "loaf",
      at: "2026-12-29T00:00:00.000Z",
      duration: 145.7,
      blockingDuration: 95.4,
      styleAndLayoutDuration: 25.7,
      route: "/thread/t-1",
      lastInteraction: "keydown [role=combobox]",
      scripts: [
        {
          invoker: "b",
          invokerType: "user-callback",
          sourceURL: "b.js",
          sourceFunctionName: "fb",
          duration: 80,
          forcedStyleAndLayoutDuration: 22.3,
        },
        {
          invoker: "c",
          invokerType: "user-callback",
          sourceURL: "c.js",
          sourceFunctionName: "fc",
          duration: 40,
          forcedStyleAndLayoutDuration: 0,
        },
        {
          invoker: "d",
          invokerType: "user-callback",
          sourceURL: "d.js",
          sourceFunctionName: "fd",
          duration: 25,
          forcedStyleAndLayoutDuration: 0,
        },
      ],
    })
  })

  test("rate-limits to 5 entries per minute and resets on the next window", () => {
    let clock = 1_700_000_000_000
    const sent: Array<RendererStall> = []
    const emit = createLoafReporter(
      (entry) => sent.push(entry),
      () => clock,
      () => ({ route: "/thread/t-1", lastInteraction: "pointerdown button" }),
    )

    emit(Array.from({ length: 8 }, () => ({ duration: 150 })))
    expect(sent).toHaveLength(5)
    expect(sent[0]?.route).toBe("/thread/t-1")
    expect(sent[0]?.lastInteraction).toBe("pointerdown button")

    clock += 60_000
    emit([{ duration: 200 }])
    expect(sent).toHaveLength(6)
    expect(sent.at(-1)?.duration).toBe(200)
  })

  test("preserves interaction attribution when a frame freezes longer than 1s", () => {
    const sent: Array<RendererStall> = []
    const interactionAt = 500
    const emit = createLoafReporter(
      (entry) => sent.push(entry),
      () => 1_700_000_000_000,
      (entry) => {
        const delta = (entry.startTime ?? 0) - interactionAt
        return {
          route: "/thread/abc",
          lastInteraction: delta >= -50 && delta <= 1000 ? "keydown [role=combobox]" : "",
        }
      },
    )

    emit([{ startTime: 520, duration: 1500 }])
    expect(sent).toHaveLength(1)
    expect(sent[0]?.lastInteraction).toBe("keydown [role=combobox]")
    expect(sent[0]?.route).toBe("/thread/abc")
  })
})

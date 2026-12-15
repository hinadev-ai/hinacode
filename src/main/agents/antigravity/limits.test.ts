import { describe, expect, it } from "@effect/vitest"
import { toAntigravityPlanLimits } from "./limits.ts"

const readAt = "2026-12-15T09:00:00.000Z"

const sampleStdout = JSON.stringify({
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.5,
              reset_time: "2026-12-21T18:00:00Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.58,
              reset_time: "2026-12-20T03:00:00Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.99,
              reset_time: "2026-12-15T13:24:00Z",
            },
          ],
        },
      ],
    },
  },
})

describe("toAntigravityPlanLimits", () => {
  it("normalizes group names, orders Gemini before Claude and 5h before weekly, and ignores epoch reset times", () => {
    const parsed = toAntigravityPlanLimits(sampleStdout, readAt)
    expect(parsed).toStrictEqual({
      windows: [
        {
          window: { kind: "scoped", scope: "Gemini", period: "session" },
          usedPercent: 1.0000000000000009,
          resetsAt: "2026-12-15T13:24:00.000Z",
        },
        {
          window: { kind: "scoped", scope: "Gemini", period: "weekly" },
          usedPercent: 42.00000000000001,
          resetsAt: "2026-12-20T03:00:00.000Z",
        },
        {
          window: { kind: "scoped", scope: "Claude", period: "session" },
          usedPercent: 0,
          resetsAt: null,
        },
        {
          window: { kind: "scoped", scope: "Claude", period: "weekly" },
          usedPercent: 50,
          resetsAt: "2026-12-21T18:00:00.000Z",
        },
      ],
      readAt,
    })
  })

  it("preserves plan tier when returned and returns null on non-success or empty output", () => {
    const withTier = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          tier: "AI Ultra",
          groups: [
            {
              name: "Gemini Models",
              buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 0.8 }],
            },
          ],
        },
      },
    })
    expect(toAntigravityPlanLimits(withTier, readAt)?.plan).toBe("AI Ultra")
    expect(toAntigravityPlanLimits(JSON.stringify({ status: "ERROR" }), readAt)).toBeNull()
    expect(toAntigravityPlanLimits("not json", readAt)).toBeNull()
  })
})

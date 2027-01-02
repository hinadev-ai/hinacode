import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { readOpencodePlanLimits, toOpencodePlanLimits } from "./limits.ts"

const readAt = "2026-12-15T09:00:00.000Z"

describe("toOpencodePlanLimits", () => {
  it("parses rolling, weekly, and monthly OpenCode Go usage windows", () => {
    const parsed = toOpencodePlanLimits(
      {
        usage: {
          rolling: { percent: 12, resetsAt: "2026-12-15T14:00:00Z" },
          weekly: { percent: 45, resetsAt: "2026-12-20T00:00:00Z" },
          monthly: { percent: 80, resetsAt: "2027-01-01T00:00:00Z" },
        },
      },
      readAt,
    )
    expect(parsed).toStrictEqual({
      windows: [
        {
          window: { kind: "scoped", scope: "Go", period: "session" },
          usedPercent: 12,
          resetsAt: "2026-12-15T14:00:00.000Z",
        },
        {
          window: { kind: "scoped", scope: "Go", period: "weekly" },
          usedPercent: 45,
          resetsAt: "2026-12-20T00:00:00.000Z",
        },
        {
          window: { kind: "scoped", scope: "Go", period: "monthly" },
          usedPercent: 80,
          resetsAt: "2027-01-01T00:00:00.000Z",
        },
      ],
      readAt,
      plan: "Go",
    })
  })

  it("returns null for malformed responses", () => {
    expect(toOpencodePlanLimits({}, readAt)).toBeNull()
  })
})

describe("readOpencodePlanLimits", () => {
  it.effect("reads key from OPENCODE_AUTH_CONTENT and returns null on 403", () =>
    Effect.gen(function* () {
      const env = {
        OPENCODE_AUTH_CONTENT: JSON.stringify({ "opencode-go": { type: "api", key: "go-secret" } }),
        OPENCODE_DB: ":memory:",
      }
      const ok = yield* readOpencodePlanLimits(
        env,
        async () =>
          new Response(
            JSON.stringify({
              usage: {
                rolling: { percent: 5, resetsAt: "2026-12-15T14:00:00Z" },
                weekly: { percent: 10, resetsAt: "2026-12-20T00:00:00Z" },
                monthly: { percent: 20, resetsAt: "2027-01-01T00:00:00Z" },
              },
            }),
            { status: 200 },
          ),
      )
      expect(ok?.plan).toBe("Go")
      expect(ok?.windows).toHaveLength(3)

      const forbidden = yield* readOpencodePlanLimits(env, async () => new Response(null, { status: 403 }))
      expect(forbidden).toBeNull()
    }),
  )
})

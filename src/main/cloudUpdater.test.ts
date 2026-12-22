import { describe, expect, it } from "@effect/vitest"
import { isIdle } from "./cloudUpdater.ts"

describe("isIdle", () => {
  const thread = { status: "idle", queue: [] } as const
  it.each([
    ["a running turn", { threads: [{ ...thread, status: "running" as const }], worktrees: [], terminals: [] }],
    [
      "a turn awaiting approval",
      { threads: [{ ...thread, status: "awaiting_approval" as const }], worktrees: [], terminals: [] },
    ],
    ["a queued message", { threads: [{ ...thread, queue: [{}] as never }], worktrees: [], terminals: [] }],
    ["a setup script", { threads: [thread], worktrees: [{ status: "preparing" as const }], terminals: [] }],
    ["a running terminal", { threads: [thread], worktrees: [], terminals: [{ status: "running" as const }] }],
  ])("is busy with %s", (_, state) => expect(isIdle(state)).toBe(false))

  it("is idle with nothing in progress", () =>
    expect(isIdle({ threads: [thread], worktrees: [{ status: "ready" }], terminals: [{ status: "exited" }] })).toBe(
      true,
    ))
})

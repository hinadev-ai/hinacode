import { describe, expect, it } from "vitest"
import type { AgentEvent } from "@shared/agent.ts"
import { pullRequestAlert, threadAlert } from "./thread-alerts"

describe("threadAlert", () => {
  it("keeps only the first line of a failure", () => {
    expect(threadAlert({ type: "turn_failed", message: "Process exited\n  at spawn\n  at run" })).toEqual({
      kind: "failed",
      body: "Failed: Process exited",
    })
  })

  it("raises nothing for a turn the user stopped", () => {
    expect(threadAlert({ type: "turn_failed", message: "Interrupted", stopped: true } as AgentEvent)).toBeNull()
  })
})

describe("pullRequestAlert", () => {
  const url = "https://github.com/o/r/pull/7"

  it("names the pull request and the failing check at the CI limit", () => {
    expect(pullRequestAlert({ url, reason: "ciLimit", check: "CI / test" })).toEqual({
      kind: "needsInput",
      body: "#7 failed CI 3 times in a row: CI / test",
    })
  })

  it("says why watching ended", () => {
    expect(pullRequestAlert({ url, reason: "unreadable", check: null }).body).toBe(
      "Stopped watching #7 because it could not be read",
    )
  })
})

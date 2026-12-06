import { describe, expect, it } from "vitest"
import type { AgentEvent } from "@shared/agent.ts"
import { threadAlert } from "./thread-alerts"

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

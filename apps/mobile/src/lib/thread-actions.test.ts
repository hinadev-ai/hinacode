import type { Thread, ThreadStatus } from "@shared/domain.ts"
import { describe, expect, it } from "vitest"
import { botChatActions } from "./thread-actions"

const chat = (status: ThreadStatus) =>
  ({ id: "t1", status, provider: "claude", pinnedAt: null, settledAt: null }) as unknown as Thread
const names = (status: ThreadStatus) => botChatActions(chat(status), true).map((action) => action.name)

describe("botChatActions", () => {
  it("offers a reset for an idle chat", () => {
    expect(names("idle")).toContain("reset")
  })

  it("offers no reset while the bot works, before it starts, or once archived", () => {
    for (const status of ["running", "awaiting_approval", "draft", "archived"] as const) {
      expect(names(status)).not.toContain("reset")
    }
  })
})

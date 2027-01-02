import type { Thread, ThreadStatus } from "@shared/domain.ts"
import { describe, expect, it } from "vitest"
import { botChatActions } from "./thread-actions"

const chat = (status: ThreadStatus) =>
  ({ id: "t1", status, provider: "claude", pinnedAt: null, settledAt: null }) as unknown as Thread
const names = (status: ThreadStatus) => botChatActions(chat(status), true).map((action) => action.name)

describe("botChatActions", () => {
  it("offers a reset once the chat has started, also while it works", () => {
    for (const status of ["idle", "running", "awaiting_approval"] as const) expect(names(status)).toContain("reset")
  })

  it("archives and restores the conversation, but does not pin or settle it", () => {
    expect(names("idle")).toContain("archive")
    expect(names("archived")).toContain("unarchive")
    for (const name of ["pin", "settle"]) expect(names("idle")).not.toContain(name)
  })

  it("offers no reset before the chat starts or once archived", () => {
    for (const status of ["draft", "archived"] as const) {
      expect(names(status)).not.toContain("reset")
    }
  })
})

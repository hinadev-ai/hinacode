import { describe, expect, test } from "vitest"
import { accessBehavior } from "./access.ts"

describe("accessBehavior", () => {
  test("Claude's auto mode approves safe actions only on a model that has auto mode", () => {
    expect(accessBehavior("claude", "auto", { autoMode: true })).toBe("autoApprovesSafeActions")
    expect(accessBehavior("claude", "auto", { autoMode: false })).toBe("acceptEdits")
    expect(accessBehavior("claude", "auto", undefined)).toBe("acceptEdits")
  })
})

import { expect, test } from "vitest"
import { forwardedRuns } from "./projectMessage.ts"

const message = (id: string, role: "user" | "assistant", text: string | null, completedAt: string | null = "now") => ({
  id,
  role,
  completedAt,
  parts: text === null ? [] : [{ type: "text" as const, text }],
})

test("counts a run across the blank replies that steering leaves", () => {
  const runs = forwardedRuns([
    message("project-msg-1", "user", "Draft it"),
    message("a-1", "assistant", null),
    message("project-msg-2", "user", "Keep it short"),
    message("a-2", "assistant", "On it"),
    message("project-msg-3", "user", "Add a title"),
    message("user-1", "user", "I typed this"),
  ])
  expect([...runs]).toEqual([
    ["project-msg-2", 2],
    ["project-msg-3", 1],
  ])
})

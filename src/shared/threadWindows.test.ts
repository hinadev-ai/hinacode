import { expect, test } from "@effect/vitest"
import { threadIdOfWindowEntry, threadWindowEntry } from "./threadWindows.ts"

test("a thread window entry names its thread and nothing else does", () => {
  expect(threadIdOfWindowEntry(threadWindowEntry("t 1/2"))).toBe("t 1/2")
  expect(threadIdOfWindowEntry("/thread/t1/pull-request?url=x")).toBeNull()
  expect(threadIdOfWindowEntry("/thread/%E0")).toBeNull()
  expect(threadIdOfWindowEntry(null)).toBeNull()
})

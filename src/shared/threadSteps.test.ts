import { expect, test } from "vitest"
import type { ThreadTodo } from "./domain.ts"
import { currentStep, stepProgress } from "./threadSteps.ts"

const steps = (...statuses: ReadonlyArray<ThreadTodo["status"]>): ReadonlyArray<ThreadTodo> =>
  statuses.map((status, index) => ({ text: `Step ${index + 1}`, status }))

test("shows one dot per step, and five for a longer list", () => {
  expect(stepProgress(steps("completed", "in_progress", "pending"))).toEqual({ done: 1, dots: 3, solid: 1 })
  const long = steps(...Array.from({ length: 9 }, () => "completed" as const), "pending")
  expect(stepProgress(long)).toEqual({ done: 9, dots: 5, solid: 4 })
})

test("counts a cancelled step as done", () => {
  expect(stepProgress(steps("cancelled", "completed"))).toEqual({ done: 2, dots: 2, solid: 2 })
})

test("names the running step, or else the next one", () => {
  expect(currentStep(steps("completed", "pending", "in_progress"))?.text).toBe("Step 3")
  expect(currentStep(steps("completed", "pending", "pending"))?.text).toBe("Step 2")
  expect(currentStep(steps("completed"))).toBeUndefined()
})

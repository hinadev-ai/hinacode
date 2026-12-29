import { expect, test } from "vitest"
import { projectNeedsYou, projectStatus } from "./projectOverviews.ts"

test.each([
  ["awaiting_approval", 2, 1, { state: "awaiting_approval", threads: 0 }, true],
  ["running", 2, 1, { state: "awaiting_approval", threads: 2 }, true],
  ["unseen_completed", 1, 0, { state: "awaiting_approval", threads: 1 }, true],
  ["unseen_completed", 0, 3, { state: "unseen_completed", threads: 0 }, true],
  ["running", 0, 3, { state: "running", threads: 0 }, false],
  ["idle", 0, 3, { state: "running", threads: 3 }, false],
  ["idle", 0, 0, { state: "idle", threads: 0 }, false],
] as const)("a %s conversation with %i waiting and %i working threads", (chat, waiting, working, status, needsYou) => {
  expect(projectStatus(chat, { waiting, working })).toStrictEqual(status)
  expect(projectNeedsYou({ status })).toBe(needsYou)
})

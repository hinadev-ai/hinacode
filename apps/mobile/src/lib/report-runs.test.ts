import { expect, test } from "vitest"
import { reportRuns } from "./report-runs"

test("joins neighbouring reports into the oldest one's cell", () => {
  const { cells, runs } = reportRuns(["bot-worker-4", "reply", "bot-worker-3", "bot-worker-2", "bot-worker-1", "typed"])
  expect(cells).toEqual(["bot-worker-4", "reply", "bot-worker-1", "typed"])
  expect(runs.get("bot-worker-1")).toEqual(["bot-worker-1", "bot-worker-2", "bot-worker-3"])
  expect(runs.get("bot-worker-4")).toEqual(["bot-worker-4"])
  expect(runs.has("reply")).toBe(false)
})

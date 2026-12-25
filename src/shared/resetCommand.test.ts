import { expect, test } from "vitest"
import { isResetCommand, resetCommand, withResetCommand } from "./resetCommand.ts"

test("recognizes only a message that is the command", () => {
  expect(["/reset", " /reset \n", "/reset now"].map(isResetCommand)).toStrictEqual([true, true, true])
  expect(["/resets", "run /reset", "reset", "/reset-db"].map(isResetCommand)).toStrictEqual([
    false,
    false,
    false,
    false,
  ])
})

test("replaces an agent's own /reset and keeps its other commands", () => {
  const own = { ...resetCommand("theirs"), builtin: true }
  const skill = { ...own, trigger: "$" as const }
  const compact = { ...own, name: "compact" }
  expect(withResetCommand([own, skill, compact], "ours")).toStrictEqual([resetCommand("ours"), skill, compact])
})

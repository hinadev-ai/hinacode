import { expect, test } from "@effect/vitest"
import { vi } from "vitest"
import { selectOpenPaths, useChanges } from "./changes.ts"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined }))

const openPaths = (threadId: string, scope: "worktree" | "turn") =>
  Object.entries(selectOpenPaths(threadId, scope)(useChanges.getState())).flatMap(([path, open]) =>
    open ? [path] : [],
  )

test("each thread and scope keeps its own open files", () => {
  const { setOpen } = useChanges.getState()
  setOpen("a", "worktree", ["one.ts", "two.ts"], true)
  setOpen("a", "turn", ["two.ts"], true)
  setOpen("b", "worktree", ["three.ts"], true)
  expect(openPaths("a", "worktree")).toEqual(["one.ts", "two.ts"])
  expect(openPaths("a", "turn")).toEqual(["two.ts"])
  expect(openPaths("b", "worktree")).toEqual(["three.ts"])
})

test("a refresh of a small diff opens new files and leaves a closed one closed", () => {
  const { openUndecided, setOpen } = useChanges.getState()
  openUndecided("c", "worktree", ["one.ts", "two.ts"])
  setOpen("c", "worktree", ["one.ts"], false)
  openUndecided("c", "worktree", ["one.ts", "two.ts", "three.ts"])
  expect(openPaths("c", "worktree")).toEqual(["two.ts", "three.ts"])
})

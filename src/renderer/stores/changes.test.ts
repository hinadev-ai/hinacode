import { expect, test } from "@effect/vitest"
import { vi } from "vitest"
import { saveOpenEdits, selectCommentForms, selectOpenPaths, useChanges } from "./changes.ts"
import { useDrafts } from "./drafts.ts"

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

const openEdits = (threadId: string) => {
  useDrafts.getState().addComment(threadId, {
    id: "c-1",
    path: "cart.ts",
    startLine: 1,
    endLine: 1,
    code: "let sum = 0",
    body: "first",
  })
  for (const scope of ["worktree", "turn"] as const)
    useChanges.getState().openCommentForm(threadId, scope, {
      id: `${threadId}-${scope}`,
      target: { kind: "edit", commentId: "c-1", savedBody: "first" },
      held: { file: { path: "cart.ts", status: "modified" }, patch: "" },
    })
}

const commentBodies = (threadId: string) =>
  useDrafts.getState().byThreadId[threadId]?.comments.map((comment) => comment.body)

test("an edit left open does not replace text saved after it was opened", () => {
  openEdits("d")
  const { typeComment, closeCommentForm } = useChanges.getState()
  typeComment("d-worktree", "abandoned")
  typeComment("d-turn", "saved")
  useDrafts.getState().updateComment("d", "c-1", "saved")
  closeCommentForm("d", "turn", "cart.ts")
  saveOpenEdits("d")
  expect(commentBodies("d")).toEqual(["saved"])
  expect(selectCommentForms("d", "worktree")(useChanges.getState())).toEqual({})
})

test("of two open edits of one comment, the text typed last is saved", () => {
  const { typeComment } = useChanges.getState()
  openEdits("e")
  typeComment("e-worktree", "from worktree")
  typeComment("e-turn", "from turn")
  saveOpenEdits("e")
  expect(commentBodies("e")).toEqual(["from turn"])

  openEdits("f")
  typeComment("f-worktree", "from worktree")
  typeComment("f-turn", "from turn")
  typeComment("f-worktree", "from worktree again")
  saveOpenEdits("f")
  expect(commentBodies("f")).toEqual(["from worktree again"])
})

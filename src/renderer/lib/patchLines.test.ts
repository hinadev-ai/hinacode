import { expect, test } from "vitest"
import { commentLines, isOnPatch, patchLines, preferCurrentSide } from "./patchLines.ts"

const PATCH = `diff --git a/a.txt b/a.txt
--- a/a.txt
+++ b/a.txt
@@ -1,3 +1,4 @@
 one
-two
+2
 three
+four
@@ -10,2 +11,2 @@
 ten
-eleven
+ELEVEN
\\ No newline at end of file`

test("reads the new side's lines, skipping removed ones", () => {
  expect(patchLines(PATCH, "RIGHT", 1, 4)).toBe("one\n2\nthree\nfour")
})

test("reads the old side's lines, skipping added ones", () => {
  expect(patchLines(PATCH, "LEFT", 2, 3)).toBe("two\nthree")
})

test("finds lines in a later hunk and ignores the no newline marker", () => {
  expect(patchLines(PATCH, "RIGHT", 12, 12)).toBe("ELEVEN")
  expect(patchLines(PATCH, "LEFT", 11, 11)).toBe("eleven")
})

test("only a selection with a removed line stays on the old side", () => {
  expect(preferCurrentSide(PATCH, { side: "LEFT", startLine: 10, endLine: 10 })).toEqual({
    side: "RIGHT",
    startLine: 11,
    endLine: 11,
  })
  const removed = { side: "LEFT", startLine: 10, endLine: 11 } as const
  expect(preferCurrentSide(PATCH, removed)).toEqual(removed)
})

test("a comment leaves its line once other code is there", () => {
  const comment = {
    id: "c1",
    path: "a.txt",
    body: "why",
    ...commentLines(PATCH, { side: "RIGHT", startLine: 2, endLine: 3 }),
  }
  expect(isOnPatch(PATCH, comment)).toBe(true)
  expect(isOnPatch(PATCH.replace("+2", "+TWO"), comment)).toBe(false)
  expect(isOnPatch(PATCH, { ...comment, startLine: 40, endLine: 41 })).toBe(false)
})

test("a range on the old side says when it also covers lines that are still there", () => {
  expect(commentLines(PATCH, { side: "LEFT", startLine: 2, endLine: 2 })).not.toHaveProperty("partlyRemoved")
  expect(commentLines(PATCH, { side: "LEFT", startLine: 2, endLine: 3 })).toMatchObject({
    side: "LEFT",
    partlyRemoved: true,
    code: "two\nthree",
  })
})

const addedFile = (lines: ReadonlyArray<string>) =>
  `diff --git a/store.ts b/store.ts\n--- /dev/null\n+++ b/store.ts\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}\n`).join("")}`

test("a comment leaves its line when the same code there belongs to something else", () => {
  const save = ["function save() {", "  write()", "}"]
  const comment = {
    id: "c1",
    path: "store.ts",
    body: "return the result",
    ...commentLines(addedFile(save), { side: "RIGHT", startLine: 3, endLine: 3 }),
  }
  expect(isOnPatch(addedFile(save), comment)).toBe(true)
  expect(isOnPatch(addedFile(["function load() {", "  read()", "}", ...save]), comment)).toBe(false)
  const { before: _before, after: _after, ...older } = comment
  expect(isOnPatch(addedFile(save), older)).toBe(true)
})

import { expect, test } from "@effect/vitest"
import { isBinaryPatch, lineCounts } from "./patch.ts"

test("counts added and removed lines across files, skipping the file headers", () => {
  const patch = [
    "diff --git a/a.ts b/a.ts",
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -1,2 +1,2 @@",
    "-old",
    "+new",
    "+++counter",
    " same",
    "diff --git a/b.ts b/b.ts",
    "--- /dev/null",
    "+++ b/b.ts",
    "+one",
  ].join("\n")
  expect(lineCounts(patch)).toStrictEqual({ added: 3, removed: 1 })
})

test("tells a binary file's patch from a text one that mentions binary files", () => {
  const binary = [
    "diff --git a/logo.png b/logo.png",
    "index 45b983b..d5d0b8b 100644",
    "Binary files a/logo.png and b/logo.png differ",
  ]
  const text = [
    "diff --git a/notes.md b/notes.md",
    "--- a/notes.md",
    "+++ b/notes.md",
    "@@ -0,0 +1 @@",
    "+Binary files a/x and b/x differ",
  ]
  expect(isBinaryPatch(binary.join("\n"))).toBe(true)
  expect(isBinaryPatch(text.join("\n"))).toBe(false)
})

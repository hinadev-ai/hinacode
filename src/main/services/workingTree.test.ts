import { Schema } from "effect"
import { expect, it } from "vitest"
import { TurnTrees } from "./workingTree.ts"

const decode = Schema.decodeUnknownSync(TurnTrees)
const encode = Schema.encodeSync(TurnTrees)

it.each(["4b825dc642cb6eb9a060e54bf8d69288fbee4904", "1234567890123456789012345678901234567890"])(
  "reads the bare tree %s as one repository's tree and writes it back unchanged",
  (tree) => {
    expect(decode(tree)).toStrictEqual({ _tag: "single", tree })
    expect(encode(decode(tree))).toBe(tree)
  },
)

it("reads and writes a tree per repository", () => {
  const stored = JSON.stringify({ api: "a".repeat(40), web: "b".repeat(40) })
  expect(decode(stored)).toStrictEqual({ _tag: "repositories", trees: { api: "a".repeat(40), web: "b".repeat(40) } })
  expect(encode(decode(stored))).toBe(stored)
})

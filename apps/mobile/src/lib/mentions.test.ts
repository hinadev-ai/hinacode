import { expect, test } from "vitest"
import { linkMentions, mentionHref, mentionOfHref, plainMentions } from "./mentions"

const names = {
  threads: { t1: "Fix login", t2: "[WIP] See https://example.com/a_b", t3: "" },
  artifacts: { a1: "登入流程" },
}

test("shows titles, and a neutral label for what the phone does not know", () => {
  expect(plainMentions("Ask @thread:t1 about @artifact:a1.", names)).toBe("Ask @Fix login about @登入流程.")
  expect(plainMentions("@artifact:toString", names)).toBe("an artifact")
  expect(plainMentions("@thread:t3 @thread:gone @artifact:gone @terminal:x1 @secret:API_KEY", names)).toBe(
    "@Untitled a thread an artifact a terminal API_KEY",
  )
})

test("links known mentions in Markdown and escapes their titles", () => {
  expect(linkMentions("See @thread:t2, then @thread:gone.", names)).toBe(
    `See [\\@\\[WIP\\] See https\\:\\/\\/example\\.com\\/a\\_b](${mentionHref({ kind: "thread", id: "t2" })}), then a thread.`,
  )
})

test("links a mention that is alone in a code span, and leaves other code as it is", () => {
  const link = `[\\@Fix login](${mentionHref({ kind: "thread", id: "t1" })})`
  expect(linkMentions("`@thread:t1` is done", names)).toBe(`${link} is done`)
  expect(linkMentions("run `open @thread:t1`", names)).toBe("run `open @thread:t1`")
  expect(linkMentions("```\n@thread:t1\n```", names)).toBe("```\n@thread:t1\n```")
})

test("does not put a link inside a link", () => {
  expect(linkMentions("[about @thread:t1](https://example.com)", names)).toBe(
    "[about \\@Fix login](https://example.com)",
  )
})

test("keeps Markdown around a mention whole", () => {
  expect(linkMentions("[See `foo` and @thread:t1](https://example.com)", names)).toBe(
    "[See `foo` and \\@Fix login](https://example.com)",
  )
  expect(linkMentions("`` `@thread:t1` ``", names)).toBe("`` `@thread:t1` ``")
  expect(linkMentions("[[WIP] about @thread:t1](https://example.com)", names)).toBe(
    "[[WIP] about \\@Fix login](https://example.com)",
  )
  expect(linkMentions("[about @thread:t1][ref]", names)).toBe("[about \\@Fix login][ref]")
  expect(linkMentions("https://example.com/@thread:t1", names)).toBe("https://example.com/@thread:t1")
  expect(linkMentions("@secret:---", names)).toBe("\\-\\-\\-")
})

test("reads back only its own links", () => {
  expect(mentionOfHref(mentionHref({ kind: "artifact", id: "a1" }))).toEqual({ kind: "artifact", id: "a1" })
  expect(mentionOfHref("https://example.com/@thread:t1")).toBeNull()
  expect(mentionOfHref("src/main.ts")).toBeNull()
})

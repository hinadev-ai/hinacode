import { expect, test } from "vitest"
import { linkMentions, mentionHref, mentionOfHref, plainMentions } from "./mentions"

const names = {
  threads: { t1: { title: "Fix login" }, t2: { title: "Use [v2] *now*" }, t3: { title: "" } },
  artifacts: { a1: { title: "登入流程" } },
}

test("shows titles, and a neutral label for what the phone does not know", () => {
  expect(plainMentions("Ask @thread:t1 about @artifact:a1.", names)).toBe("Ask @Fix login about @登入流程.")
  expect(plainMentions("@thread:t3 @thread:gone @artifact:gone @terminal:x1 @secret:API_KEY", names)).toBe(
    "@Untitled a thread an artifact a terminal API_KEY",
  )
})

test("links known mentions in Markdown and escapes their titles", () => {
  expect(linkMentions("See @thread:t2, then @thread:gone.", names)).toBe(
    `See [@Use \\[v2\\] \\*now\\*](${mentionHref({ kind: "thread", id: "t2" })}), then a thread.`,
  )
})

test("links a mention that is alone in a code span, and leaves other code as it is", () => {
  const link = `[@Fix login](${mentionHref({ kind: "thread", id: "t1" })})`
  expect(linkMentions("`@thread:t1` is done", names)).toBe(`${link} is done`)
  expect(linkMentions("run `open @thread:t1`", names)).toBe("run `open @thread:t1`")
  expect(linkMentions("```\n@thread:t1\n```", names)).toBe("```\n@thread:t1\n```")
})

test("does not put a link inside a link", () => {
  expect(linkMentions("[about @thread:t1](https://example.com)", names)).toBe(
    "[about @Fix login](https://example.com)",
  )
})

test("reads back only its own links", () => {
  expect(mentionOfHref(mentionHref({ kind: "artifact", id: "a1" }))).toEqual({ kind: "artifact", id: "a1" })
  expect(mentionOfHref("https://example.com/@thread:t1")).toBeNull()
  expect(mentionOfHref("src/main.ts")).toBeNull()
})

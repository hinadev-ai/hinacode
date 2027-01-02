import { describe, expect, it } from "vitest"
import { PENDING_LINK_HREF, splitStreamingBlocks, stabilizeStreamingTail } from "./streamingMarkdown.ts"

describe("splitStreamingBlocks", () => {
  it("splits completed top-level blocks from the active tail", () => {
    const result = splitStreamingBlocks("# Title\n\nFirst paragraph.\n\nSecond para")
    expect(result).toEqual({
      settled: ["# Title", "First paragraph."],
      tail: "Second para",
      wholeDocument: false,
      shallowestHeading: 1,
    })
  })

  it("never splits inside an open or multi-paragraph code fence", () => {
    const text = "Intro.\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\nAfter"
    const result = splitStreamingBlocks(text)
    expect(result.settled).toEqual(["Intro.", "```ts\nconst a = 1\n\nconst b = 2\n```"])
    expect(result.tail).toBe("After")
  })

  it("keeps loose lists together in one block", () => {
    const text = "1. First\n\n2. Second\n\nParagraph after"
    const result = splitStreamingBlocks(text)
    expect(result.settled).toEqual(["1. First\n\n2. Second"])
    expect(result.tail).toBe("Paragraph after")
  })

  it("keeps indented list continuations with their list", () => {
    const text = "- First\n\n  continuation line\n\nNext paragraph"
    const result = splitStreamingBlocks(text)
    expect(result.settled).toEqual(["- First\n\n  continuation line"])
    expect(result.tail).toBe("Next paragraph")
  })

  it("falls back to whole document when reference definitions or footnotes appear", () => {
    const refDoc = "[Forward][later]\n\nBody.\n\n[later]: https://example.com/later"
    expect(splitStreamingBlocks(refDoc)).toMatchObject({
      settled: [],
      tail: refDoc,
      wholeDocument: true,
    })

    const footnoteDoc = "A claim[^1].\n\n[^1]: Source."
    expect(splitStreamingBlocks(footnoteDoc)).toMatchObject({
      settled: [],
      tail: footnoteDoc,
      wholeDocument: true,
    })
  })

  it("falls back to whole document for HTML comments and block HTML, but not inline kbd", () => {
    const withComment = "Before\n\n<!-- codesmith:footer -->\nAfter"
    expect(splitStreamingBlocks(withComment).wholeDocument).toBe(true)

    const withDetails = "Before\n\n<details><summary>More</summary>\n\nBody\n</details>"
    expect(splitStreamingBlocks(withDetails).wholeDocument).toBe(true)

    const withKbd = "Press <kbd>Cmd</kbd>.\n\nSecond paragraph"
    expect(splitStreamingBlocks(withKbd)).toMatchObject({
      settled: ["Press <kbd>Cmd</kbd>."],
      tail: "Second paragraph",
      wholeDocument: false,
    })
  })

  it("tracks shallowest heading depth across blocks while ignoring hashes inside code fences", () => {
    const text = "```bash\n# comment\n```\n\n## Section\n\n### Detail"
    const result = splitStreamingBlocks(text)
    expect(result.shallowestHeading).toBe(2)
    expect(result.settled).toEqual(["```bash\n# comment\n```", "## Section"])
    expect(result.tail).toBe("### Detail")
  })
})

describe("stabilizeStreamingTail", () => {
  it("holds back an empty opening code fence and partial closing fences", () => {
    expect(stabilizeStreamingTail("```ts")).toBe("")
    expect(stabilizeStreamingTail("Intro\n\n```ts\n")).toBe("Intro")
    expect(stabilizeStreamingTail("```ts\nconst x = 1")).toBe("```ts\nconst x = 1")
    expect(stabilizeStreamingTail("```ts\nconst x = 1\n``")).toBe("```ts\nconst x = 1")
    expect(stabilizeStreamingTail("```ts\nconst x = 1\n`")).toBe("```ts\nconst x = 1")
  })

  it("holds back unconfirmed table headers and partial delimiter rows", () => {
    expect(stabilizeStreamingTail("| Name | Value |")).toBe("")
    expect(stabilizeStreamingTail("| Name | Value |\n| ---")).toBe("")
    expect(stabilizeStreamingTail("| Name | Value |\n| --- | --- |\n| answer | 4")).toBe(
      "| Name | Value |\n| --- | --- |\n| answer | 4",
    )
    expect(stabilizeStreamingTail("| Name | Value |\n| --- | --- |\n|")).toBe("| Name | Value |\n| --- | --- |")
  })

  it("holds back lone block markers and potential setext underlines", () => {
    expect(stabilizeStreamingTail("## ")).toBe("")
    expect(stabilizeStreamingTail("- ")).toBe("")
    expect(stabilizeStreamingTail("1. ")).toBe("")
    expect(stabilizeStreamingTail("- [ ] ")).toBe("")
    expect(stabilizeStreamingTail("> ")).toBe("")
    expect(stabilizeStreamingTail("``")).toBe("")
    expect(stabilizeStreamingTail("Paragraph\n---")).toBe("Paragraph")
    expect(stabilizeStreamingTail("Paragraph\n==")).toBe("Paragraph")
  })

  it("closes dangling inline code, bold, italic, and strikethrough without breaking intraword underscores or bullets", () => {
    expect(stabilizeStreamingTail("Use `foo")).toBe("Use `foo`")
    expect(stabilizeStreamingTail("Use ``foo")).toBe("Use ``foo``")
    expect(stabilizeStreamingTail("Use `")).toBe("Use")
    expect(stabilizeStreamingTail("This is **bold")).toBe("This is **bold**")
    expect(stabilizeStreamingTail("This is **bold*")).toBe("This is **bold**")
    expect(stabilizeStreamingTail("This is **")).toBe("This is")
    expect(stabilizeStreamingTail("This is ~~gone")).toBe("This is ~~gone~~")
    expect(stabilizeStreamingTail("Keep snake_case_var intact")).toBe("Keep snake_case_var intact")
    expect(stabilizeStreamingTail("* list item")).toBe("* list item")
    expect(stabilizeStreamingTail("2 * 3 equals 6")).toBe("2 * 3 equals 6")
  })

  it("rewrites incomplete inline links to a pending target and hides incomplete images and HTML tags", () => {
    expect(stabilizeStreamingTail("See [docs](https://ex")).toBe(`See [docs](${PENDING_LINK_HREF})`)
    expect(stabilizeStreamingTail("Keep [Forward][later]")).toBe("Keep [Forward][later]")
    expect(stabilizeStreamingTail("Pic ![alt](https://ex")).toBe("Pic ")
    expect(stabilizeStreamingTail("Press <kbd")).toBe("Press ")
    expect(stabilizeStreamingTail("Note <!-- pend")).toBe("Note ")
  })
})

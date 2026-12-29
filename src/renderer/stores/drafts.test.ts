import { beforeEach, describe, expect, test } from "@effect/vitest"
import type { Attachment } from "../../shared/domain.ts"
import { emptyDraft, hasContent, type LineComment, useDrafts } from "./drafts.ts"

const attachment = (id: string): Attachment => ({
  id,
  name: `${id}.png`,
  path: `/tmp/${id}.png`,
  mime: "image/png",
  kind: "image",
  bytes: 1,
})

const comment = (id: string, body = "rename"): LineComment => ({
  id,
  path: "src/a.ts",
  startLine: 1,
  endLine: 2,
  code: "a\nb",
  body,
})

const draftOf = (threadId: string) => useDrafts.getState().byThreadId[threadId] ?? emptyDraft

describe("useDrafts", () => {
  beforeEach(() => useDrafts.setState({ byThreadId: {} }))

  test("keeps a draft per thread", () => {
    const { setText, addAttachments } = useDrafts.getState()
    setText("a", "hello")
    addAttachments("a", [attachment("x")])
    expect(draftOf("a")).toStrictEqual({
      text: "hello",
      attachments: [attachment("x")],
      workspace: null,
      comments: [],
      quotes: [],
      raceContenders: [],
    })
    expect(draftOf("b")).toStrictEqual(emptyDraft)
  })

  test("a draft has content once it holds something to send", () => {
    expect(hasContent(emptyDraft)).toBe(false)
    expect(hasContent({ ...emptyDraft, text: "  \n" })).toBe(false)
    expect(hasContent({ ...emptyDraft, workspace: { mode: "worktree", ref: "main" } })).toBe(false)
    expect(hasContent({ ...emptyDraft, text: "hello" })).toBe(true)
    expect(hasContent({ ...emptyDraft, attachments: [attachment("x")] })).toBe(true)
    expect(hasContent({ ...emptyDraft, comments: [comment("x")] })).toBe(true)
  })

  test("appendBlock puts the block on its own lines after the draft", () => {
    const { setText, appendBlock } = useDrafts.getState()
    appendBlock("a", "```text\nok\n```")
    expect(draftOf("a").text).toBe("```text\nok\n```\n")
    setText("b", "why did this fail? ")
    appendBlock("b", "```text\nexit 1\n```")
    expect(draftOf("b").text).toBe("why did this fail?\n```text\nexit 1\n```\n")
  })

  test("a quoted reply alone is something to send, and blank selections add nothing", () => {
    const { addQuote } = useDrafts.getState()
    addQuote("a", "   \n\t")
    expect(useDrafts.getState().byThreadId["a"]).toBeUndefined()
    addQuote("a", "keep the retry")
    expect(draftOf("a").quotes.map((quote) => quote.text)).toStrictEqual(["keep the retry"])
    expect(hasContent(draftOf("a"))).toBe(true)
  })

  test("take empties the draft and returns what was in it", () => {
    const { setText, addAttachments, take } = useDrafts.getState()
    setText("a", "hello")
    addAttachments("a", [attachment("x")])
    expect(take("a")).toStrictEqual({
      text: "hello",
      attachments: [attachment("x")],
      workspace: null,
      comments: [],
      quotes: [],
      raceContenders: [],
    })
    expect(draftOf("a")).toStrictEqual(emptyDraft)
  })

  test("text typed while a send is pending survives the send", () => {
    const { setText, take } = useDrafts.getState()
    setText("a", "first")
    take("a")
    setText("a", "second")
    expect(draftOf("a").text).toBe("second")
  })

  test("restore puts a failed send back in front of anything typed since", () => {
    const { setText, addAttachments, take, restore } = useDrafts.getState()
    setText("a", "first")
    addAttachments("a", [attachment("x")])
    const sent = take("a")
    setText("a", "second")
    addAttachments("a", [attachment("y")])
    restore("a", sent)
    expect(draftOf("a")).toStrictEqual({
      text: "first\nsecond",
      attachments: [attachment("x"), attachment("y")],
      workspace: null,
      comments: [],
      quotes: [],
      raceContenders: [],
    })
  })

  test("removing the last content and discarding both drop the entry", () => {
    const { setText, addAttachments, removeAttachment, discard } = useDrafts.getState()
    setText("a", "hello")
    setText("a", "")
    addAttachments("b", [attachment("x")])
    removeAttachment("b", "x")
    setText("c", "hello")
    discard("c")
    expect(useDrafts.getState().byThreadId).toStrictEqual({})
  })

  test("comments are added, edited, removed, and leave and come back with the draft", () => {
    const { addComment, updateComment, removeComment, take, restore } = useDrafts.getState()
    addComment("a", comment("x"))
    addComment("a", comment("y"))
    updateComment("a", "x", "rename to b")
    removeComment("a", "y")
    expect(draftOf("a").comments).toStrictEqual([comment("x", "rename to b")])
    const sent = take("a")
    addComment("a", comment("z"))
    restore("a", sent)
    expect(draftOf("a").comments).toStrictEqual([comment("x", "rename to b"), comment("z")])
    removeComment("a", "x")
    removeComment("a", "z")
    expect(useDrafts.getState().byThreadId).toStrictEqual({})
  })

  test("bumps revisionByThreadId only for external text mutations, not editor echoes", () => {
    useDrafts.setState({ byThreadId: {}, revisionByThreadId: {} })
    const { setText, appendText, take } = useDrafts.getState()

    setText("a", "h", { fromEditor: true })
    setText("a", "he", { fromEditor: true })
    expect(useDrafts.getState().revisionByThreadId["a"]).toBeUndefined()

    appendText("a", "world")
    expect(useDrafts.getState().revisionByThreadId["a"]).toBe(1)

    take("a")
    expect(useDrafts.getState().revisionByThreadId["a"]).toBe(2)
  })
})

import { describe, expect, test } from "@effect/vitest"
import { remarkMentions } from "./remarkMentions.ts"

const text = (value: string) => ({ type: "text", value })
const mention = (token: string) => ({
  type: "mention",
  data: { hName: "span", hProperties: { dataMention: token } },
  children: [text(token)],
})

describe("remarkMentions", () => {
  test("links a mention in text or alone in inline code, but not inside longer code or a link", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            text("started @thread:abc and "),
            { type: "inlineCode", value: "@thread:def" },
            { type: "inlineCode", value: "send_to_thread @thread:ghi" },
            { type: "link", url: "https://x.dev", children: [text("@thread:jkl")] },
          ],
        },
        { type: "code", value: "@thread:mno" },
      ],
    }
    remarkMentions()(tree)
    expect(tree.children).toStrictEqual([
      {
        type: "paragraph",
        children: [
          text("started "),
          mention("@thread:abc"),
          text(" and "),
          mention("@thread:def"),
          { type: "inlineCode", value: "send_to_thread @thread:ghi" },
          { type: "link", url: "https://x.dev", children: [text("@thread:jkl")] },
        ],
      },
      { type: "code", value: "@thread:mno" },
    ])
  })
})

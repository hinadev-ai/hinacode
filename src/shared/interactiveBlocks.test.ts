import { expect, test } from "vitest"
import { replaceInteractiveBlocks } from "./interactiveBlocks.ts"

const NOTE = ["", "> Open it.", ""]
const BLOCK = "```ui\nconst [n, setN] = useState(1)\n<text>{n}</text>"

test("puts a note in place of a block, even while it streams", () => {
  expect(replaceInteractiveBlocks(`Before\n\n${BLOCK}\n\`\`\`\n\nAfter`, NOTE)).toBe(
    "Before\n\n\n> Open it.\n\n\nAfter",
  )
  expect(replaceInteractiveBlocks(`Before\n\n${BLOCK}`, NOTE)).toBe("Before\n\n\n> Open it.\n")
})

test("text right after a block stays outside the note", () => {
  expect(replaceInteractiveBlocks(`${BLOCK}\n\`\`\`\nAfter`, NOTE)).toBe("\n> Open it.\n\nAfter")
})

test("keeps other code, including a ui fence quoted inside it", () => {
  const markdown = "````md\n```ui\n<text>Hi</text>\n```\n````\n\n```tsx\nconst ui = 1\n```"
  expect(replaceInteractiveBlocks(markdown, NOTE)).toBe(markdown)
})

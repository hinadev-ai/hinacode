import { useRef } from "react"
import { afterEach, expect, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import "../index.css"
import { REPLY_QUOTE_SOURCE_ATTR } from "../lib/replyQuote.ts"
import { ReplySelectionToolbar } from "./ReplySelectionToolbar.tsx"

function Fixture({ onQuote }: { readonly onQuote: (text: string) => void }) {
  const viewportRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={viewportRef} className="relative h-[400px] w-[600px] overflow-auto p-12">
      <div data-testid="outside">User prompt text</div>
      <div {...{ [REPLY_QUOTE_SOURCE_ATTR]: "" }} data-testid="reply-1">
        <p>First assistant reply sentence.</p>
      </div>
      <div {...{ [REPLY_QUOTE_SOURCE_ATTR]: "" }} data-testid="reply-2">
        <p>Second assistant reply sentence.</p>
      </div>
      <div {...{ [REPLY_QUOTE_SOURCE_ATTR]: "" }} data-testid="reply-code">
        <figure>
          <figcaption className="select-none">ts</figcaption>
          <pre>
            <code>const x = 1</code>
          </pre>
        </figure>
      </div>
      <ReplySelectionToolbar viewportRef={viewportRef} onQuote={onQuote} />
    </div>
  )
}

const selectRange = (startNode: Node, startOffset: number, endNode: Node, endOffset: number) => {
  const selection = window.getSelection()
  if (!selection) throw new Error("Selection unavailable")
  const range = document.createRange()
  range.setStart(startNode, startOffset)
  range.setEnd(endNode, endOffset)
  selection.removeAllRanges()
  selection.addRange(range)
  document.dispatchEvent(new Event("selectionchange"))
}

const textNodeIn = (testId: string, selector?: string): Text => {
  const root = document.querySelector(`[data-testid="${testId}"]`)
  const target = selector ? root?.querySelector(selector) : root
  const walker = document.createTreeWalker(target ?? document.body, NodeFilter.SHOW_TEXT)
  const node = walker.nextNode()
  if (!(node instanceof Text)) throw new Error(`Missing text node in ${testId}`)
  return node
}

afterEach(() => {
  window.getSelection()?.removeAllRanges()
})

test("selecting text inside a reply quote source shows Quote and clicking quotes and clears selection", async () => {
  const onQuote = vi.fn()
  await render(<Fixture onQuote={onQuote} />)

  const text = textNodeIn("reply-1", "p")
  selectRange(text, 6, text, 21)

  const toolbar = page.getByRole("toolbar")
  await expect.element(toolbar).toBeVisible()
  await page.getByRole("button", { name: "Quote" }).click()

  expect(onQuote).toHaveBeenCalledWith("assistant reply")
  await expect.element(toolbar).not.toBeInTheDocument()
  expect(window.getSelection()?.isCollapsed ?? true).toBe(true)
})

test("selecting outside a reply source or across two separate sources does not show the toolbar", async () => {
  const onQuote = vi.fn()
  await render(<Fixture onQuote={onQuote} />)

  const outside = textNodeIn("outside")
  selectRange(outside, 0, outside, outside.data.length)
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  await expect.element(page.getByRole("toolbar")).not.toBeInTheDocument()

  const first = textNodeIn("reply-1", "p")
  const second = textNodeIn("reply-2", "p")
  selectRange(first, 0, second, second.data.length)
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  await expect.element(page.getByRole("toolbar")).not.toBeInTheDocument()
})

test("selecting across a code figure excludes the select-none figcaption label", async () => {
  const onQuote = vi.fn()
  await render(<Fixture onQuote={onQuote} />)

  const figure = document.querySelector('[data-testid="reply-code"] figure')
  if (!figure) throw new Error("Missing figure")
  const selection = window.getSelection()
  if (!selection) throw new Error("Selection unavailable")
  const range = document.createRange()
  range.selectNodeContents(figure)
  selection.removeAllRanges()
  selection.addRange(range)
  document.dispatchEvent(new Event("selectionchange"))

  await expect.element(page.getByRole("toolbar")).toBeVisible()
  await page.getByRole("button", { name: "Quote" }).click()

  expect(onQuote).toHaveBeenCalledWith("const x = 1")
})

test("pressing Escape dismisses the toolbar without calling onQuote", async () => {
  const onQuote = vi.fn()
  await render(<Fixture onQuote={onQuote} />)

  const text = textNodeIn("reply-1", "p")
  selectRange(text, 0, text, 5)
  await expect.element(page.getByRole("toolbar")).toBeVisible()

  await userEvent.keyboard("{Escape}")
  await expect.element(page.getByRole("toolbar")).not.toBeInTheDocument()
  expect(onQuote).not.toHaveBeenCalled()
})

test("pressing Enter while the toolbar is visible quotes the selection", async () => {
  const onQuote = vi.fn()
  await render(<Fixture onQuote={onQuote} />)

  const text = textNodeIn("reply-1", "p")
  selectRange(text, 0, text, 5)
  await expect.element(page.getByRole("toolbar")).toBeVisible()

  await userEvent.keyboard("{Enter}")
  expect(onQuote).toHaveBeenCalledWith("First")
  await expect.element(page.getByRole("toolbar")).not.toBeInTheDocument()
})

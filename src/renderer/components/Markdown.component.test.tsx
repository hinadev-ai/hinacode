import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../shared/contract.ts"
import type { PullRequest } from "../../shared/domain.ts"
import { ThreadRepository } from "../lib/threadRepository.ts"
import { fadeInSince, useArrivals } from "../lib/useArrivals.ts"
import "../index.css"
import { Markdown } from "./Markdown.tsx"

const existing = "https://github.com/hinadev-ai/hinacode/pull/7"
const issueUrl = "https://github.com/hinadev-ai/hinacode/issues/756"

const pullRequest: PullRequest = {
  url: existing,
  number: 7,
  title: "Change 7",
  viewerReview: null,
  status: "open",
  checks: null,
  review: null,
  mergeable: "mergeable",
  author: "octocat",
  headRefName: "feat/7",
  baseRefName: "main",
  additions: 1,
  deletions: 0,
}

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "github.pullRequest" && (payload as { url: string }).url === existing) {
      return { result: pullRequest } as never
    }
    if (method === "github.issue" && (payload as { url: string }).url === issueUrl) {
      return {
        result: {
          url: issueUrl,
          number: 756,
          title: "Relay keeps the old owner table",
          status: "open",
          author: "octocat",
        },
      } as never
    }
    if (method === "github.pullRequest") {
      return { error: { tag: "GitHubError", message: "Could not resolve to a PullRequest" } }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "web" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const renderMarkdown = (text: string) => {
  const rootRoute = createRootRoute({
    component: () => (
      <ThreadRepository value={{ owner: "hinadev-ai", name: "hinacode" }}>
        <Markdown text={text} />
      </ThreadRepository>
    ),
  })
  return render(<RouterProvider router={createRouter({ routeTree: rootRoute, history: createMemoryHistory() })} />)
}

test("links #n only when the thread's repository has that pull request", async () => {
  await renderMarkdown("Fixed in #7. Other repos discuss it in #27949.")

  await expect.element(page.getByRole("link", { name: "#7" })).toHaveAttribute("href", existing)
  await expect.element(page.getByRole("link", { name: "#27949" })).not.toBeInTheDocument()
  await expect.element(page.getByRole("paragraph")).toHaveTextContent("Fixed in #7. Other repos discuss it in #27949.")
})

test("links #n to the issue and previews it when that number is an issue", async () => {
  await renderMarkdown("Tracked in #756.")

  const link = page.getByRole("link", { name: "#756" })
  await expect.element(link).toHaveAttribute("href", issueUrl)
  await link.hover()
  await expect.element(page.getByText("Relay keeps the old owner table")).toBeVisible()
})

const footnoteReply = (html: string) => `A claim[^1] and ${html}.\n\n[^1]: The source.`

const linkTarget = (link: Element) => document.getElementById(decodeURIComponent(link.getAttribute("href")!.slice(1)))

test.each([
  ["without HTML", "plain text", "li"],
  ["with HTML", "<kbd>Cmd</kbd>", "kbd"],
])("footnote links in two replies %s point at their own reply", async (_name, html, renderedTag) => {
  await renderMarkdown(footnoteReply(html))
  await renderMarkdown(footnoteReply(html))
  await expect.poll(() => document.querySelectorAll(renderedTag).length).toBe(2)

  const references = page.getByRole("link", { name: "1" }).elements()
  const backLinks = page.getByRole("link", { name: "Back to reference 1" }).elements()
  expect(references).toHaveLength(2)
  expect(backLinks).toHaveLength(2)
  for (const [index, reference] of references.entries()) {
    const backLink = backLinks[index]!
    expect(linkTarget(reference)).toBe(backLink.closest("li"))
    expect(linkTarget(backLink)).toBe(reference)
    expect(reference).not.toHaveAttribute("target")
  }
})

test("streams stabilized tail blocks and matches static completed DOM when finished", async () => {
  const { rerender } = await render(<Markdown text={"## Section\n\nThis is **live"} streaming />)
  await expect.element(page.getByText("live")).toBeVisible()
  expect(document.querySelector("strong")?.textContent).toBe("live")

  await rerender(<Markdown text={"## Section\n\nThis is **live**.\n\n| Name | Value |"} streaming />)
  expect(document.querySelectorAll("table")).toHaveLength(0)

  const finalMarkdown = "## Section\n\nThis is **live**.\n\n### Detail\n\n| Name | Value |\n| --- | --- |\n| a | 1 |"
  await rerender(<Markdown text={finalMarkdown} streaming={false} />)
  await expect.element(page.getByRole("table")).toBeVisible()
  await expect.poll(() => document.querySelectorAll("[data-fresh]").length).toBe(0)
  const streamedHtml = document.querySelector("[class*='prose-hina']")?.innerHTML

  const staticRender = await render(<Markdown text={finalMarkdown} />)
  const allProse = [...document.querySelectorAll("[class*='prose-hina']")]
  expect(streamedHtml).toBe(allProse.at(-1)?.innerHTML)
  await staticRender.unmount()
})

const freshText = () => [...document.querySelectorAll("[data-fresh]")].map((node) => node.textContent)
const fadesDone = () => expect.poll(freshText).toEqual([])

test("fades in the first words of a reply", async () => {
  await render(<Markdown text="Hello" streaming />)
  expect(freshText()).toEqual(["Hello"])
})

test("does not fade a reply that was already long when it mounted", async () => {
  await render(<Markdown text={"Already here. ".repeat(20)} streaming />)
  expect(freshText()).toEqual([])
})

test.each([
  ["a paragraph grows", "Seen **bo", "Seen **bold** `code`.\n\nNext", ["ld", "code", ".", "Next"]],
  ["a list turns loose", "1. Seen", "1. Seen\n\n2. Next", ["Next"]],
  ["a paragraph turns into a heading", "Seen", "Seen\n---\nNext", ["Next"]],
  ["a partial tag looks like block HTML", "Seen.\n\nSeen.\n\n<p", "Seen.\n\nSeen.\n\n<path> next", ["ath>", " next"]],
  ["a reference turns the reply into one document", "One.\n\nTwo.", "One.\n\nTwo.\n\n[ref]: /a", []],
  ["a label turns into a link", "See [the guide", "See [the guide](./guide.md) next", [" next"]],
  ["escapes shorten the text", "a \\* b &amp; c", "a \\* b &amp; c next", [" next"]],
  ["a quote drops its markers", "> one\n> two", "> one\n> two next", [" next"]],
  ["a table gains a cell", "| A | B |\n| - | - |\n| 1 |", "| A | B |\n| - | - |\n| 1 | 2 |", ["2"]],
])("fades only what is new when %s", async (_name, before, after, expected) => {
  const { rerender } = await render(<Markdown text={before} streaming />)
  await fadesDone()
  await rerender(<Markdown text={after} streaming />)
  expect(freshText()).toEqual(expected)
})

test("keeps an emoji whole when it arrives in two parts", async () => {
  const family = "👨‍👩‍👧‍👦"
  const { rerender } = await render(<Markdown text={`hi ${family.slice(0, 3)}`} streaming />)
  await rerender(<Markdown text={`hi ${family}`} streaming />)
  expect(freshText()).toEqual(["hi ", family])
})

test("continues a running fade when its element is rebuilt", async () => {
  const { rerender } = await render(<Markdown text="1. Seen" streaming />)
  const [before] = document.querySelectorAll("[data-fresh]")
  await expect.poll(() => Number(getComputedStyle(before!).opacity)).toBeGreaterThan(0.2)
  await rerender(<Markdown text={"1. Seen\n\n2. Next"} streaming />)
  const [after] = document.querySelectorAll("[data-fresh]")
  expect(after).not.toBe(before)
  expect(Number(getComputedStyle(after!).opacity)).toBeGreaterThan(0.2)
})

test("useArrivals advances in a single render per streaming chunk and stabilizes fade callbacks", async () => {
  let renders = 0
  function Probe({ text }: { text: string }) {
    renders++
    const arrivals = useArrivals(text, true)
    return <span data-count={arrivals.length}>{text}</span>
  }

  const { rerender } = await render(<Probe text="Hello" />)
  const afterMount = renders
  await rerender(<Probe text="Hello world" />)
  expect(renders).toBe(afterMount + 1)
  await rerender(<Probe text="Hello world!" />)
  expect(renders).toBe(afterMount + 2)

  expect(fadeInSince(1234)).toBe(fadeInSince(1234))
  expect(fadeInSince(1234)).not.toBe(fadeInSince(5678))
})

import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router"
import { startTransition, useState } from "react"
import { expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import type { PullRequestDetail } from "../../../shared/domain.ts"
import "../../index.css"
import { PullRequestPanel } from "./PullRequestPanel.tsx"

const first = "https://github.com/o/r/pull/1"
const second = "https://github.com/o/r/pull/2"
const guarded = "https://github.com/o/r/pull/3"
const drafted = "https://github.com/o/r/pull/4"
const checked = "https://github.com/o/r/pull/5"
const noisy = "https://github.com/o/r/pull/6"

const heads: Record<string, string> = { [guarded]: "aaaaaaa" }
const posted: Array<string> = []
let pushListener: Parameters<HinacodeBridge["onEvent"]>[0] | undefined

const detailOf = (url: string): PullRequestDetail => ({
  url,
  number: Number(url.split("/").at(-1)),
  title: `Pull request ${url.split("/").at(-1)}`,
  status: "open",
  checks: "passing",
  review: null,
  mergeable: "mergeable",
  author: "someone",
  headRefName: "feature",
  baseRefName: "main",
  additions: 1,
  deletions: 1,
  viewerReview: null,
  body: "",
  baseRef: "main",
  headRef: "feature",
  head: heads[url] ?? "0000000",
  changedFiles: 1,
  reviewThreads: [],
  labels: [],
  assignees: [],
  reviewers: [],
  autoMerge: false,
  checkRuns:
    url === checked
      ? [
          { name: "CI / lint", status: "passing", url: null },
          { name: "CI / test", status: "passing", url: null },
        ]
      : [],
  comments:
    url === noisy
      ? [
          {
            id: "c1",
            author: "cloudflare-workers-and-pages",
            authorKind: "bot",
            body: "[cloudflare-bot-data]: #eyJ2ZXJzaW9uIjoy}\nPreview ready",
            createdAt: "2026-12-07T09:00:00.000Z",
            url: "https://github.com/o/r/pull/6#issuecomment-1",
            location: null,
            pending: false,
          },
          {
            id: "c2",
            author: "github-actions",
            authorKind: "bot",
            body: "**React Doctor** found no new issues.",
            createdAt: "2026-12-07T08:59:00.000Z",
            url: "https://github.com/o/r/pull/6#issuecomment-2",
            location: null,
            pending: false,
          },
          {
            id: "c3",
            author: "kalan",
            authorKind: "human",
            body: "Ship it once mobile is checked",
            createdAt: "2026-12-07T08:50:00.000Z",
            url: "https://github.com/o/r/pull/6#issuecomment-3",
            location: null,
            pending: false,
          },
        ]
      : [],
})

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    const { url } = (payload ?? {}) as { url?: string }
    if (method === "github.auth") {
      return { result: { type: "signedIn", host: "github.com", login: "octocat" } } as never
    }
    if (method === "github.pullRequestDetail" && url) return { result: detailOf(url) } as never
    if (method === "github.pullRequestTimeline") return { result: { commits: [] } } as never
    if (method === "github.comment") {
      posted.push((payload as { body: string }).body)
      return { result: undefined }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: (listener) => {
    pushListener = listener
    return () => {
      pushListener = undefined
    }
  },
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "web" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

function Harness({ urls }: { urls: ReadonlyArray<string> }) {
  const [shown, setShown] = useState<string | null>(urls[0] ?? null)
  return (
    <>
      {urls.map((url) => (
        <button key={url} type="button" onClick={() => startTransition(() => setShown(url))}>
          {`Show ${url}`}
        </button>
      ))}
      <button type="button" onClick={() => startTransition(() => setShown(null))}>
        Hide
      </button>
      {shown && <PullRequestPanel key={shown} url={shown} environment={null} threadId={null} />}
    </>
  )
}

const renderPanels = async (urls: ReadonlyArray<string>) => {
  const rootRoute = createRootRoute({ component: () => <Harness urls={urls} /> })
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory() })
  return render(<RouterProvider router={router} />)
}

test("each pull request remembers its own sub-tab", async () => {
  await renderPanels([first, second])

  await page.getByRole("tab", { name: "Timeline" }).click()
  await expect.element(page.getByRole("tab", { name: "Timeline" })).toHaveAttribute("aria-selected", "true")

  await page.getByRole("button", { name: `Show ${second}` }).click()
  await expect.element(page.getByRole("article", { name: "Pull request 2" })).toBeVisible()
  await expect.element(page.getByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true")

  await page.getByRole("button", { name: `Show ${first}` }).click()
  await expect.element(page.getByRole("article", { name: "Pull request 1" })).toBeVisible()
  await expect.element(page.getByRole("tab", { name: "Timeline" })).toHaveAttribute("aria-selected", "true")
})

test("a moved head blocks merging and reviewing until the new commits are loaded", async () => {
  await renderPanels([guarded])
  const merge = page.getByRole("button", { name: "Squash and merge" })
  const approve = page.getByRole("button", { name: "Approve" })
  await expect.element(merge).toBeEnabled()
  await expect.element(approve).toBeEnabled()

  heads[guarded] = "bbbbbbb"
  pushListener?.({ type: "github.pullRequest", url: guarded } as never)

  await expect.element(page.getByText("New commits were pushed")).toBeVisible()
  await expect.element(merge).toBeDisabled()
  await expect.element(approve).toBeDisabled()

  await page.getByRole("button", { name: "Load new commits" }).click()
  await expect.element(page.getByText("New commits were pushed")).not.toBeInTheDocument()
  await expect.element(merge).toBeEnabled()
  await expect.element(approve).toBeEnabled()
})

test("an unsent comment survives leaving the pull request, and Mod+Shift+Enter does not send it", async () => {
  await renderPanels([drafted])
  const openComposer = page.getByRole("button", { name: "Comment or review" })
  const composer = page.getByRole("textbox", { name: "Leave a comment on GitHub" })
  await openComposer.click()
  await composer.fill("Looks good so far")
  await userEvent.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}")
  await userEvent.keyboard("{Meta>}{Shift>}{Enter}{/Shift}{/Meta}")

  await page.getByRole("button", { name: "Hide" }).click()
  await expect.element(composer).not.toBeInTheDocument()
  await page.getByRole("button", { name: `Show ${drafted}` }).click()
  await openComposer.click()

  await expect.element(composer).toHaveValue(expect.stringContaining("Looks good so far"))
  expect(posted).toStrictEqual([])
})

test("all-passing checks stay folded with a summary until expanded", async () => {
  await renderPanels([checked])
  await expect.element(page.getByText("2 passed")).toBeVisible()
  await expect.element(page.getByText("CI / lint")).not.toBeInTheDocument()

  await page.getByRole("button", { name: /Checks/ }).click()
  await expect.element(page.getByText("CI / lint")).toBeVisible()
})

test("timeline folds consecutive bot updates and strips hidden metadata", async () => {
  await renderPanels([noisy])
  await page.getByRole("tab", { name: "Timeline" }).click()

  await expect.element(page.getByText("2 automated updates")).toBeVisible()
  await expect.element(page.getByText("Ship it once mobile is checked")).toBeVisible()
  await expect.element(page.getByText(/cloudflare-bot-data/)).not.toBeInTheDocument()

  await page.getByRole("button", { name: /2 automated updates/ }).click()
  await expect.element(page.getByText("React Doctor found no new issues.")).toBeVisible()
})

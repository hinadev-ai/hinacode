import { expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../shared/contract.ts"
import type { PullRequest, Thread, Worktree } from "../../shared/domain.ts"
import "../index.css"
import { useThreads } from "../stores/threads.ts"
import { useWorktrees } from "../stores/worktrees.ts"
import { SidebarPullRequests } from "./SidebarPullRequests.tsx"

const urls = [1, 2, 3].map((number) => `https://github.com/o/r/pull/${number}`)
const pullRequestOf = (url: string): PullRequest => {
  const number = Number(url.split("/").at(-1))
  return {
    url,
    number,
    title: `Change ${number}`,
    viewerReview: null,
    status: "open",
    checks: null,
    review: null,
    mergeable: "mergeable",
    author: "octocat",
    headRefName: `feat/${number}`,
    baseRefName: "main",
    additions: 1,
    deletions: 0,
  }
}

const branch = "hinacode/add-field"
const acrossRepositories = new Map<string, PullRequest>([
  [
    "https://github.com/acme/web/pull/7",
    {
      ...pullRequestOf("https://github.com/acme/web/pull/7"),
      headRefName: branch,
      status: "merged",
      checks: "failing",
    },
  ],
  [
    "https://github.com/acme/api/pull/8",
    { ...pullRequestOf("https://github.com/acme/api/pull/8"), headRefName: branch, status: "open", checks: "passing" },
  ],
])

const mergeCalls: Array<string> = []
const merged = new Set<string>()
let failNextMergeOf: string | null = urls[1]!

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "github.pullRequest") {
      const { url } = payload as { url: string }
      return { result: acrossRepositories.get(url) ?? pullRequestOf(url) } as never
    }
    if (method === "github.merge") {
      const { url } = payload as { url: string }
      mergeCalls.push(url)
      if (merged.has(url)) return { error: { tag: "GitHubError", message: "Pull request is already merged" } }
      if (url === failNextMergeOf) {
        failNextMergeOf = null
        return { error: { tag: "GitHubError", message: "Required checks are pending" } }
      }
      merged.add(url)
      return { result: undefined }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "web" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

test("retrying Merge all after a failure continues with the pull requests still unmerged", async () => {
  await render(
    <SidebarPullRequests
      threadId="thread"
      links={urls.map((url) => ({ url }) as never)}
      environment={"local" as never}
    />,
  )

  await userEvent.hover(page.getByRole("button", { name: "3 linked pull requests" }))
  await page.getByRole("button", { name: "Merge all (3)" }).click()
  const confirm = page.getByRole("alertdialog").getByRole("button", { name: "Squash and merge" })
  await confirm.click()
  await expect.element(page.getByRole("alert")).toHaveTextContent("Couldn't merge #2: Required checks are pending")

  await confirm.click()
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument()

  expect(mergeCalls).toStrictEqual([urls[0], urls[1], urls[1], urls[2]])
})

test("a thread with a pull request in each repository shows one combined status", async () => {
  useWorktrees.getState().upsert({ id: "w-combined", branch, status: "ready" } as Worktree)
  useThreads.getState().upsert({ id: "combined", worktreeId: "w-combined", status: "idle", sideOf: null } as Thread)
  await render(
    <SidebarPullRequests
      threadId="combined"
      links={[...acrossRepositories.keys()].map((url) => ({ url }) as never)}
      environment={"local" as never}
    />,
  )

  await expect.element(page.getByRole("button", { name: "2 linked pull requests: open, checks failing" })).toBeVisible()
})

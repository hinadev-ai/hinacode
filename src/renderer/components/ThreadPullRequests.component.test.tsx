import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../shared/contract.ts"
import type { ProjectRepository, PullRequest, PullRequestLink, Thread, Worktree } from "../../shared/domain.ts"
import "../index.css"
import { useUi } from "../stores/ui.ts"
import { useWorktrees } from "../stores/worktrees.ts"
import { ThreadPullRequests } from "./ThreadPullRequests.tsx"

const webUrl = "https://github.com/Acme/Web/pull/1"
const apiUrl = "https://github.com/acme/api/pull/2"
const otherUrl = "https://github.com/someone/else/pull/3"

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
    headRefName: "hinacode/add-field",
    baseRefName: "main",
    additions: 1,
    deletions: 0,
  }
}

const linkOf = (threadId: string, url: string): PullRequestLink => ({
  id: url,
  threadId,
  url,
  createdAt: "2026-12-01T00:00:00.000Z",
  watch: null,
})

const repositoryOf = (name: string): ProjectRepository => ({
  name,
  path: `/work/acme/${name}`,
  source: "discovered",
  ignored: false,
  hasCommits: true,
  remote: `acme/${name}`,
  missing: false,
})

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "pullRequests.list") {
      const { threadId } = payload as { threadId: string }
      return { result: threadId === "linked" ? [webUrl, apiUrl, otherUrl].map((url) => linkOf(threadId, url)) : [] }
    }
    if (method === "github.pullRequest") return { result: pullRequestOf((payload as { url: string }).url) } as never
    if (method === "projects.repositories") return { result: [repositoryOf("web"), repositoryOf("api")] } as never
    if (method === "worktrees.pullRequest") return { result: null }
    if (method === "worktrees.pullRequests")
      return { result: [{ name: "api", pullRequest: pullRequestOf(apiUrl) }] } as never
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const worktree: Worktree = {
  id: "w-multi",
  projectId: "p-1",
  path: "/worktrees/acme/add-field",
  branch: "hinacode/add-field",
  baseRef: "",
  status: "ready",
  setupLog: "",
  createdAt: "2026-11-01T00:00:00.000Z",
  repositories: [
    { name: "web", path: "/work/acme/web", baseRef: "main" },
    { name: "api", path: "/work/acme/api", baseRef: "main" },
  ],
  links: [],
  setupEntries: [],
}

const renderList = async (threadId: string) => {
  useWorktrees.getState().replaceAll([worktree])
  useUi.getState().setLinkedPullRequestsOpen(true)
  const thread = { id: threadId, projectId: "p-1", worktreeId: "w-multi" } as Thread
  const rootRoute = createRootRoute({ component: () => <ThreadPullRequests thread={thread} /> })
  await render(<RouterProvider router={createRouter({ routeTree: rootRoute, history: createMemoryHistory() })} />)
}

const group = (name: string) => page.getByRole("group", { name })

test("linked pull requests group under the repository whose origin they belong to", async () => {
  await renderList("linked")

  await expect.element(group("web").getByText("Change 1")).toBeVisible()
  await expect.element(group("api").getByText("Change 2")).toBeVisible()
  await expect.element(group("Other").getByText("Change 3")).toBeVisible()
})

test("a thread that linked nothing shows each repository's branch pull request", async () => {
  await renderList("unlinked")

  await expect.element(group("api").getByText("Change 2")).toBeVisible()
  expect(group("web").query()).toBeNull()
})

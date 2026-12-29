import { RegistryProvider } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Schema } from "effect"
import { Suspense } from "react"
import { beforeEach, expect, test } from "vitest"
import { cdp, page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../../shared/contract.ts"
import type {
  Project,
  PullRequestLink,
  PullRequestListItem,
  RepositoryPullRequests,
  Thread,
} from "../../../shared/domain.ts"
import "../../index.css"
import { PULL_REQUEST_LIST_BOUNDS, SIDE_PANEL_BOUNDS } from "../../lib/panelSize.ts"
import { defaultPullRequestFilters } from "../../lib/pullRequestFilters.ts"
import { PullRequestsRoute } from "../../routes/pullRequests.tsx"
import { usePullRequestPage } from "../../stores/pullRequestPage.ts"
import { usePullRequests } from "../../stores/pullRequests.ts"
import { useThreads } from "../../stores/threads.ts"

const project = (id: string, repository: string, kind: Project["kind"] = "folder"): Project => ({
  id,
  name: id,
  rootPath: `/code/${id}`,
  setupScript: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  repository,
  linearReview: false,
  folderIds: [],
  kind,
  actions: [],
})

const pullRequest = (repository: string, number: number, fields: Partial<PullRequestListItem>) =>
  ({
    url: `https://github.com/${repository}/pull/${number}`,
    number,
    title: `Pull request ${number}`,
    status: "open",
    checks: null,
    review: null,
    author: "someone",
    headRefName: `branch-${number}`,
    baseRefName: "main",
    additions: 3,
    deletions: 1,
    updatedAt: "2026-12-01T00:00:00.000Z",
    viewerIsAuthor: false,
    viewerReviewRequested: false,
    ...fields,
  }) satisfies PullRequestListItem

const repositoryOf = (
  repository: string,
  folder: string | null,
  pullRequests: ReadonlyArray<PullRequestListItem>,
): RepositoryPullRequests => ({ repository, folder, host: "github", pullRequests })

let failing = new Set<string>()
let linkedPullRequests: ReadonlyArray<PullRequestLink> = []

const listed: Record<string, ReadonlyArray<RepositoryPullRequests>> = {
  web: [
    repositoryOf("acme/web", null, [
      pullRequest("acme/web", 7, { title: "Fix login redirect", viewerIsAuthor: true }),
      pullRequest("acme/web", 8, { title: "Bump dependencies", viewerReviewRequested: true }),
    ]),
  ],
  mono: [
    repositoryOf("acme/app", "app", [pullRequest("acme/app", 21, { title: "Add billing page" })]),
    repositoryOf("acme/docs", "docs", [pullRequest("acme/docs", 4, { title: "Document the CLI", status: "draft" })]),
  ],
  api: [],
}

const projects = [
  project("chats", "", "chats"),
  project("web", "acme/web"),
  project("mono", "acme/mono"),
  project("api", "acme/api"),
]

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "projects.list") return { result: projects }
    if (method === "pullRequests.all")
      return { result: Schema.encodeSync(RpcMethods["pullRequests.all"].response)(linkedPullRequests) }
    if (method === "projects.repositoryPullRequests") {
      const { id } = payload as { id: string }
      if (failing.has(id)) return { error: { tag: "GitHubUnreachable", message: "could not resolve host" } }
      return { result: Schema.encodeSync(RpcMethods["projects.repositoryPullRequests"].response)(listed[id] ?? []) }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

beforeEach(async () => {
  await page.viewport(1280, 900)
  failing = new Set()
  linkedPullRequests = []
  localStorage.clear()
  useThreads.getState().replaceAll([])
  usePullRequests.setState({ byThreadId: {} })
  usePullRequestPage.setState({
    filters: defaultPullRequestFilters,
    views: [],
    groupBy: "repository",
    lens: "none",
    listWidth: null,
  })
})

const openPage = async () => {
  const rootRoute = createRootRoute()
  const pullRequestsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/pull-requests",
    component: PullRequestsRoute,
    validateSearch: (search: Record<string, unknown>): { url?: string } =>
      typeof search.url === "string" ? { url: search.url } : {},
  })
  const threadRoute = createRoute({ getParentRoute: () => rootRoute, path: "/thread/$threadId", component: () => null })
  const router = createRouter({
    routeTree: rootRoute.addChildren([pullRequestsRoute, threadRoute]),
    history: createMemoryHistory({ initialEntries: ["/pull-requests"] }),
  })
  await router.load()
  return render(
    <RegistryProvider>
      <Suspense>
        <RouterProvider router={router} />
      </Suspense>
    </RegistryProvider>,
  )
}

const row = (title: string) => page.getByRole("button", { name: new RegExp(title) })
const projectGroup = (name: string) => page.getByRole("region", { name, exact: true })

test("each project gets a group, and a multi-repository project one list per repository", async () => {
  await openPage()

  await expect.element(projectGroup("web").getByRole("list", { name: "acme/web" })).toBeVisible()
  await expect.element(projectGroup("mono").getByRole("heading", { level: 3, name: "app" })).toBeVisible()
  await expect.element(projectGroup("mono").getByRole("heading", { level: 3, name: "docs" })).toBeVisible()
  await expect.element(projectGroup("mono").getByRole("list", { name: "docs" }).getByText("#4")).toBeVisible()
  await expect.element(projectGroup("api").getByText("No open pull requests")).toBeVisible()
  await expect.element(projectGroup("chats")).not.toBeInTheDocument()
  await expect.element(page.getByRole("searchbox", { name: "Search pull requests" })).toHaveFocus()
})

const pickFilter = async (filter: string, option: string) => {
  await page.getByRole("button", { name: "Filter pull requests", exact: true }).click()
  await page.getByRole("menuitem", { name: new RegExp(`^${filter}`) }).click()
  await page.getByRole("menuitemradio", { name: option }).click()
}

const activeFilters = () => page.getByRole("list", { name: "Active filters" })

test("filters narrow the rows, and filtering everything out offers to clear them", async () => {
  await openPage()
  await expect.element(row("Bump dependencies")).toBeVisible()

  await pickFilter("Involvement", "Authored")
  await expect.element(row("Fix login redirect")).toBeVisible()
  await expect.element(row("Bump dependencies")).not.toBeInTheDocument()

  await page.getByRole("button", { name: "Remove filter Involvement: Authored" }).click()
  await pickFilter("Drafts", "Only drafts")
  await expect.element(activeFilters()).toHaveTextContent("Drafts: Only drafts")
  await expect.element(row("Document the CLI")).toBeVisible()
  await expect.element(row("Add billing page")).not.toBeInTheDocument()

  await page.getByRole("searchbox", { name: "Search pull requests" }).fill("#21")
  await expect.element(page.getByText("No pull requests match these filters")).toBeVisible()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await expect.element(row("Bump dependencies")).toBeVisible()
  await expect.element(page.getByRole("searchbox", { name: "Search pull requests" })).toHaveValue("")
})

test("a saved view brings its filters back", async () => {
  await openPage()
  await pickFilter("Involvement", "Reviewing")

  await page.getByRole("button", { name: "Views" }).click()
  await page.getByRole("menuitem", { name: "Save current view" }).click()
  await page.getByRole("textbox", { name: "Name" }).fill("Needs me")
  await page.getByRole("button", { name: "Save", exact: true }).click()

  await page.getByRole("button", { name: "Remove filter Involvement: Reviewing" }).click()
  await expect.element(row("Fix login redirect")).toBeVisible()

  await page.getByRole("button", { name: "Views" }).click()
  await page.getByRole("menuitemradio", { name: "Needs me" }).click()
  await expect.element(activeFilters()).toHaveTextContent("Involvement: Reviewing")
  await expect.element(row("Fix login redirect")).not.toBeInTheDocument()
  await expect.element(row("Bump dependencies")).toBeVisible()
  expect(JSON.parse(localStorage.getItem("hinacode.pullRequestViews") ?? "[]")).toMatchObject([
    { name: "Needs me", filters: { involvement: "reviewing" } },
  ])
})

test("a project that fails shows its error and Retry while the others render", async () => {
  failing = new Set(["mono"])
  await openPage()

  await expect
    .element(projectGroup("mono").getByRole("alert"))
    .toHaveTextContent("Could not load pull requests: could not resolve host")
  await expect.element(row("Fix login redirect")).toBeVisible()

  failing = new Set()
  await projectGroup("mono").getByRole("button", { name: "Retry" }).click()
  await expect.element(row("Add billing page")).toBeVisible()
  await expect.element(projectGroup("mono").getByRole("alert")).not.toBeInTheDocument()
})

test("triage grouping organizes pull requests by urgency across projects", async () => {
  await openPage()
  await page.getByRole("button", { name: "Group by: Repositories" }).click()
  await page.getByRole("menuitemradio", { name: "Triage" }).click()

  const attention = page.getByRole("region", { name: /^Needs attention/ })
  const drafts = page.getByRole("region", { name: /^Drafts/ })
  await expect.element(attention.getByRole("button", { name: /Bump dependencies/ })).toBeVisible()
  await expect.element(drafts.getByRole("button", { name: /Document the CLI/ })).toBeVisible()
})

const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) =>
  cdp().send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1 })

test("dragging the list divider resizes the pull request sidebar and double-clicking resets it", async () => {
  await openPage()
  await expect.element(row("Fix login redirect")).toBeVisible()

  const separator = page.getByRole("separator", { name: "Resize pull request list" })
  const pane = separator.element().parentElement!
  const initialWidth = Math.round(pane.getBoundingClientRect().width)
  const rect = separator.element().getBoundingClientRect()
  const x = rect.left + rect.width / 2
  const y = rect.top + rect.height / 2

  await mouse("mousePressed", x, y)
  await mouse("mouseMoved", x + 120, y)
  await mouse("mouseReleased", x + 120, y)

  await expect.poll(() => Math.round(pane.getBoundingClientRect().width)).toBe(initialWidth + 120)
  expect(localStorage.getItem("hinacode.pullRequestListWidth")).toBe(String(initialWidth + 120))

  const nextRect = separator.element().getBoundingClientRect()
  await mouse("mousePressed", nextRect.left + nextRect.width / 2, y)
  await mouse("mouseMoved", 0, y)
  await mouse("mouseReleased", 0, y)

  await expect.poll(() => Math.round(pane.getBoundingClientRect().width)).toBe(PULL_REQUEST_LIST_BOUNDS.min)
  expect(localStorage.getItem("hinacode.pullRequestListWidth")).toBe(String(PULL_REQUEST_LIST_BOUNDS.min))

  await separator.dblClick()
  await expect.poll(() => usePullRequestPage.getState().listWidth).toBeNull()
  expect(localStorage.getItem("hinacode.pullRequestListWidth")).toBeNull()
  await expect.poll(() => Math.round(pane.getBoundingClientRect().width)).toBe(initialWidth)

  ;(separator.element() as HTMLElement).focus()
  await userEvent.keyboard("{ArrowRight}")
  await expect.poll(() => usePullRequestPage.getState().listWidth).toBe(initialWidth + 16)
  await userEvent.keyboard("{Enter}")
  await expect.poll(() => usePullRequestPage.getState().listWidth).toBeNull()
  await expect.poll(() => Math.round(pane.getBoundingClientRect().width)).toBe(initialWidth)
})

test("list resize respects available detail pane space and switches to single pane when too narrow", async () => {
  await page.viewport(800, 900)
  await openPage()
  await expect.element(row("Fix login redirect")).toBeVisible()

  const separator = page.getByRole("separator", { name: "Resize pull request list" })
  const maxWidth = 800 - SIDE_PANEL_BOUNDS.min
  await expect.element(separator).toHaveAttribute("aria-valuemax", String(maxWidth))

  const rect = separator.element().getBoundingClientRect()
  const y = rect.top + rect.height / 2
  await mouse("mousePressed", rect.left + rect.width / 2, y)
  await mouse("mouseMoved", 790, y)
  await mouse("mouseReleased", 790, y)

  await expect.poll(() => usePullRequestPage.getState().listWidth).toBe(maxWidth)
  expect(localStorage.getItem("hinacode.pullRequestListWidth")).toBe(String(maxWidth))

  await page.viewport(500, 900)
  await expect.element(separator).not.toBeInTheDocument()
  await expect.element(row("Fix login redirect")).toBeVisible()
})

const openRepositoryFilter = async () => {
  await page.getByRole("button", { name: "Filter pull requests", exact: true }).click()
  await page.getByRole("menuitem", { name: /^Repository/ }).click()
}

test("repository filter narrows projects and sub-repos, carries into triage, and saves in views", async () => {
  await openPage()
  await expect.element(row("Document the CLI")).toBeVisible()

  await openRepositoryFilter()
  await page.getByRole("menuitemcheckbox", { name: /^mono\/app/ }).click()
  await expect.element(row("Add billing page")).toBeVisible()
  await expect.element(row("Document the CLI")).not.toBeInTheDocument()
  await expect.element(projectGroup("web")).not.toBeInTheDocument()
  await expect.element(projectGroup("api")).not.toBeInTheDocument()

  await page.getByRole("menuitemcheckbox", { name: /^web/ }).click()
  await expect.element(row("Fix login redirect")).toBeVisible()
  await expect.element(row("Add billing page")).toBeVisible()
  await expect.element(row("Document the CLI")).not.toBeInTheDocument()
  await userEvent.keyboard("{Escape}{Escape}")
  await expect.element(activeFilters().getByText("Repository: mono/app, web")).toBeVisible()

  await page.getByRole("button", { name: "Views" }).click()
  await page.getByRole("menuitem", { name: "Save current view" }).click()
  await page.getByRole("textbox", { name: "Name" }).fill("Core repos")
  await page.getByRole("button", { name: "Save", exact: true }).click()

  await page.getByRole("button", { name: "Remove filter Repository: mono/app, web" }).click()
  await expect.element(row("Document the CLI")).toBeVisible()

  await page.getByRole("button", { name: "Views" }).click()
  await page.getByRole("menuitemradio", { name: "Core repos" }).click()
  await expect.element(row("Fix login redirect")).toBeVisible()
  await expect.element(row("Add billing page")).toBeVisible()
  await expect.element(row("Document the CLI")).not.toBeInTheDocument()

  await page.getByRole("button", { name: "Group by: Repositories" }).click()
  await page.getByRole("menuitemradio", { name: "Triage" }).click()
  await expect.element(row("Bump dependencies")).toBeVisible()
  await expect.element(row("Document the CLI")).not.toBeInTheDocument()

  await openRepositoryFilter()
  await page.getByRole("menuitem", { name: "All repositories" }).click()
  await expect.element(row("Document the CLI")).toBeVisible()
})

test("a stale saved repository shows the empty filter state even when another project fails", async () => {
  failing = new Set(["mono"])
  usePullRequestPage.setState({
    filters: { ...defaultPullRequestFilters, repositories: ["removed-project"] },
  })
  await openPage()

  await expect.element(page.getByText("No pull requests match these filters")).toBeVisible()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await expect.element(row("Fix login redirect")).toBeVisible()
})

test("narrow list rows keep titles, numbers, and linked thread chips visible without horizontal overflow", async () => {
  const url = listed.web![0]!.pullRequests[0]!.url
  linkedPullRequests = [
    { id: "link-login", threadId: "t-login", url, watch: null, createdAt: "2026-12-01T00:00:00.000Z" },
  ]
  useThreads.getState().replaceAll([
    {
      id: "t-login",
      projectId: "web",
      worktreeId: null,
      title: "Investigate login redirect loop on narrow viewports",
      status: "idle",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      pinnedAt: null,
      settledAt: null,
      snoozedUntil: null,
      sortIndex: 0,
      sideOf: null,
      createdBy: "user",
    } as unknown as Thread,
  ])
  usePullRequests.setState({ byThreadId: { "t-login": linkedPullRequests } })
  usePullRequestPage.setState({ listWidth: PULL_REQUEST_LIST_BOUNDS.min })

  await openPage()

  const title = page.getByText("Fix login redirect")
  const chip = page.getByRole("link", { name: "Investigate login redirect loop on narrow viewports" })
  await expect.element(title).toBeVisible()
  await expect.element(chip).toBeVisible()

  const list = page.getByRole("region", { name: "Pull requests" }).element()
  expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth)

  const titleRect = title.element().getBoundingClientRect()
  const chipRect = chip.element().getBoundingClientRect()
  expect(titleRect.width).toBeGreaterThan(80)
  expect(chipRect.top).toBeGreaterThanOrEqual(titleRect.bottom)
})

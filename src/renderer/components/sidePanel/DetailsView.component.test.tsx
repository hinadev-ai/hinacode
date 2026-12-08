import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import type { ProjectRepository, Thread, Worktree } from "../../../shared/domain.ts"
import "../../index.css"
import { useWorktrees } from "../../stores/worktrees.ts"
import { DetailsView } from "./DetailsView.tsx"

const missingFolder = "The folder /tmp/gone is missing. It was moved or deleted."

const multiWorktree: Worktree = {
  id: "w-multi",
  projectId: "p-multi",
  path: "/worktrees/acme/feat-field",
  branch: "hinacode/add-field",
  baseRef: "",
  status: "ready",
  setupLog: "",
  createdAt: "2026-11-01T00:00:00.000Z",
  repositories: [{ name: "web", path: "/work/acme/web", baseRef: "main" }],
  links: [],
  setupEntries: [],
}

const repositoryOf = (name: string, extra: Partial<ProjectRepository> = {}): ProjectRepository => ({
  name,
  path: `/work/acme/${name}`,
  source: "discovered",
  ignored: false,
  hasCommits: true,
  remote: null,
  missing: false,
  ...extra,
})

const added: Array<unknown> = []

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "worktrees.checkoutState")
      return { result: (payload as { id: string }).id === "w-multi" ? "clean" : "missing" }
    if (method === "projects.repositories")
      return {
        result: [
          repositoryOf("web"),
          repositoryOf("api"),
          repositoryOf("legacy", { ignored: true }),
          repositoryOf("fresh", { hasCommits: false }),
        ],
      } as never
    if (method === "worktrees.addRepositories") {
      added.push(payload)
      return {
        result: {
          ...multiWorktree,
          repositories: [...multiWorktree.repositories, { name: "api", path: "/work/acme/api", baseRef: "develop" }],
        },
      } as never
    }
    if (method === "worktrees.pullRequest") return { result: null }
    if (method === "ports.list") return { error: { tag: "NotFound", message: missingFolder } }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => undefined,
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const thread: Thread = {
  id: "t-1",
  projectId: "p-1",
  worktreeId: "w-1",
  title: "t",
  provider: "claude",
  model: "claude-sonnet-5-5",
  effort: null,
  fastMode: false,
  accessMode: "full",
  accountId: null,
  providerSessionId: null,
  forkedFrom: null,
  sideOf: null,
  parentId: null,
  status: "idle",
  usageLimit: null,
  sortIndex: 0,
  pinnedAt: null,
  settledAt: null,
  snoozedUntil: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
}

test("a worktree whose folder is gone shows no ports section to retry", async () => {
  useWorktrees.getState().replaceAll([
    {
      id: "w-1",
      projectId: "p-1",
      path: "/tmp/gone",
      branch: "feat/gone",
      baseRef: "main",
      status: "ready",
      setupLog: "",
      createdAt: "2026-11-01T00:00:00.000Z",
      repositories: [],
      links: [],
      setupEntries: [],
    },
  ])
  await render(<DetailsView thread={thread} />)

  await expect.element(page.getByText("Folder missing")).toBeVisible()
  expect(page.getByText("Ports", { exact: true }).elements()).toEqual([])
  expect(page.getByRole("button", { name: "Retry" }).elements()).toEqual([])
})

test("a thread across repositories lists its checkouts and adds another one", async () => {
  useWorktrees.getState().replaceAll([multiWorktree])
  await render(<DetailsView thread={{ ...thread, projectId: "p-multi", worktreeId: "w-multi" }} />)
  const checkouts = page.getByRole("list", { name: "Repositories" })

  await expect.element(checkouts.getByRole("listitem").filter({ hasText: "web" })).toMatchTextContent("main")
  await page.getByRole("button", { name: "Add repository" }).click()
  const api = page.getByRole("menuitem", { name: "api" })
  await expect.element(api).toBeVisible()
  expect(
    page
      .getByRole("menuitem")
      .elements()
      .map((item) => item.textContent),
  ).toEqual(["api"])
  await api.click()

  await expect.element(checkouts.getByRole("listitem").filter({ hasText: "api" })).toMatchTextContent("develop")
  expect(added).toEqual([{ id: "w-multi", names: ["api"] }])
})

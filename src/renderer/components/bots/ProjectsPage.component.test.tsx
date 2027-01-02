import { RegistryProvider } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Suspense } from "react"
import { beforeEach, expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import type { Project, Thread } from "../../../shared/domain.ts"
import "../../index.css"
import { useProjectsPage } from "../../stores/projectsPage.ts"
import { useThreads } from "../../stores/threads.ts"
import { ProjectsPage } from "./ProjectsPage.tsx"

const at = "2026-12-01T00:00:00.000Z"

const project = (id: string, name: string, extra: Partial<Project> = {}): Project => ({
  id,
  name,
  rootPath: `/home/dev/${id}`,
  setupScript: null,
  createdAt: at,
  updatedAt: at,
  linearReview: false,
  folderIds: [],
  kind: "bot",
  actions: [],
  ...extra,
})

const thread = (id: string, projectId: string, extra: Partial<Thread> = {}): Thread => ({
  id,
  projectId,
  worktreeId: null,
  title: id,
  provider: "claude",
  model: "claude-opus-5-5",
  effort: null,
  fastMode: false,
  accessMode: "auto",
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
  turnEndedAt: null,
  snoozedUntil: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: at,
  updatedAt: at,
  ...extra,
})

const folder = project("ledger", "ledger", { kind: "folder" })
const several = [
  folder,
  project("release", "Release train"),
  project("billing", "Billing revamp", { folderIds: ["ledger"] }),
  project("gone", "Archived one", { archivedAt: at }),
]

let projects: ReadonlyArray<Project> = []
let calls: Array<readonly [string, unknown]> = []

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "projects.list") return { result: projects }
    if (method === "environments.list") return { result: { clouds: [] } }
    if (method === "threads.draft" || method === "threads.update") {
      calls.push([method, payload])
      return {
        result:
          method === "threads.draft"
            ? thread("new-chat", "release", { status: "draft" })
            : thread("new-chat", "release", { status: "draft", pinnedAt: at }),
      }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

beforeEach(() => {
  calls = []
  projects = several
  localStorage.clear()
  useProjectsPage.setState({ sort: "activity" })
  useThreads.setState({ byId: {}, drafts: {}, sidechats: {} })
})

const open = async (...threads: ReadonlyArray<Thread>) => {
  useThreads.getState().replaceAll(threads)
  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: "/projects", component: ProjectsPage }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/thread/$threadId",
        component: () => <p>conversation</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/projects"] }),
  })
  await router.load()
  await render(
    <RegistryProvider>
      <Suspense>
        <RouterProvider router={router} />
      </Suspense>
    </RegistryProvider>,
  )
  return router
}

const rows = () => page.getByRole("list", { name: "Projects", exact: true }).getByRole("listitem")
const names = () =>
  rows()
    .elements()
    .map((row) => row.querySelector("[data-slot=project-name]")?.textContent)

const chat = thread("chat", "billing", { updatedAt: "2026-12-02T00:00:00.000Z" })

test("lists active projects by latest activity, and a chosen sort is remembered", async () => {
  await open(chat)
  await expect.poll(names).toStrictEqual(["Billing revamp", "Release train"])
  useThreads
    .getState()
    .upsert(thread("worker", "ledger", { ownerProjectId: "release", updatedAt: "2026-12-03T00:00:00.000Z" }))
  await expect.poll(names).toStrictEqual(["Release train", "Billing revamp"])

  await page.getByRole("button", { name: "Sort by" }).click()
  await page.getByRole("menuitemradio", { name: "Name" }).click()
  await expect.poll(names).toStrictEqual(["Billing revamp", "Release train"])
  expect(localStorage.getItem("hinacode.projectsSort")).toBe("name")
})

test("search matches project and folder names, and Escape clears before it closes", async () => {
  await open(chat)
  await page.getByRole("button", { name: "Search projects" }).click()
  const field = page.getByRole("searchbox", { name: "Search projects" })
  await expect.element(field).toHaveFocus()
  await field.fill("LEDG")
  await expect.poll(names).toStrictEqual(["Billing revamp"])
  await field.fill("release")
  await expect.poll(names).toStrictEqual(["Release train"])
  await field.fill("nothing")
  await expect.element(page.getByText("No matching projects")).toBeVisible()
  await userEvent.keyboard("{Escape}")
  await expect.poll(names).toHaveLength(2)
  await userEvent.keyboard("{Escape}")
  await expect.element(field).not.toBeInTheDocument()
  await expect.element(page.getByRole("button", { name: "Search projects" })).toHaveFocus()
})

test("a row says that a thread of the project waits for the user", async () => {
  await open(
    chat,
    thread("worker", "ledger", { ownerProjectId: "billing", status: "awaiting_approval" }),
    thread("busy", "ledger", { ownerProjectId: "release", status: "running" }),
  )
  await expect.element(rows().nth(0).getByText("1 thread needs you").first()).toBeInTheDocument()
  await expect.element(rows().nth(1).getByText("1 thread running").first()).toBeInTheDocument()
})

test.each([
  ["snoozed", { snoozedUntil: "2999-01-01T00:00:00.000Z" }],
  ["settled", { settledAt: at }],
])("%s threads do not ask for the user or count as new activity", async (_, quiet) => {
  await open(
    chat,
    thread("release-chat", "release", { status: "interrupted", ...quiet }),
    thread("worker", "ledger", { ownerProjectId: "release", status: "interrupted", ...quiet }),
  )
  await expect.poll(names).toStrictEqual(["Billing revamp", "Release train"])
  expect(rows().nth(1).element().querySelector("[data-needs-you]")).toBeNull()
})

test("a right-click in a project's dialog does not open the row's menu", async () => {
  await open(chat)
  await page.getByRole("button", { name: "Actions for Release train" }).click()
  await page.getByRole("menuitem", { name: "Rename…" }).click()
  await page.getByRole("dialog").getByRole("textbox").click({ button: "right" })
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument()
})

test("a project that was never opened can be pinned from its menu", async () => {
  await open(chat)
  await page.getByRole("button", { name: "Actions for Release train" }).click()
  await page.getByRole("menuitem", { name: "Pin", exact: true }).click()
  await expect
    .poll(() => calls)
    .toStrictEqual([
      ["threads.draft", { projectId: "release" }],
      ["threads.update", { id: "new-chat", pinned: true }],
    ])
  await page.getByRole("button", { name: "Actions for Release train" }).click()
  await expect.element(page.getByRole("menuitem", { name: "Unpin", exact: true })).toBeVisible()
})

test("a row opens the project's conversation", async () => {
  const router = await open(chat)
  await page.getByRole("button", { name: /^Release train/ }).click()
  await expect.element(page.getByText("conversation")).toBeVisible()
  expect(router.state.location.pathname).toBe("/thread/new-chat")
})

test("without projects the page says what one is and offers New project", async () => {
  projects = [folder]
  await open()
  await expect.element(page.getByRole("heading", { name: "No projects yet" })).toBeVisible()
  await page.getByRole("button", { name: "New project" }).click()
  await expect.element(page.getByRole("dialog", { name: "New project" })).toBeVisible()
})

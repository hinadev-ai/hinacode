import { RegistryProvider } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Suspense } from "react"
import { beforeEach, expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import type { Project, Thread } from "../../../shared/domain.ts"
import "../../index.css"
import { useThreads } from "../../stores/threads.ts"
import { BotList } from "./BotList.tsx"
import { BotsLink } from "./BotNavigation.tsx"

const at = "2026-12-01T00:00:00.000Z"

const project = (id: string, kind: Project["kind"]): Project => ({
  id,
  name: id,
  rootPath: `/code/${id}`,
  setupScript: null,
  createdAt: at,
  updatedAt: at,
  linearReview: false,
  kind,
  actions: [],
})

const thread = (id: string, fields: Partial<Thread>): Thread => ({
  id,
  projectId: "Scout",
  worktreeId: null,
  title: "Scout",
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
  snoozedUntil: null,
  settledAt: null,
  turnEndedAt: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: at,
  updatedAt: at,
  ...fields,
})

let projects: ReadonlyArray<Project> = []
let calls: Array<string> = []
let chat = thread("chat", {})

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    calls.push(method)
    if (method === "projects.list") return { result: projects }
    if (method === "bots.items") return { result: [] }
    if (method === "threads.draft") return { result: chat }
    if (method === "threads.archive") {
      const archived = { ...chat, status: "archived" as const }
      chat = thread("fresh", { status: "draft" })
      return { result: archived }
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
  projects = [project("web", "folder"), project("Scout", "bot"), project("Helper", "bot")]
  calls = []
  chat = thread("chat", {})
  useThreads.getState().replaceAll([chat])
})

const open = async () => {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <BotsLink />
        <BotList />
      </>
    ),
  })
  const threadRoute = createRoute({ getParentRoute: () => rootRoute, path: "/thread/$threadId" })
  const router = createRouter({
    routeTree: rootRoute.addChildren([threadRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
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

const bot = (name: RegExp) => page.getByRole("listitem").getByRole("button", { name }).first()

test("clicking a bot opens its one conversation", async () => {
  const router = await open()
  await expect.element(page.getByRole("listitem")).toHaveLength(2)
  await bot(/Scout/).click()
  await expect.poll(() => router.state.location.pathname).toBe("/thread/chat")
  expect(calls).not.toContain("threads.create")
})

test("resetting puts the conversation away and opens a fresh one", async () => {
  const router = await open()
  await page.getByRole("button", { name: "Actions for Scout" }).click()
  await page.getByRole("menuitem", { name: "Reset conversation" }).click()
  await expect.poll(() => router.state.location.pathname).toBe("/thread/fresh")
  expect(useThreads.getState().byId["chat"]?.status).toBe("archived")
})

test("a bot nobody has talked to has nothing to reset", async () => {
  await open()
  await page.getByRole("button", { name: "Actions for Helper" }).click()
  await expect
    .element(page.getByRole("menuitem", { name: "Reset conversation" }))
    .toHaveAttribute("aria-disabled", "true")
})

test("without bots the list offers to make one", async () => {
  projects = [project("web", "folder")]
  await open()
  await expect.element(page.getByText("No bots yet")).toBeVisible()
  await page.getByRole("button", { name: "New bot" }).last().click()
  await expect.element(page.getByRole("dialog", { name: "New bot" })).toBeVisible()
})

test("a bot awaiting approval gets a badge and sorts ahead of idle bots", async () => {
  useThreads
    .getState()
    .upsert(thread("approval", { title: "Helper", projectId: "Helper", status: "awaiting_approval" }))
  await open()
  await expect.element(page.getByRole("link", { name: /Bots that need you: 1/ })).toBeVisible()
  await expect.element(page.getByRole("listitem").first().getByText("Helper", { exact: true })).toBeVisible()
  await page.getByRole("searchbox", { name: "Search bots" }).fill("scout")
  await expect.element(page.getByRole("listitem")).toHaveLength(1)
  await expect.element(bot(/Scout/)).toBeVisible()
  await page.getByRole("searchbox").fill("missing")
  await expect.element(page.getByText("No matching bots")).toBeVisible()
})

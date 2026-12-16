import { RegistryProvider } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Suspense } from "react"
import { beforeEach, expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import type { BotItem, Project, Thread } from "../../../shared/domain.ts"
import "../../index.css"
import { BotsRoute } from "../../routes/bots.tsx"
import { useDrafts } from "../../stores/drafts.ts"
import { useThreads } from "../../stores/threads.ts"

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

const thread = (id: string, projectId: string, createdBy: string): Thread => ({
  id,
  projectId,
  worktreeId: null,
  title: id,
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
  queue: [],
  scheduled: [],
  createdBy,
  createdAt: at,
  updatedAt: at,
})

const question: BotItem = {
  id: "item",
  projectId: "Scout",
  number: 1,
  threadId: "Plan the week",
  title: "Pick a release day",
  status: "needs_you",
  note: null,
  ask: { question: "Ship on Friday?", options: [] },
  createdAt: at,
  updatedAt: at,
}

let projects: ReadonlyArray<Project> = []
let itemsFail = false

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "projects.list") return { result: projects }
    if (method === "bots.items") {
      if (itemsFail) return { error: { tag: "EnvironmentOffline", message: "the machine is offline" } }
      return { result: (payload as { projectId: string }).projectId === "Scout" ? [question] : [] }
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
  itemsFail = false
  useDrafts.setState({ byThreadId: {} })
  projects = [project("web", "folder"), project("Helper", "bot"), project("Scout", "bot")]
  useThreads
    .getState()
    .replaceAll([thread("Plan the week", "Scout", "user"), thread("Fix login", "web", "thread:Plan the week")])
})

const openPage = async () => {
  const rootRoute = createRootRoute()
  const botsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/bots",
    component: BotsRoute,
    validateSearch: (search: Record<string, unknown>): { bot?: string } =>
      typeof search.bot === "string" ? { bot: search.bot } : {},
  })
  const threadRoute = createRoute({ getParentRoute: () => rootRoute, path: "/thread/$threadId", component: () => null })
  const router = createRouter({
    routeTree: rootRoute.addChildren([botsRoute, threadRoute]),
    history: createMemoryHistory({ initialEntries: ["/bots"] }),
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

const botLink = (name: RegExp) => page.getByRole("navigation", { name: "Bots" }).getByRole("link", { name })
const detail = (name: string) => page.getByRole("heading", { level: 2, name })

test("lists only bots, opens the first and marks the one that needs you", async () => {
  await openPage()
  await expect.element(detail("Helper")).toBeVisible()
  await expect.element(page.getByText("No threads yet")).toBeVisible()
  await expect.element(botLink(/Scout.*Needs you/)).toBeVisible()
  await expect.element(botLink(/web/)).not.toBeInTheDocument()
})

test("a bot shows its question, its threads and the threads it started in projects", async () => {
  await openPage()
  await botLink(/Scout/).click()
  await expect.element(detail("Scout")).toBeVisible()
  await expect.element(page.getByText("Ship on Friday?")).toBeVisible()
  await expect
    .element(page.getByRole("region", { name: "Threads", exact: true }).getByRole("link", { name: /Plan the week/ }))
    .toBeVisible()
  await expect
    .element(page.getByRole("region", { name: "Threads in your projects" }).getByRole("link", { name: /Fix login/ }))
    .toBeVisible()
})

test("a compact window shows one pane at a time and moves focus into it", async () => {
  await page.viewport(600, 800)
  await openPage()
  await expect.element(detail("Helper")).not.toBeInTheDocument()
  await botLink(/Scout/).click()
  await expect.element(page.getByRole("region", { name: "Scout" })).toHaveFocus()
  await page.getByText("Back to bots").click()
  await expect.element(page.getByRole("navigation", { name: "Bots" })).toHaveFocus()
})

test("without bots the page offers to make one", async () => {
  projects = [project("web", "folder")]
  await openPage()
  await expect.element(page.getByText("No bots yet")).toBeVisible()
  await page.getByRole("button", { name: "New bot" }).last().click()
  await expect.element(page.getByRole("dialog", { name: "New bot" })).toBeVisible()
})

test("an unsent draft is listed with the bot's threads", async () => {
  useThreads.getState().upsert({ ...thread("draft", "Helper", "user"), status: "draft" })
  useDrafts.getState().setText("draft", "Check the release notes")
  await openPage()
  await expect.element(page.getByRole("link", { name: /Check the release notes/ })).toBeVisible()
  await expect.element(page.getByText("No threads yet")).not.toBeInTheDocument()
})

test("items that fail to load say so and can be retried", async () => {
  itemsFail = true
  await openPage()
  await botLink(/Scout/).click()
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Could not load this bot's items: the machine is offline")
  itemsFail = false
  await page.getByRole("button", { name: "Retry" }).click()
  await expect.element(page.getByText("Ship on Friday?")).toBeVisible()
})

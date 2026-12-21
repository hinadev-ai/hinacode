import { RegistryProvider } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Suspense } from "react"
import { beforeEach, expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import { defaultSettings, type BotItem, type Project, type Routine, type Thread } from "../../../shared/domain.ts"
import "../../index.css"
import { useThreads } from "../../stores/threads.ts"
import { BotView } from "./BotView.tsx"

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

const makeThread = (id: string, fields: Partial<Thread>): Thread => ({
  id,
  projectId: "web",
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
  turnEndedAt: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: at,
  updatedAt: at,
  ...fields,
})

let projects: ReadonlyArray<Project> = []
let items: ReadonlyArray<BotItem> = []
let routines: ReadonlyArray<Routine> = []
let calls: Array<{ readonly method: string; readonly payload: unknown }> = []

const botChat = makeThread("bot-chat", { projectId: "Conductor", title: "Conductor" })

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    calls.push({ method, payload })
    if (method === "projects.list") return { result: projects }
    if (method === "settings.get")
      return { result: { ...defaultSettings, experimental: { ...defaultSettings.experimental, tinyVm: true } } }
    if (method === "vm.get") return { result: { status: "none" } }
    if (method === "vm.start")
      return {
        result: {
          status: "running",
          provider: "sbx",
          sandboxId: "sbx-bot-1",
          template: "default",
          profile: "off",
          control: "agent",
        },
      }
    if (method === "bots.items") return { result: items }
    if (method === "bots.connectors") return { result: [] }
    if (method === "routines.list") return { result: routines }
    if (method === "routines.run")
      return {
        result: {
          id: "run-1",
          routineId: "routine-1",
          source: "manual",
          status: "started",
          threadId: botChat.id,
          error: null,
          createdAt: at,
        },
      }
    if (method === "threads.steer") return { result: undefined }
    if (method === "pullRequests.all") return { result: [] }
    if (method === "projects.currentBranch") return { result: "main" }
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
  projects = [project("web", "folder"), project("Conductor", "bot")]
  items = [
    {
      id: "item-1",
      projectId: "Conductor",
      number: 1,
      threadId: botChat.id,
      targetThreadId: "worker-limited",
      title: "Unblock quota-limited PRs",
      status: "in_progress",
      note: "Checking spare account limits",
      ask: null,
      steps: [
        { text: "List limited threads", status: "completed" },
        { text: "Switch spare accounts", status: "in_progress" },
      ],
      createdAt: at,
      updatedAt: at,
    },
  ]
  routines = [
    {
      id: "routine-1",
      projectId: "Conductor",
      name: "Morning triage",
      enabled: true,
      prompt: "Check stuck threads",
      provider: "claude",
      model: "claude-sonnet-5-5",
      effort: null,
      workspace: "local",
      schedule: { cron: "0 9 * * 1-5", timezone: "UTC" },
      nextRunAt: "2026-12-02T09:00:00.000Z",
      lastRun: null,
      createdAt: at,
      updatedAt: at,
    },
  ]
  useThreads.getState().replaceAll([
    botChat,
    makeThread("worker-running", { title: "Build API", status: "running" }),
    makeThread("worker-limited", {
      title: "Fix flaky auth test",
      status: "limited",
      usageLimit: { kind: "usage", message: "Limit reached", reset: null },
    }),
    makeThread("worker-question", { title: "Database migration", status: "awaiting_approval" }),
  ])
})

const open = async () => {
  const rootRoute = createRootRoute({ component: () => <BotView thread={botChat} /> })
  const threadRoute = createRoute({ getParentRoute: () => rootRoute, path: "/thread/$threadId" })
  const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/settings" })
  const router = createRouter({
    routeTree: rootRoute.addChildren([threadRoute, settingsRoute]),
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

test("shows workspace pulse, triages attention threads, links item threads, shows steps, and runs routines", async () => {
  const router = await open()

  await expect.element(page.getByText("3 active")).toBeVisible()
  await expect.element(page.getByText("1 running")).toBeVisible()
  await expect.element(page.getByText("2 need attention")).toBeVisible()
  await expect.element(page.getByText("1 waiting")).toBeVisible()
  await expect.element(page.getByText("1 quota limited")).toBeVisible()

  await page.getByRole("button", { name: "Triage with bot" }).click()
  await expect
    .poll(() => calls.find((call) => call.method === "threads.steer")?.payload)
    .toMatchObject({ threadId: botChat.id })

  await expect.element(page.getByText("Bot VM")).toBeVisible()
  await page.getByRole("button", { name: "Start VM" }).click()
  await expect
    .poll(() => calls.find((call) => call.method === "vm.start")?.payload)
    .toStrictEqual({ threadId: botChat.id })

  await expect.element(page.getByText("1 of 2 done")).toBeVisible()
  await expect.element(page.getByText("List limited threads")).toBeVisible()
  await expect.element(page.getByText("Switch spare accounts")).toBeVisible()

  await expect.element(page.getByText("Morning triage")).toBeVisible()
  await page.getByRole("button", { name: "Run Morning triage" }).click()
  await expect
    .poll(() => calls.find((call) => call.method === "routines.run")?.payload)
    .toStrictEqual({ id: "routine-1" })

  await page.getByRole("link", { name: "Open thread Fix flaky auth test" }).click()
  await expect.poll(() => router.state.location.pathname).toBe("/thread/worker-limited")
})

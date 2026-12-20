import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router"
import { Schema } from "effect"
import { beforeEach, expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../shared/contract.ts"
import { defaultClientSettings, type Thread } from "../../shared/domain.ts"
import "../index.css"
import { NEW_THREAD_PREFIX, usePalette } from "../palette/usePalette.ts"
import { useThreads } from "../stores/threads.ts"
import { EMPTY_WORKSPACE_TABS, pullRequestsTab, threadTab, useWorkspaceTabs } from "../stores/workspaceTabs.ts"
import { WorkspaceTabBar } from "./WorkspaceTabBar.tsx"

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    if (method === "projects.list") {
      return {
        result: [
          {
            id: "project-1",
            name: "hinacode",
            rootPath: "/code/hinacode",
            setupScript: null,
            createdAt: "2026-11-01T00:00:00.000Z",
            updatedAt: "2026-11-01T00:00:00.000Z",
          },
          {
            id: "chats",
            kind: "chats",
            name: "Chats",
            rootPath: "/data/chats",
            setupScript: null,
            createdAt: "2026-11-01T00:00:00.000Z",
            updatedAt: "2026-11-01T00:00:00.000Z",
          },
        ],
      } as never
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge, configurable: true })

const makeThread = (id: string, title: string, status: Thread["status"] = "idle"): Thread =>
  ({
    id,
    projectId: "project-1",
    title,
    provider: "claude",
    model: "claude-sonnet-4-6",
    status,
    sortIndex: 0,
    pinnedAt: null,
    settledAt: null,
    snoozedUntil: null,
    worktreeId: null,
    sideOf: null,
    usageLimit: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  }) as unknown as Thread

const makeRouter = (initialPath: string) => {
  const rootRoute = createRootRoute({
    component: () => (
      <div className="flex h-dvh flex-col">
        <WorkspaceTabBar />
        <Outlet />
      </div>
    ),
  })
  const homeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <div data-testid="route">home</div>,
  })
  const threadRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/thread/$threadId",
    component: () => {
      const { threadId } = threadRoute.useParams()
      return <div data-testid="route">thread:{threadId}</div>
    },
  })
  const pullRequestsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/pull-requests",
    component: () => <div data-testid="route">pull-requests</div>,
  })
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings",
    component: () => <div data-testid="route">settings</div>,
  })
  return createRouter({
    routeTree: rootRoute.addChildren([homeRoute, threadRoute, pullRequestsRoute, settingsRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  })
}

const tabByName = (name: string) => page.getByRole("tab", { name })

beforeEach(async () => {
  await page.viewport(1280, 900)
  useWorkspaceTabs.setState(EMPTY_WORKSPACE_TABS)
  usePalette.getState().hide()
  useThreads.setState({
    byId: {
      t1: makeThread("t1", "Fix auth flow", "running"),
      t2: makeThread("t2", "Add workspace tabs", "awaiting_approval"),
      t3: makeThread("t3", "Clean up logs", "idle"),
    },
    drafts: {},
    sidechats: {},
  })
})

test("a chat draft uses the action label instead of the generated thread name", async () => {
  const draft = { ...makeThread("draft", "thread-12345", "draft"), projectId: "chats" }
  useThreads.setState({ drafts: { draft } })
  await render(<RouterProvider router={makeRouter("/thread/draft")} />)

  await expect.element(tabByName("New chat")).toHaveAttribute("aria-selected", "true")
  await page.getByRole("button", { name: "All open tabs" }).click()
  await expect.element(page.getByRole("menuitem", { name: /New chat/ })).toBeVisible()
})

test("opens tabs as navigation resolves and marks the current route tab selected", async () => {
  const router = makeRouter("/thread/t1")
  await render(<RouterProvider router={router} />)

  await expect.element(page.getByRole("tablist", { name: "Thread tabs" })).toBeVisible()
  await expect.element(tabByName("Fix auth flow")).toHaveAttribute("aria-selected", "true")

  await router.navigate({ to: "/thread/$threadId", params: { threadId: "t2" } })
  await expect.element(tabByName("Add workspace tabs")).toHaveAttribute("aria-selected", "true")
  await expect.element(tabByName("Fix auth flow")).toHaveAttribute("aria-selected", "false")

  await router.navigate({ to: "/pull-requests" })
  await expect.element(tabByName("Pull requests")).toHaveAttribute("aria-selected", "true")
})

test("visiting settings preserves open tabs and clicking a tab returns to it", async () => {
  useWorkspaceTabs.setState({
    tabs: [threadTab("t1"), threadTab("t2")],
    activeId: "thread:t1",
    closed: [],
  })
  const router = makeRouter("/thread/t1")
  await render(<RouterProvider router={router} />)

  await router.navigate({ to: "/settings" })
  await expect.element(page.getByTestId("route")).toHaveTextContent("settings")
  await expect.element(tabByName("Fix auth flow")).toHaveAttribute("aria-selected", "false")
  await expect.element(tabByName("Add workspace tabs")).toHaveAttribute("aria-selected", "false")

  await tabByName("Add workspace tabs").click()
  await expect.element(page.getByTestId("route")).toHaveTextContent("thread:t2")
  await expect.element(tabByName("Add workspace tabs")).toHaveAttribute("aria-selected", "true")
})

test("middle-click closes a tab and navigates to the neighbor when closing the active tab", async () => {
  useWorkspaceTabs.setState({
    tabs: [threadTab("t1"), threadTab("t2"), threadTab("t3")],
    activeId: "thread:t2",
    closed: [],
  })
  const router = makeRouter("/thread/t2")
  await render(<RouterProvider router={router} />)

  await userEvent.click(tabByName("Add workspace tabs"), { button: "middle" })
  await expect.element(tabByName("Add workspace tabs")).not.toBeInTheDocument()
  await expect.element(page.getByTestId("route")).toHaveTextContent("thread:t3")
  await expect.element(tabByName("Clean up logs")).toHaveAttribute("aria-selected", "true")
})

test("roving arrow keys wrap and Delete closes the focused tab", async () => {
  useWorkspaceTabs.setState({
    tabs: [threadTab("t1"), threadTab("t2")],
    activeId: "thread:t1",
    closed: [],
  })
  const router = makeRouter("/thread/t1")
  await render(<RouterProvider router={router} />)

  await tabByName("Fix auth flow").click()
  await userEvent.keyboard("{ArrowRight}")
  await expect.element(tabByName("Add workspace tabs")).toHaveAttribute("aria-selected", "true")
  await expect.element(tabByName("Add workspace tabs")).toHaveFocus()

  await userEvent.keyboard("{ArrowRight}")
  await expect.element(tabByName("Fix auth flow")).toHaveAttribute("aria-selected", "true")

  await userEvent.keyboard("{Alt>}{ArrowRight}{/Alt}")
  await expect.element(tabByName("Fix auth flow")).toHaveAttribute("aria-selected", "true")

  await userEvent.keyboard("{Delete}")
  await expect.element(tabByName("Fix auth flow")).not.toBeInTheDocument()
  await expect.element(tabByName("Add workspace tabs")).toHaveFocus()
  await expect.element(page.getByTestId("route")).toHaveTextContent("thread:t2")
})

test("context menu pins tabs, preserves pinned tabs on close others, and reopens closed tabs", async () => {
  useWorkspaceTabs.setState({
    tabs: [threadTab("t1"), threadTab("t2"), pullRequestsTab()],
    activeId: "thread:t1",
    closed: [],
  })
  const router = makeRouter("/thread/t1")
  await render(<RouterProvider router={router} />)

  await tabByName("Pull requests").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Pin tab" }).click()
  expect(useWorkspaceTabs.getState().tabs.map((tab) => `${tab.id}${tab.pinned ? "*" : ""}`)).toStrictEqual([
    "pull-requests*",
    "thread:t1",
    "thread:t2",
  ])

  await tabByName("Fix auth flow").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Close other tabs" }).click()
  expect(useWorkspaceTabs.getState().tabs.map((tab) => tab.id)).toStrictEqual(["pull-requests", "thread:t1"])

  await tabByName("Fix auth flow").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Reopen closed tab" }).click()
  await expect.element(tabByName("Add workspace tabs")).toBeVisible()
  await expect.element(page.getByTestId("route")).toHaveTextContent("thread:t2")
})

test("clicking the new tab button opens the new-thread palette", async () => {
  const router = makeRouter("/thread/t1")
  await render(<RouterProvider router={router} />)

  await page.getByRole("button", { name: "New tab" }).click()
  await expect.poll(() => usePalette.getState().open).toBe(true)
  expect(usePalette.getState().query).toBe(NEW_THREAD_PREFIX)
})

test("removing a thread closes its tab and navigates to the neighbor", async () => {
  useWorkspaceTabs.setState({
    tabs: [threadTab("t1"), threadTab("t2")],
    activeId: "thread:t1",
    closed: [],
  })
  const router = makeRouter("/thread/t1")
  await render(<RouterProvider router={router} />)
  await expect.element(tabByName("Fix auth flow")).toBeVisible()

  useThreads.getState().remove("t1")
  await expect.element(tabByName("Fix auth flow")).not.toBeInTheDocument()
  await expect.element(page.getByTestId("route")).toHaveTextContent("thread:t2")
})

test("split toggle button and context menu open and close split thread view", async () => {
  useWorkspaceTabs.setState({
    tabs: [threadTab("t1"), threadTab("t2")],
    activeId: "thread:t1",
    closed: [],
    splitThreadId: null,
  })
  const router = makeRouter("/thread/t1")
  await render(<RouterProvider router={router} />)

  await tabByName("Add workspace tabs").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Open to the side" }).click()
  expect(useWorkspaceTabs.getState().splitThreadId).toBe("t2")

  const closeSplitButton = page.getByRole("button", { name: "Close split view" })
  await expect.element(closeSplitButton).toHaveAttribute("aria-pressed", "true")
  await closeSplitButton.click()
  expect(useWorkspaceTabs.getState().splitThreadId).toBeNull()

  const openSplitButton = page.getByRole("button", { name: "Toggle split thread view" })
  await openSplitButton.click()
  expect(useWorkspaceTabs.getState().splitThreadId).toBe("t2")
})

test("all open tabs dropdown jumps to open tabs and reopens recently closed tabs", async () => {
  useWorkspaceTabs.setState({
    tabs: [threadTab("t1"), threadTab("t2")],
    activeId: "thread:t1",
    closed: [threadTab("t3")],
    splitThreadId: null,
  })
  const router = makeRouter("/thread/t1")
  await render(<RouterProvider router={router} />)

  await page.getByRole("button", { name: "All open tabs" }).click()
  await page.getByRole("menuitem", { name: /Clean up logs/ }).click()
  await expect.element(page.getByTestId("route")).toHaveTextContent("thread:t3")
  await expect.element(tabByName("Clean up logs")).toHaveAttribute("aria-selected", "true")
})

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router"
import { Schema } from "effect"
import { beforeEach, expect, onTestFinished, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../shared/contract.ts"
import { defaultClientSettings, type Thread } from "../../shared/domain.ts"
import "../index.css"
import { NEW_THREAD_PREFIX, usePalette } from "../palette/usePalette.ts"
import { useThreads } from "../stores/threads.ts"
import { useUi } from "../stores/ui.ts"
import { EMPTY_WORKSPACE_TABS, pullRequestsTab, threadTab, useWorkspaceTabs } from "../stores/workspaceTabs.ts"
import { DraftRows, SidebarThreadList } from "./SidebarThreadList.tsx"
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
            id: "bot-project",
            name: "Helper",
            kind: "bot",
            rootPath: "/bots/helper",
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

function Shell({ sidebar, reorderable }: { readonly sidebar: boolean; readonly reorderable: boolean }) {
  const thread = useThreads((state) => state.byId["t3"])
  const draft = useThreads((state) => state.drafts["draft"])
  const botThread = useThreads((state) => state.byId["bot1"])
  return (
    <div className="flex h-dvh flex-col">
      <WorkspaceTabBar />
      {sidebar && thread && botThread && (
        <SidebarThreadList group="test" reorderable={reorderable} threads={[thread, botThread]} />
      )}
      {sidebar && draft && <DraftRows drafts={[{ thread: draft, title: draft.title }]} className="" />}
      <Outlet />
    </div>
  )
}

const makeRouter = (initialPath: string, { sidebar = false, reorderable = false } = {}) => {
  const rootRoute = createRootRoute({ component: () => <Shell sidebar={sidebar} reorderable={reorderable} /> })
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
      bot1: { ...makeThread("bot1", "Ask the helper"), projectId: "bot-project" },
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

const tabIds = () => useWorkspaceTabs.getState().tabs.map((tab) => tab.id)

test("navigation reuses the active thread tab in place and focuses open tabs", async () => {
  useWorkspaceTabs.setState({ tabs: [threadTab("t3", true)], activeId: "thread:t3", closed: [] })
  const router = makeRouter("/thread/t1")
  await render(<RouterProvider router={router} />)

  await expect.element(page.getByRole("tablist", { name: "Thread tabs" })).toBeVisible()
  await expect.element(tabByName("Fix auth flow")).toHaveAttribute("aria-selected", "true")

  await router.navigate({ to: "/thread/$threadId", params: { threadId: "t2" } })
  await expect.element(tabByName("Add workspace tabs")).toHaveAttribute("aria-selected", "true")
  await expect.element(tabByName("Fix auth flow")).not.toBeInTheDocument()
  expect(tabIds()).toStrictEqual(["thread:t3", "thread:t2"])

  await router.navigate({ to: "/thread/$threadId", params: { threadId: "t3" } })
  await expect.element(tabByName("Clean up logs")).toHaveAttribute("aria-selected", "true")
  expect(tabIds()).toStrictEqual(["thread:t3", "thread:t2"])

  await router.navigate({ to: "/thread/$threadId", params: { threadId: "t1" } })
  await expect.element(tabByName("Fix auth flow")).toHaveAttribute("aria-selected", "true")
  expect(tabIds()).toStrictEqual(["thread:t3", "thread:t2", "thread:t1"])

  await router.navigate({ to: "/pull-requests" })
  await expect.element(tabByName("Pull requests")).toHaveAttribute("aria-selected", "true")
  expect(tabIds()).toStrictEqual(["thread:t3", "thread:t2", "thread:t1", "pull-requests"])
})

test("cancelling the new tab palette does not change how the next click opens", async () => {
  const router = makeRouter("/thread/t1")
  await render(<RouterProvider router={router} />)
  await expect.element(tabByName("Fix auth flow")).toBeVisible()

  await page.getByRole("button", { name: "New tab" }).click()
  await expect.poll(() => usePalette.getState().open).toBe(true)
  expect(usePalette.getState().query).toBe(NEW_THREAD_PREFIX)
  usePalette.getState().hide()
  await router.navigate({ to: "/thread/$threadId", params: { threadId: "t3" } })
  await expect.element(tabByName("Clean up logs")).toHaveAttribute("aria-selected", "true")
  expect(tabIds()).toStrictEqual(["thread:t3"])
})

test("mod-click on a sidebar thread opens and activates another tab", async () => {
  const router = makeRouter("/thread/t1", { sidebar: true })
  await render(<RouterProvider router={router} />)
  await expect.element(tabByName("Fix auth flow")).toBeVisible()
  const row = page.getByRole("link", { name: "Clean up logs" })

  await userEvent.click(row, { button: "middle" })
  expect(tabIds()).toStrictEqual(["thread:t1", "thread:t3"])
  await expect.element(tabByName("Fix auth flow")).toHaveAttribute("aria-selected", "true")
  useWorkspaceTabs.getState().close("thread:t3")

  await userEvent.keyboard("{Control>}")
  await row.click()
  await userEvent.keyboard("{/Control}")
  await expect.element(page.getByTestId("route")).toHaveTextContent("thread:t3")
  await expect.element(tabByName("Clean up logs")).toHaveAttribute("aria-selected", "true")
  expect(tabIds()).toStrictEqual(["thread:t1", "thread:t3"])

  await userEvent.keyboard("{Meta>}")
  await page.getByRole("link", { name: "Ask the helper" }).click()
  await userEvent.keyboard("{/Meta}")
  await expect.element(page.getByTestId("route")).toHaveTextContent("thread:bot1")
  expect(tabIds()).toStrictEqual(["thread:t1", "thread:t3", "thread:bot1"])
})

test("following a worker thread reveals its conversation instead of leaving the work drawer over it", async () => {
  const router = makeRouter("/thread/bot1", { sidebar: true })
  await render(<RouterProvider router={router} />)
  useUi.getState().setSidePanelOverlayOpen(true)
  await page.getByRole("link", { name: "Clean up logs" }).click()
  await expect.element(page.getByTestId("route")).toHaveTextContent("thread:t3")
  expect(useUi.getState().sidePanelOverlayOpen).toBe(false)
})

test("Ctrl-click opens an unsent draft alongside the current thread", async () => {
  useThreads.getState().upsert(makeThread("draft", "Unsent notes", "draft"))
  const router = makeRouter("/thread/t1", { sidebar: true })
  await render(<RouterProvider router={router} />)
  await expect.element(tabByName("Fix auth flow")).toBeVisible()
  await userEvent.keyboard("{Control>}")
  await page.getByRole("link", { name: "Unsent notes" }).click()
  await userEvent.keyboard("{/Control}")
  await expect.element(tabByName("New thread")).toHaveAttribute("aria-selected", "true")
  expect(tabIds()).toStrictEqual(["thread:t1", "thread:draft"])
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

const openManyTabs = async () => {
  const threads = Array.from({ length: 25 }, (_, index) => makeThread(`many${index}`, `Long running task ${index}`))
  useThreads.setState({ byId: Object.fromEntries(threads.map((thread) => [thread.id, thread])) })
  useWorkspaceTabs.setState({
    tabs: threads.map((thread) => threadTab(thread.id)),
    activeId: "thread:many0",
    closed: [],
  })
  await render(<RouterProvider router={makeRouter("/thread/many0")} />)
  await expect.element(page.getByRole("tab", { name: "Long running task 0" })).toBeVisible()
  const list = page.getByRole("tablist", { name: "Thread tabs" }).element() as HTMLElement
  expect(list.scrollWidth).toBeGreaterThan(list.clientWidth)
  return list
}

test("tabs that overflow keep their scrollbar hidden after a spreadsheet has loaded", async () => {
  const list = await openManyTabs()
  await import("./sheet/SheetView.tsx")
  expect(getComputedStyle(list).scrollbarWidth).toBe("none")
})

test("a vertical wheel scrolls tabs that overflow sideways, and the selected tab comes back into view", async () => {
  const list = await openManyTabs()
  await userEvent.wheel(list, { delta: { y: 400 } })
  await expect.poll(() => list.scrollLeft).toBe(400)

  tabByName("Long running task 5").element().focus()
  await userEvent.keyboard("{End}")
  await expect.element(tabByName("Long running task 24")).toHaveFocus()
  await expect.element(tabByName("Long running task 24")).toBeInViewport({ ratio: 1 })
  await userEvent.keyboard("{Home}")
  await expect.poll(() => list.scrollLeft).toBe(0)
})

test("switching tabs starts no transition on the tabs or the sidebar rows", async () => {
  document.documentElement.dataset["theme"] = "hina-dark"
  onTestFinished(() => void delete document.documentElement.dataset["theme"])
  useWorkspaceTabs.setState({ tabs: [threadTab("t3"), threadTab("bot1")], activeId: "thread:t3", closed: [] })
  await render(<RouterProvider router={makeRouter("/thread/t3", { sidebar: true })} />)
  await expect.element(tabByName("Clean up logs")).toHaveAttribute("aria-selected", "true")
  await userEvent.hover(page.getByTestId("route"))
  await Promise.all(document.getAnimations().map((animation) => animation.finished))

  const started: Array<string> = []
  const record = (event: TransitionEvent) => started.push(`${(event.target as Element).tagName} ${event.propertyName}`)
  document.addEventListener("transitionrun", record)
  ;(tabByName("Helper").element() as HTMLElement).click()
  await expect.element(tabByName("Helper")).toHaveAttribute("aria-selected", "true")
  await expect.element(page.getByTestId("route")).toHaveTextContent("thread:bot1")
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  document.removeEventListener("transitionrun", record)

  expect(started).toStrictEqual([])
})

test("a sidebar row moved with the keyboard glides to its new place", async () => {
  await render(<RouterProvider router={makeRouter("/", { sidebar: true, reorderable: true })} />)
  const handle = page.getByRole("button", { name: "Reorder Clean up logs" }).element() as HTMLElement
  const row = handle.closest("li")!
  handle.focus()
  await userEvent.keyboard(" ")
  await expect.poll(() => row.dataset["dragging"]).toBe("true")

  const moved: Array<string> = []
  row.addEventListener("transitionrun", (event) => event.target === row && moved.push(event.propertyName))
  await userEvent.keyboard("{ArrowDown}")

  await expect.poll(() => moved).toContain("translate")
  await userEvent.keyboard("{Escape}")
})

test("a tab describes its thread's status without changing its name", async () => {
  await render(<RouterProvider router={makeRouter("/thread/t1")} />)
  await expect.element(tabByName("Fix auth flow")).toHaveAccessibleDescription("Running")
})

test("typing a thread's name in the tabs menu finds a thread that shows a status", async () => {
  useWorkspaceTabs.setState({ tabs: [threadTab("t3"), threadTab("t1")], activeId: "thread:t3", closed: [] })
  await render(<RouterProvider router={makeRouter("/thread/t3")} />)
  await page.getByRole("button", { name: "All open tabs" }).click()
  const item = page.getByRole("menuitem", { name: /Fix auth flow/ })
  await expect.element(item).toBeVisible()
  await userEvent.keyboard("f")
  await expect.element(item).toHaveFocus()
})

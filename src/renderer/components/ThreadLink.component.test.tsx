import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { beforeEach, expect, onTestFinished, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { Thread } from "../../shared/domain.ts"
import { InSplitPane } from "../lib/paneThread.ts"
import { focusShownThread, setShownThreads } from "../lib/shownThreads.ts"
import { useProjectPanels } from "../stores/projectPanels.ts"
import { useUi } from "../stores/ui.ts"
import { useWorkspaceTabs } from "../stores/workspaceTabs.ts"
import { ThreadLink } from "./ThreadLink.tsx"
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu.tsx"

const thread = (id: string) => ({ id, projectId: "ledger", title: id, status: "idle" }) as Thread

const show = async (path: string, inSplitPane: boolean) => {
  const root = createRootRoute()
  const route = createRoute({
    getParentRoute: () => root,
    path: "/thread/$threadId",
    component: () => (
      <InSplitPane value={inSplitPane}>
        {["first", "second", "third"].map((id) => (
          <ThreadLink key={id} thread={thread(id)}>
            {id}
          </ThreadLink>
        ))}
      </InSplitPane>
    ),
  })
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  await render(<RouterProvider router={router as never} />)
  return router
}

const click = (name: string) => page.getByRole("link", { name, exact: true }).click()

beforeEach(() => {
  useWorkspaceTabs.getState().openSplit("second")
  useUi.setState({ threadFocusRequest: null, sidePanelOverlayOpen: false, sidebarOverlayOpen: false })
  setShownThreads({ page: "first", beside: "second", floating: null, pageHasComposer: true })
})

test("a link beside opens beside and leaves the page", async () => {
  const router = await show("/thread/first", true)
  await click("third")
  expect(useWorkspaceTabs.getState().splitThreadId).toBe("third")
  expect(router.state.location.href).toBe("/thread/first")
})

test("a link to a thread on screen focuses it", async () => {
  const router = await show("/thread/first", false)
  await click("second")
  expect(useUi.getState().threadFocusRequest).toEqual({ threadId: "second" })
  expect(router.state.location.href).toBe("/thread/first")
})

test("a link beside returns the page from a sub-agent to its conversation", async () => {
  setShownThreads({ page: "first", beside: "second", floating: null, pageHasComposer: false })
  const router = await show("/thread/first?agent=call-1", true)
  await click("first")
  await expect.poll(() => router.state.location.href).toBe("/thread/first")
  expect(useWorkspaceTabs.getState().splitThreadId).toBe("second")
})

test("a link to a split that is not on screen opens as the page", async () => {
  setShownThreads({ page: "first", beside: null, floating: null, pageHasComposer: true })
  const router = await show("/thread/first", false)
  await click("second")
  await expect.poll(() => router.state.location.href).toBe("/thread/second")
})

test.each(["sidePanelOverlayOpen", "sidebarOverlayOpen"])("a link opens as the page while %s", async (overlay) => {
  await page.viewport(700, 600)
  useUi.setState({ [overlay]: true })
  const router = await show("/thread/first", false)
  await click("second")
  await expect.poll(() => router.state.location.href).toBe("/thread/second")
  expect(useUi.getState().threadFocusRequest).toBeNull()
})

test("a link that opens a thread closes the side panel over the page", async () => {
  await page.viewport(700, 600)
  useUi.setState({ sidePanelOverlayOpen: true })
  const router = await show("/thread/first", false)
  await click("third")
  await expect.poll(() => router.state.location.href).toBe("/thread/third")
  expect(useUi.getState().sidePanelOverlayOpen).toBe(false)
})

test("a thread on screen does not take the focus from an open dialog", async () => {
  const screen = await render(
    <Dialog open>
      <DialogContent>
        <DialogTitle>Palette</DialogTitle>
        <input aria-label="Search" />
      </DialogContent>
    </Dialog>,
  )
  await expect.element(page.getByRole("textbox", { name: "Search" })).toHaveFocus()
  expect(focusShownThread("second")).toBe(true)
  expect(useUi.getState().threadFocusRequest).toBeNull()
  await screen.unmount()
  expect(focusShownThread("second")).toBe(true)
  expect(useUi.getState().threadFocusRequest).toEqual({ threadId: "second" })
})

test("a thread hidden beside a floating artifact is shown and focused", () => {
  useProjectPanels.setState({
    floating: { artifactId: "script", threadId: "second" },
    floatingThreadShown: false,
  })
  onTestFinished(() => {
    useProjectPanels.setState({ floating: null, floatingThreadShown: true })
  })
  expect(focusShownThread("second")).toBe(true)
  expect(useProjectPanels.getState().floatingThreadShown).toBe(true)
  expect(useUi.getState().threadFocusRequest).toEqual({ threadId: "second" })
})

test("a thread on screen does not take the focus from a menu in a dialog", async () => {
  const screen = await render(
    <Dialog open>
      <DialogContent>
        <DialogTitle>Settings</DialogTitle>
        <DropdownMenu>
          <DropdownMenuTrigger>Model</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Sonnet</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </DialogContent>
    </Dialog>,
  )
  await expect.element(page.getByRole("button", { name: "Model" })).toHaveFocus()
  await userEvent.keyboard("{Enter}")
  await expect.poll(() => document.activeElement?.closest('[role="menu"]')).toBeTruthy()
  expect(focusShownThread("second")).toBe(true)
  expect(useUi.getState().threadFocusRequest).toBeNull()
  await screen.unmount()
})

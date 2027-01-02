import { RegistryProvider } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { expect, onTestFinished, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { defaultSettings, type Thread, type ThreadPlacement } from "../../shared/domain.ts"
import "../index.css"
import { useDrafts } from "../stores/drafts.ts"
import { useThreads } from "../stores/threads.ts"
import { ThreadEnvironmentSwitch } from "./ComposerControls.tsx"

const project = {
  id: "app",
  name: "app",
  rootPath: "/tmp/app",
  kind: "folder",
  setupScript: null,
  linearReview: false,
  folderIds: [],
  actions: [],
  repository: "acme/app",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
}

const cloudOwner = { ...project, id: "cloud-owner", name: "owner", kind: "bot", placement: "cloud" }

const draftThread = (id: string) => ({
  id,
  projectId: "app",
  worktreeId: null,
  title: "New thread",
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
  status: "draft",
  usageLimit: null,
  sortIndex: 0,
  pinnedAt: null,
  snoozedUntil: null,
  settledAt: null,
  turnEndedAt: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
})

let sandboxReady = Promise.withResolvers<void>()
let placement: ThreadPlacement = "local"
const rpc = vi.fn(async (method: string) => {
  if (method === "projects.list") return { result: [project, cloudOwner] }
  if (method === "settings.get")
    return { result: { ...defaultSettings, sandboxes: { ...defaultSettings.sandboxes, placement } } }
  if (method === "sandboxes.list") return { result: [{ provider: "instabox", status: "ready", sandboxes: [] }] }
  if (method === "sandboxes.options")
    return {
      result: {
        provider: "instabox",
        configured: true,
        templates: [{ id: "node", description: "Node", isDefault: true }],
        snapshots: [],
      },
    }
  if (method === "sandboxes.forThread") {
    await sandboxReady.promise
    return { result: { ...draftThread("in-sandbox"), projectId: "app" } }
  }
  if (method === "environments.list") return { result: { clouds: [] } }
  return { error: { tag: "NotStubbed", message: method } }
})
vi.stubGlobal("hinacode", {
  rpc,
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
})

const renderSwitch = (threadId: string, ownerProjectId: string | null = null) => {
  const thread = { id: threadId, projectId: "app", ownerProjectId, status: "draft", scheduled: [] } as unknown as Thread
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <ThreadEnvironmentSwitch thread={thread} /> }),
    history: createMemoryHistory(),
  })
  return render(
    <RegistryProvider>
      <RouterProvider router={router as never} />
    </RegistryProvider>,
  )
}

test.each<[ThreadPlacement, string, string]>([
  ["local", "this machine", "This machine"],
  ["cloud", "a cloud sandbox", "Cloud sandbox"],
  ["auto", "this machine or the cloud", "Cloud when memory is low"],
])("with new threads set to %s, the heading and the menu agree", async (chosen, heading, checked) => {
  placement = chosen
  await renderSwitch(`agrees-${chosen}`)
  await page.getByRole("button", { name: heading, exact: true }).click()
  await expect.element(page.getByRole("menuitemradio", { name: checked, exact: true })).toBeChecked()
})

test("a project's own placement wins over the setting", async () => {
  placement = "local"
  await renderSwitch("owned", "cloud-owner")
  await expect.element(page.getByRole("button", { name: "a cloud sandbox" })).toBeVisible()
})

test("one thread can go somewhere else than the setting says", async () => {
  placement = "cloud"
  await renderSwitch("stays-here")
  await page.getByRole("button", { name: "a cloud sandbox" }).click()
  await page.getByRole("menuitemradio", { name: "This machine" }).click()
  await expect.element(page.getByRole("button", { name: "this machine" })).toBeVisible()
  expect(useDrafts.getState().byThreadId["stays-here"]?.runOn).toBe("here")
})

const createSandboxFrom = async () => {
  placement = "local"
  sandboxReady = Promise.withResolvers()
  onTestFinished(() => sandboxReady.resolve())
  const root = createRootRoute()
  const thread = createRoute({
    getParentRoute: () => root,
    path: "/thread/$threadId",
    component: () => {
      const { threadId } = thread.useParams()
      return threadId === "elsewhere" ? null : <ThreadEnvironmentSwitch thread={draftThread(threadId) as Thread} />
    },
  })
  const router = createRouter({
    routeTree: root.addChildren([thread]),
    history: createMemoryHistory({ initialEntries: ["/thread/started-here"] }),
  })
  await render(
    <RegistryProvider>
      <RouterProvider router={router as never} />
    </RegistryProvider>,
  )
  await page.getByRole("button", { name: "this machine" }).click()
  await page.getByRole("menuitem", { name: "Custom sandbox…" }).click()
  await page.getByRole("button", { name: "Create", exact: true }).click()
  await expect.poll(() => rpc.mock.calls.some(([method]) => method === "sandboxes.forThread")).toBe(true)
  rpc.mockClear()
  return router
}

test("a sandbox that is ready takes the page of the draft it was made from, also after the dialog is closed", async () => {
  const router = await createSandboxFrom()
  await userEvent.keyboard("{Escape}")
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument()
  sandboxReady.resolve()
  await expect.poll(() => router.state.location.pathname).toBe("/thread/in-sandbox")
})

test("a sandbox that is ready leaves the thread the user opened meanwhile", async () => {
  const router = await createSandboxFrom()
  await router.navigate({ to: "/thread/$threadId", params: { threadId: "elsewhere" } } as never)
  sandboxReady.resolve()
  await expect.poll(() => useThreads.getState().drafts["in-sandbox"]).toBeDefined()
  await router.load()
  expect(router.latestLocation.pathname).toBe("/thread/elsewhere")
})

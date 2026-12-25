import { RegistryProvider } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { expect, test, vi } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import { defaultSettings, type Thread, type ThreadPlacement } from "../../shared/domain.ts"
import "../index.css"
import { useDrafts } from "../stores/drafts.ts"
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

let placement: ThreadPlacement = "local"
const rpc = vi.fn(async (method: string) => {
  if (method === "projects.list") return { result: [project] }
  if (method === "settings.get")
    return { result: { ...defaultSettings, sandboxes: { ...defaultSettings.sandboxes, placement } } }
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

const renderSwitch = (threadId: string) => {
  const thread = { id: threadId, projectId: "app", status: "draft", scheduled: [] } as unknown as Thread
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

test("one thread can go somewhere else than the setting says", async () => {
  placement = "cloud"
  await renderSwitch("stays-here")
  await page.getByRole("button", { name: "a cloud sandbox" }).click()
  await page.getByRole("menuitemradio", { name: "This machine" }).click()
  await expect.element(page.getByRole("button", { name: "this machine" })).toBeVisible()
  expect(useDrafts.getState().byThreadId["stays-here"]?.runOn).toBe("here")
})

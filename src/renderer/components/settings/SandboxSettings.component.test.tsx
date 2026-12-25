import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import { defaultSettings, type Sandbox, type Thread } from "../../../shared/domain.ts"
import "../../index.css"
import { useThreads } from "../../stores/threads.ts"
import { SandboxSettings } from "./SandboxSettings.tsx"

const sandboxOf = (name: string, kept: Sandbox["kept"], environmentId: string | null = null): Sandbox => ({
  provider: "boat",
  id: name,
  name,
  state: "stopped",
  cpus: 2,
  memoryMiB: 4096,
  use: "thread",
  environmentId,
  kept,
})

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    if (method === "settings.get") return { result: defaultSettings }
    if (method === "projects.list")
      return {
        result: [
          {
            id: "remote-app",
            environmentId: "cloud-1",
            name: "app",
            rootPath: "/home/user/app",
            kind: "folder",
            setupScript: null,
            linearReview: false,
            folderIds: [],
            actions: [],
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      }
    if (method === "environments.list") return { result: { clouds: [] } }
    if (method === "sandboxes.list")
      return {
        result: [
          {
            provider: "boat",
            status: "ready",
            sandboxes: [
              sandboxOf("unpushed", { reason: "work", uncommitted: 1, stashes: 0, unpushed: 3 }),
              sandboxOf("unchecked", { reason: "failed", message: "/home/user/".repeat(45) }),
              sandboxOf("plain", null),
              sandboxOf("linked", null, "cloud-1"),
            ],
          },
          { provider: "instabox", status: "notConfigured" },
        ],
      }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

test("says why a finished thread's sandbox was not deleted, without widening the page", async () => {
  const router = createRouter({
    routeTree: createRootRoute({ component: SandboxSettings }),
    history: createMemoryHistory(),
  })
  await render(<RouterProvider router={router as never} />)
  const row = (name: string) => page.getByRole("listitem").filter({ hasText: name })
  await expect.element(row("unpushed").getByText("Kept with 1 changed file and 3 unpushed commits.")).toBeVisible()
  await expect.element(row("unchecked").getByText("Kept. /home/user/", { exact: false })).toBeVisible()
  await expect.element(row("plain").getByText("Kept", { exact: false })).not.toBeInTheDocument()
  const { scrollWidth, clientWidth } = row("unchecked").element()
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
})

test("names the work that a delete would lose", async () => {
  const router = createRouter({
    routeTree: createRootRoute({ component: SandboxSettings }),
    history: createMemoryHistory(),
  })
  await render(<RouterProvider router={router as never} />)
  await page.getByRole("button", { name: "Delete" }).first().click()
  const warning = "Not saved anywhere else: 1 changed file and 3 unpushed commits."
  await expect.element(page.getByRole("alertdialog").getByText(warning)).toBeVisible()
})

test("links a cloud thread's sandbox to the thread, and says a delete takes the thread too", async () => {
  const thread = { id: "t-1", projectId: "remote-app", title: "Fix login", status: "idle", sideOf: null } as Thread
  useThreads.getState().upsert(thread)
  const router = createRouter({
    routeTree: createRootRoute({ component: SandboxSettings }),
    history: createMemoryHistory(),
  })
  await render(<RouterProvider router={router as never} />)
  const row = page.getByRole("listitem").filter({ hasText: "linked" })
  await expect.element(row.getByRole("link", { name: "Fix login" })).toHaveAttribute("href", "/thread/t-1")
  await row.getByRole("button", { name: "Delete" }).click()
  await expect.element(page.getByRole("alertdialog").getByText("its thread", { exact: false })).toBeVisible()
})

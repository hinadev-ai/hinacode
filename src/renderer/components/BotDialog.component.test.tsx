import { RegistryProvider } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Suspense } from "react"
import { expect, test, vi } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../shared/contract.ts"
import "../index.css"
import { BotDialog } from "./BotDialog.tsx"

const calls: Array<{ readonly method: string; readonly payload: unknown }> = []

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    calls.push({ method, payload })
    if (method === "environments.list") return { result: { clouds: [] } }
    if (method === "projects.list") return { result: [] }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

test("a new project is created with the icon picked beside its name", async () => {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <BotDialog open onOpenChange={() => {}} /> }),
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
  await page.getByRole("textbox", { name: "Name" }).fill("Launch")
  await page.getByRole("button", { name: "Change icon: Default" }).click()
  await page.getByRole("button", { name: "Launch", exact: true }).click()
  await page.getByRole("button", { name: "Create", exact: true }).click()

  await vi.waitFor(() =>
    expect(calls).toContainEqual({
      method: "projects.createBot",
      payload: { name: "Launch", purpose: "", folderIds: [], placement: null, icon: "rocket" },
    }),
  )
})

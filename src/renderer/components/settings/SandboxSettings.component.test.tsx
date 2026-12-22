import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import { defaultSettings, type Sandbox } from "../../../shared/domain.ts"
import "../../index.css"
import { SandboxSettings } from "./SandboxSettings.tsx"

const sandboxOf = (name: string, kept: Sandbox["kept"]): Sandbox => ({
  provider: "boat",
  id: name,
  name,
  state: "stopped",
  cpus: 2,
  memoryMiB: 4096,
  use: "thread",
  environmentId: null,
  kept,
})

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    if (method === "settings.get") return { result: defaultSettings }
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

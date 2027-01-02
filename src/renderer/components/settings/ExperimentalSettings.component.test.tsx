import { RegistryProvider } from "@effect/atom-react"
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router"
import { beforeEach, expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import { defaultSettings, type ExperimentalSettings as ExperimentalSettingsValue } from "../../../shared/domain.ts"
import "../../index.css"
import { ExperimentalSettings } from "./ExperimentalSettings.tsx"

let saved: Array<Partial<ExperimentalSettingsValue>> = []
let snapshots: ReadonlyArray<string> | null = ["my-setup"]
let experimental: ExperimentalSettingsValue = defaultSettings.experimental

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "settings.get") return { result: { ...defaultSettings, experimental } }
    if (method === "vm.host")
      return {
        result: {
          status: "connected",
          provider: "boat",
          url: "https://boat.test",
          sandboxes: 0,
          maxSandboxes: 1,
          templates: [{ name: "default", cpus: 4, memoryMiB: 8192 }],
          snapshots,
        },
      }
    if (method === "settings.set") {
      const patch = (payload as { experimental: Partial<ExperimentalSettingsValue> }).experimental
      saved.push(patch)
      experimental = { ...experimental, ...patch }
      return { result: { ...defaultSettings, experimental } }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

beforeEach(() => {
  saved = []
  snapshots = ["my-setup"]
  experimental = { ...defaultSettings.experimental, tinyVm: true }
})

const renderSettings = () => {
  const routeTree = createRootRoute({ component: ExperimentalSettings })
  const router = createRouter({ routeTree, history: createMemoryHistory() })
  return render(
    <RegistryProvider>
      <RouterProvider router={router} />
    </RegistryProvider>,
  )
}

test("saves the snapshot new boat VMs start from", async () => {
  await renderSettings()
  const field = page.getByRole("combobox", { name: "Snapshot" })
  await expect.element(field).toHaveTextContent("Fresh sandbox")
  await field.click()
  await page.getByRole("option", { name: "my-setup" }).click()
  await expect.poll(() => saved).toEqual([{ tinyVmBoatSnapshot: "my-setup" }])
})

test("shows a chosen snapshot the account no longer has", async () => {
  experimental = { ...experimental, tinyVmBoatSnapshot: "gone" }
  await renderSettings()
  const field = page.getByRole("combobox", { name: "Snapshot" })
  await expect.element(field).toHaveTextContent("gone, not in your account")
  await expect.element(field).toHaveAttribute("aria-invalid", "true")
})

test("leaves the snapshot out when the host cannot offer any", async () => {
  snapshots = null
  await renderSettings()
  await expect.element(page.getByRole("combobox", { name: "VM size" })).toBeVisible()
  expect(page.getByRole("combobox", { name: "Snapshot" }).elements()).toHaveLength(0)
})

test("a chosen snapshot can be cleared when boat will not list snapshots", async () => {
  snapshots = null
  experimental = { ...experimental, tinyVmBoatSnapshot: "my-setup" }
  await renderSettings()
  const field = page.getByRole("combobox", { name: "Snapshot" })
  await expect.element(field).toHaveTextContent("my-setup")
  await expect.element(field).not.toHaveAttribute("aria-invalid")
  await field.click()
  await page.getByRole("option", { name: "Fresh sandbox" }).click()
  await expect.poll(() => saved).toEqual([{ tinyVmBoatSnapshot: null }])
})

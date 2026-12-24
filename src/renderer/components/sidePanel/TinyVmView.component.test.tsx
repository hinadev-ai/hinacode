import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import { defaultSettings, type Thread } from "../../../shared/domain.ts"
import "../../index.css"
import { ControlButton, type RunningVm, TinyVmView } from "./TinyVmView.tsx"

const starts: Array<unknown> = []

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "settings.get")
      return {
        result: {
          ...defaultSettings,
          experimental: { ...defaultSettings.experimental, tinyVm: true, tinyVmBoatSnapshot: "broken" },
        },
      }
    if (method === "vm.get") return { result: { status: "failed", message: "The setup script exited with code 1." } }
    if (method === "vm.host")
      return {
        result: {
          status: "connected",
          provider: "boat",
          url: "https://boat.test",
          sandboxes: 0,
          maxSandboxes: 1,
          templates: [],
          snapshots: ["broken"],
        },
      }
    if (method === "vm.start") {
      starts.push(payload)
      return { result: { status: "starting" } }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => undefined,
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const tinyVm: RunningVm = {
  status: "running",
  provider: "sbx",
  sandboxId: "sbx-1",
  template: "desktop",
  profile: "off",
  control: "agent",
}

const boatVm: RunningVm = { ...tinyVm, provider: "boat" }

const renderHandBack = (vm: RunningVm) =>
  render(
    <ControlButton
      threadId="t-1"
      vm={{ ...vm, control: "user", agentWaiting: false }}
      pending={false}
      run={() => undefined}
    />,
  )

test("the desktop app's Tiny VM hand-back button names the chord that hands back", async () => {
  await renderHandBack(tinyVm)
  await expect.element(page.getByRole("button", { name: /^Hand back .*Escape$/ })).toBeVisible()
})

test("the Boat hand-back button leaves out the chord its stream never receives", async () => {
  await renderHandBack(boatVm)
  await expect.element(page.getByRole("button", { name: "Hand back", exact: true })).toBeVisible()
})

test("a failed start can be tried again from another snapshot", async () => {
  const routeTree = createRootRoute({ component: () => <TinyVmView thread={{ id: "t-1" } as Thread} /> })
  await render(<RouterProvider router={createRouter({ routeTree, history: createMemoryHistory() })} />)
  await page.getByRole("combobox", { name: "Snapshot" }).click()
  await page.getByRole("option", { name: "Fresh sandbox" }).click()
  await page.getByRole("button", { name: "Try again" }).click()
  await expect.poll(() => starts).toEqual([{ threadId: "t-1", snapshot: null }])
})

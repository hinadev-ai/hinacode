import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import "../../index.css"
import { ControlButton, type RunningVm } from "./TinyVmView.tsx"

const bridge: HinacodeBridge = {
  rpc: async (method) => ({ error: { tag: "NotStubbed", message: method } }),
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

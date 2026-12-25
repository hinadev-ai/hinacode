import { RegistryProvider } from "@effect/atom-react"
import { beforeEach, expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../shared/contract.ts"
import type { UpdateState } from "../../shared/domain.ts"
import "../index.css"
import { useUi } from "../stores/ui.ts"
import { AppUpdateButton } from "./AppUpdate.tsx"
import { TooltipProvider } from "./ui/tooltip.tsx"

let state: UpdateState = { type: "idle" }
let calls: Array<string> = []

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    calls.push(method)
    if (method === "updates.status") return { result: { current: "1.0.0", state } }
    if (method === "updates.check" || method === "updates.install") return { result: undefined }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

beforeEach(() => {
  calls = []
  useUi.setState({ updateOpen: false })
})

const open = async (next: UpdateState) => {
  state = next
  await render(
    <RegistryProvider>
      <TooltipProvider>
        <AppUpdateButton />
      </TooltipProvider>
    </RegistryProvider>,
  )
}

test("opening the button shows the version and checks for updates", async () => {
  await open({ type: "upToDate" })
  await page.getByRole("button", { name: "Version 1.0.0" }).click()
  await expect.element(page.getByText("HinaCode is up to date.")).toBeVisible()
  await expect.poll(() => calls).toContain("updates.check")
})

test("a downloaded update names itself on the button and restarts from the card", async () => {
  await open({ type: "ready", version: "1.1.0" })
  await page.getByRole("button", { name: "HinaCode 1.1.0 is ready to install" }).click()
  await page.getByRole("button", { name: "Restart to update" }).click()
  await expect.poll(() => calls).toContain("updates.install")
})

test("a failed check says why and offers to retry", async () => {
  await open({ type: "failed", message: "offline" })
  await page.getByRole("button", { name: "Version 1.0.0" }).click()
  await expect.element(page.getByText("Couldn't check for updates: offline")).toBeVisible()
  calls = []
  await page.getByRole("button", { name: "Retry" }).click()
  await expect.poll(() => calls).toContain("updates.check")
})

import { beforeEach, expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import { defaultSettings, type SandboxSettings } from "../../../shared/domain.ts"
import "../../index.css"
import { CloudThreadSettings } from "./CloudThreadSettings.tsx"

let saved: Array<Partial<SandboxSettings>> = []
let sandboxes: SandboxSettings = defaultSettings.sandboxes

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "settings.get") return { result: { ...defaultSettings, sandboxes } }
    if (method === "sandboxes.options")
      return {
        result: {
          provider: "boat",
          configured: true,
          environments: [{ name: "base", isDefault: true }],
          snapshots: ["tools"],
        },
      }
    if (method === "settings.set") {
      const patch = (payload as { sandboxes: Partial<SandboxSettings> }).sandboxes
      saved.push(patch)
      sandboxes = { ...sandboxes, ...patch }
      return { result: { ...defaultSettings, sandboxes } }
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
})

test("shows a chosen snapshot the account no longer has, and saves another one", async () => {
  sandboxes = { ...defaultSettings.sandboxes, snapshot: "gone" }
  await render(<CloudThreadSettings />)
  const from = page.getByRole("combobox", { name: "Snapshot" })
  await expect.element(from).toHaveTextContent("gone, not in your account")
  await expect.element(from).toHaveAttribute("aria-invalid", "true")
  await from.click()
  await page.getByRole("option", { name: "tools" }).click()
  await expect.poll(() => saved).toEqual([{ snapshot: "tools" }])
})

test("saves the auto-stop hours on Enter, and says which numbers it takes", async () => {
  await render(<CloudThreadSettings />)
  const hours = page.getByRole("spinbutton", { name: "Always stop after" })
  await hours.fill("0")
  await userEvent.keyboard("{Enter}")
  await expect.element(page.getByRole("alert")).toHaveTextContent("Enter a whole number from 1 to 720.")
  await expect.element(hours).toHaveAttribute("aria-invalid", "true")
  await hours.fill("4")
  await userEvent.keyboard("{Enter}")
  await expect.poll(() => saved).toEqual([{ autoStopHours: 4 }])
})

test("saves where new threads run and how many sandboxes may run", async () => {
  await render(<CloudThreadSettings />)
  const placement = page.getByRole("combobox", { name: "Run new threads" })
  await expect.element(placement).toHaveTextContent("On this machine")
  await placement.click()
  await page.getByRole("option", { name: "Cloud when memory is low" }).click()
  const limit = page.getByRole("spinbutton", { name: "Sandbox limit" })
  await limit.fill("25")
  await userEvent.keyboard("{Enter}")
  await expect.poll(() => saved).toEqual([{ placement: "auto" }, { maxRunning: 25 }])
})

test("sends this machine's GitHub login only after the user turns it on", async () => {
  await render(<CloudThreadSettings />)
  const allow = page.getByRole("switch", { name: "Send this machine's GitHub login" })
  await expect.element(allow).not.toBeChecked()
  await allow.click()
  await expect.poll(() => saved).toEqual([{ sendGitHubLogin: true }])
})

test("saves how long a thread may be idle before its sandbox stops", async () => {
  await render(<CloudThreadSettings />)
  const minutes = page.getByRole("spinbutton", { name: "Stop when idle for" })
  await expect.element(minutes).toHaveValue(10)
  await minutes.fill("30")
  await userEvent.keyboard("{Enter}")
  await expect.poll(() => saved).toEqual([{ stopAfterIdleMinutes: 30 }])
})

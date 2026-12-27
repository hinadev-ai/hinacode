import { RegistryProvider } from "@effect/atom-react"
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router"
import { beforeEach, expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import { type AgentUpdate, unlistedModel } from "../../../shared/agent.ts"
import { applySettingsPatch, defaultSettings, type Settings, type SettingsPatch } from "../../../shared/domain.ts"
import "../../index.css"
import { useDismissedUpdates } from "../../stores/dismissedUpdates.ts"
import { ModelSettings } from "./ModelSettings.tsx"

let stored: Settings = defaultSettings
let sent: Array<Partial<Settings["providerEnabled"]>> = []
let guideSent: Array<Partial<Settings["pullRequestGuide"]>> = []
let releaseFirstSave: () => void = () => {}
let codexAt: string | null = null
let updates: ReadonlyArray<AgentUpdate> = []
let claudeModels: ReadonlyArray<string> = []
let installs: Array<{ readonly fail: (message: string) => void }> = []
let holdInstall = false
let clouds: ReadonlyArray<object> = []

const studio = {
  id: "studio",
  name: "Studio",
  host: "studio.test",
  port: 48080,
  relay: null,
  source: "pairing",
  createdAt: "2026-01-01T00:00:00.000Z",
  status: "connected",
  lastSeenAt: null,
}

const binaries = () => ({
  claude: { installed: true, path: "/usr/bin/claude" },
  codex: codexAt === null ? { installed: false, path: null } : { installed: true, path: codexAt },
  muse: { installed: true, path: "/usr/bin/muse" },
  opencode: { installed: true, path: "/usr/bin/opencode" },
  magpie: { installed: true, path: "/usr/bin/claude" },
  pi: { installed: true, path: "/usr/bin/pi" },
  antigravity: { installed: true, path: "/usr/bin/agy" },
  sakana: { installed: true, path: "/usr/bin/claude" },
  grok: { installed: true, path: "/usr/bin/grok" },
})

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "settings.get") return { result: stored }
    if (method === "environments.list") return { result: { clouds } }
    if (method === "agents.binaries") return { result: binaries() }
    if (method === "agents.updates") return { result: updates }
    if (method === "agents.update" && holdInstall)
      return new Promise((resolve) =>
        installs.push({ fail: (message) => resolve({ error: { tag: "AgentError", message } }) }),
      )
    if (method === "agents.update") {
      updates = []
      claudeModels = ["Opus 5.6", "Opus 5.5"]
      return { result: "2.1.358" }
    }
    if (method === "models.list" && (payload as { provider: string }).provider === "claude")
      return { result: claudeModels.map((label) => ({ ...unlistedModel(label, "claude"), label })) }
    if (method === "settings.set") {
      const patch = payload as SettingsPatch<Settings>
      if (patch.providerEnabled !== undefined) sent.push(patch.providerEnabled)
      if (patch.pullRequestGuide !== undefined) guideSent.push(patch.pullRequestGuide)
      if (patch.providerBinary?.codex !== undefined) codexAt = patch.providerBinary.codex
      if (patch.providerBinary?.claude === "/opt/new/claude") {
        updates = []
        claudeModels = ["Opus 5.6", "Opus 5.5"]
      }
      if (patch.providerEnabled !== undefined && sent.length === 1)
        await new Promise<void>((resolve) => (releaseFirstSave = resolve))
      stored = applySettingsPatch(stored, patch)
      return { result: stored }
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
  stored = defaultSettings
  sent = []
  guideSent = []
  codexAt = "/usr/bin/codex"
  updates = []
  claudeModels = []
  installs = []
  holdInstall = false
  clouds = []
})

const renderSettings = async () => {
  const rootRoute = createRootRoute({ component: ModelSettings })
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory() })
  await router.load()
  await render(
    <RegistryProvider>
      <RouterProvider router={router} />
    </RegistryProvider>,
  )
  return router
}

test("keeps an earlier agent switch when a second one flips before the first save returns", async () => {
  await renderSettings()
  await page.getByRole("switch", { name: "Enable Codex" }).click()
  await expect.poll(() => sent.length).toBe(1)
  await page.getByRole("switch", { name: "Enable Muse Code" }).click()
  releaseFirstSave()

  await expect.poll(() => sent.length).toBe(2)
  expect(sent).toEqual([{ codex: false }, { muse: false }])
  await expect.poll(() => stored.providerEnabled).toMatchObject({ codex: false, muse: false })
})

test("turns off an agent whose CLI is missing until its path is set", async () => {
  codexAt = null
  await renderSettings()
  const toggle = page.getByRole("switch", { name: "Enable Codex" })
  await expect.element(toggle).not.toBeChecked()
  await expect.element(toggle).toHaveAttribute("aria-disabled", "true")

  await page.getByRole("button", { name: "Codex Not installed" }).click()
  await expect.element(page.getByText("Codex was not found on this machine.")).toBeVisible()
  await page.getByRole("textbox", { name: "CLI path" }).fill("/opt/codex/bin/codex")
  await page.getByRole("button", { name: "Save" }).click()

  await expect.element(toggle).toBeChecked()
  expect(stored.providerBinary.codex).toBe("/opt/codex/bin/codex")
})

test("the pull request guide switch sends only whether it is on", async () => {
  await renderSettings()
  await page.getByRole("switch", { name: "Pull request guide" }).click()

  await expect.poll(() => guideSent).toEqual([{ enabled: true }])
  expect(stored.pullRequestGuide).toEqual({ ...defaultSettings.pullRequestGuide, enabled: true })
})

test("offers a dismissed CLI update next to the models it may add", async () => {
  claudeModels = ["Opus 5.5"]
  updates = [{ provider: "claude", current: "2.1.353", latest: "2.1.358" }]
  useDismissedUpdates.getState().dismiss("claude", "2.1.358")
  await renderSettings()
  const models = page.getByRole("region", { name: "Claude Code" })
  await expect.element(models.getByText(/v2\.1\.358 is available/)).toBeVisible()

  await models.getByRole("button", { name: "Update" }).click()

  await expect.element(models.getByText("Opus 5.6", { exact: true })).toBeVisible()
  await expect.element(models.getByText(/v2\.1\.358 is available/)).not.toBeInTheDocument()
})

test("follows the CLI path to the models and version of another binary", async () => {
  claudeModels = ["Opus 5.5"]
  updates = [{ provider: "claude", current: "2.1.353", latest: "2.1.358" }]
  await renderSettings()
  const claude = page.getByRole("region", { name: "Claude Code" })
  await expect.element(claude.getByText(/v2\.1\.358 is available/)).toBeVisible()

  await claude.getByRole("textbox", { name: "CLI path" }).fill("/opt/new/claude")
  await claude.getByRole("button", { name: "Save" }).first().click()

  await expect.element(claude.getByText("Opus 5.6", { exact: true })).toBeVisible()
  await expect.element(claude.getByText(/v2\.1\.358 is available/)).not.toBeInTheDocument()
})

test("keeps a running install and its failure while another agent is open", async () => {
  holdInstall = true
  claudeModels = ["Opus 5.5"]
  updates = [{ provider: "claude", current: "2.1.353", latest: "2.1.358" }]
  await renderSettings()
  const claude = page.getByRole("region", { name: "Claude Code" })
  await claude.getByRole("button", { name: "Update" }).click()
  await expect.poll(() => installs.length).toBe(1)

  await page.getByRole("button", { name: "Codex Agent default" }).click()
  await page.getByRole("button", { name: "Claude Code Agent default" }).click()
  await expect.element(claude.getByRole("button", { name: "Updating…" })).toBeDisabled()

  await page.getByRole("button", { name: "Codex Agent default" }).click()
  installs[0]?.fail("No space left on device")
  await page.getByRole("button", { name: "Claude Code Agent default" }).click()
  await expect.element(claude.getByText(/No space left on device/)).toBeVisible()
  await expect.element(claude.getByRole("button", { name: "Update" })).toBeEnabled()
})

const failClaudeUpdate = async () => {
  holdInstall = true
  claudeModels = ["Opus 5.5"]
  updates = [{ provider: "claude", current: "2.1.353", latest: "2.1.358" }]
  const router = await renderSettings()
  const claude = page.getByRole("region", { name: "Claude Code" })
  await claude.getByRole("button", { name: "Update" }).click()
  await expect.poll(() => installs.length).toBe(1)
  installs[0]?.fail("No space left on device")
  await expect.element(claude.getByText(/No space left on device/)).toBeVisible()
  return { router, claude }
}

test("a failed update leaves no error on a newer version", async () => {
  const { claude } = await failClaudeUpdate()

  updates = [{ provider: "claude", current: "2.1.353", latest: "2.1.359" }]
  await claude.getByRole("textbox", { name: "CLI path" }).fill("/opt/other/claude")
  await claude.getByRole("button", { name: "Save" }).first().click()

  await expect.element(claude.getByText(/v2\.1\.359 is available/)).toBeVisible()
  await expect.element(claude.getByText(/No space left on device/)).not.toBeInTheDocument()
})

test("a failed update on this machine shows no error on a paired one", async () => {
  clouds = [studio]
  const { router, claude } = await failClaudeUpdate()

  router.history.push("/?environment=studio")

  await expect.element(claude.getByRole("button", { name: "Update" })).not.toBeInTheDocument()
  await expect.element(claude.getByText(/v2\.1\.358 is available/)).toBeVisible()
  await expect.element(claude.getByText(/No space left on device/)).not.toBeInTheDocument()
})

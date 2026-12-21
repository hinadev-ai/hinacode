import { RegistryProvider } from "@effect/atom-react"
import { beforeEach, expect, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { AccountLimits, AgentProfile } from "../../shared/agent.ts"
import { defaultSettings } from "../../shared/domain.ts"
import "../index.css"
import { useUi } from "../stores/ui.ts"
import { PlanUsageButton } from "./PlanUsage.tsx"

let listedLimits: ReadonlyArray<AccountLimits> = []
let refreshedLimits: ReadonlyArray<AccountLimits> | null = null
let listedAccounts: ReadonlyArray<AgentProfile> = []
let settingsResponse = defaultSettings

const rpc = vi.fn(async (method: string) => {
  if (method === "limits.list") return { result: listedLimits }
  if (method === "limits.refresh") {
    if (refreshedLimits !== null) listedLimits = refreshedLimits
    return { result: listedLimits }
  }
  if (method === "accounts.list") return { result: listedAccounts }
  if (method === "settings.get") return { result: settingsResponse }
  if (method === "environments.list") return { result: [] }
  return { error: { tag: "NotStubbed", message: method } }
})

vi.stubGlobal("hinacode", {
  rpc,
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "electron" },
})

const sampleLimits: ReadonlyArray<AccountLimits> = [
  {
    provider: "claude",
    accountId: null,
    limits: {
      plan: "Max",
      readAt: "2026-12-15T09:00:00.000Z",
      windows: [
        { window: { kind: "session" }, usedPercent: 0, resetsAt: null },
        { window: { kind: "weekly" }, usedPercent: 0, resetsAt: null },
        { window: { kind: "model", name: "Fable" }, usedPercent: 0, resetsAt: null },
      ],
    },
  },
  {
    provider: "antigravity",
    accountId: null,
    limits: {
      plan: "AI Ultra",
      readAt: "2026-12-15T09:00:00.000Z",
      windows: [
        {
          window: { kind: "scoped", scope: "Gemini", period: "session" },
          usedPercent: 1,
          resetsAt: "2099-01-01T00:00:00.000Z",
        },
        {
          window: { kind: "scoped", scope: "Gemini", period: "weekly" },
          usedPercent: 42,
          resetsAt: "2099-01-01T00:00:00.000Z",
        },
        { window: { kind: "scoped", scope: "Claude", period: "session" }, usedPercent: 0, resetsAt: null },
        {
          window: { kind: "scoped", scope: "Claude", period: "weekly" },
          usedPercent: 50,
          resetsAt: "2099-01-01T00:00:00.000Z",
        },
      ],
    },
  },
  {
    provider: "codex",
    accountId: null,
    limits: {
      plan: "Pro 100",
      readAt: "2026-12-15T09:00:00.000Z",
      windows: [{ window: { kind: "weekly" }, usedPercent: 74, resetsAt: "2099-01-01T00:00:00.000Z" }],
    },
  },
]

beforeEach(() => {
  rpc.mockClear()
  listedLimits = sampleLimits
  refreshedLimits = null
  listedAccounts = []
  settingsResponse = defaultSettings
  useUi.setState({ usageOpen: false })
  document.documentElement.classList.remove("dark")
})

test("opens the usage popover with provider cards, remaining percentages, and per-provider refresh", async () => {
  await render(
    <RegistryProvider>
      <div className="p-6">
        <PlanUsageButton />
      </div>
    </RegistryProvider>,
  )

  await userEvent.click(page.getByRole("button", { name: "Usage" }))

  await expect.element(page.getByText("Max")).toBeVisible()
  await expect.element(page.getByText("7d · Fable")).toBeVisible()
  await expect.element(page.getByText("AI Ultra")).toBeVisible()
  await expect.element(page.getByText("Gemini · 5h")).toBeVisible()
  await expect.element(page.getByText("99%")).toBeVisible()
  await expect.element(page.getByText("58%")).toBeVisible()
  await expect.element(page.getByText("Pro 100")).toBeVisible()
  await expect.element(page.getByText("26%")).toBeVisible()

  refreshedLimits = [
    ...sampleLimits.slice(0, 2),
    {
      provider: "codex",
      accountId: null,
      limits: {
        plan: "Pro 100",
        readAt: "2026-12-15T09:05:00.000Z",
        windows: [{ window: { kind: "weekly" }, usedPercent: 100, resetsAt: null }],
      },
    },
  ]

  await userEvent.click(page.getByRole("button", { name: "Refresh Codex usage" }))
  expect(rpc).toHaveBeenCalledWith("limits.refresh", { provider: "codex", accountId: null }, undefined)
  await expect.element(page.getByText("0%")).toBeVisible()
})

test("groups multiple accounts under one provider card with account labels and scoped refresh", async () => {
  listedAccounts = [{ id: "work-id", provider: "claude", name: "Work", configDir: "/tmp/work", binary: "claude" }]
  settingsResponse = {
    ...defaultSettings,
    defaultAccountName: { ...defaultSettings.defaultAccountName, claude: "Personal" },
  }
  listedLimits = [
    {
      provider: "claude",
      accountId: null,
      limits: {
        plan: "Max",
        readAt: "2026-12-15T09:00:00.000Z",
        windows: [{ window: { kind: "session" }, usedPercent: 10, resetsAt: null }],
      },
    },
    {
      provider: "claude",
      accountId: "work-id",
      limits: {
        plan: "Team",
        readAt: "2026-12-15T09:00:00.000Z",
        windows: [{ window: { kind: "weekly" }, usedPercent: 60, resetsAt: null }],
      },
    },
  ]

  await render(
    <RegistryProvider>
      <div className="p-6">
        <PlanUsageButton />
      </div>
    </RegistryProvider>,
  )

  await userEvent.click(page.getByRole("button", { name: "Usage" }))

  await expect.element(page.getByText("Personal")).toBeVisible()
  await expect.element(page.getByText("Max")).toBeVisible()
  await expect.element(page.getByText("90%")).toBeVisible()
  await expect.element(page.getByText("Work")).toBeVisible()
  await expect.element(page.getByText("Team")).toBeVisible()
  await expect.element(page.getByText("40%")).toBeVisible()

  await userEvent.click(page.getByRole("button", { name: "Refresh Claude Code · Work usage" }))
  expect(rpc).toHaveBeenCalledWith("limits.refresh", { provider: "claude", accountId: "work-id" }, undefined)

  await userEvent.click(page.getByRole("button", { name: "Refresh Claude Code usage" }))
  expect(rpc).toHaveBeenCalledWith("limits.refresh", { provider: "claude" }, undefined)
})

test("shows an empty state when no provider reports limits", async () => {
  listedLimits = [{ provider: "claude", accountId: null, limits: null }]
  await render(
    <RegistryProvider>
      <div className="p-6">
        <PlanUsageButton />
      </div>
    </RegistryProvider>,
  )

  await userEvent.click(page.getByRole("button", { name: "Usage" }))
  await expect.element(page.getByText("No provider usage available yet.")).toBeVisible()
})

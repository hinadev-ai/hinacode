import { RegistryProvider } from "@effect/atom-react"
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import type { AppConnectionsStatus, Environments } from "../../../shared/domain.ts"
import "../../index.css"
import { AppConnectionsSettings } from "./AppConnectionsSettings.tsx"

const NOW = Date.parse("2026-11-10T00:00:00.000Z")
const WAITING_UNTIL = "2026-11-10T00:10:00.000Z"

const linked: AppConnectionsStatus = {
  url: "https://0123456789abcdef.hinacode.app/mcp",
  waitingUntil: null,
  requests: [],
  connections: [],
}
const grokRequest = { id: "request-1", name: "Grok Bot", redirectHost: "grok.example" }
const claude = { id: "connection-1", name: "Claude", createdAt: "2026-11-10T00:00:00.000Z", lastUsedAt: null }
const connectedCloud: Environments["clouds"][number] = {
  id: "env-dev",
  name: "dev-box",
  host: "100.64.0.10",
  port: 48081,
  relay: null,
  source: "pairing",
  createdAt: "2026-11-10T00:00:00.000Z",
  status: "connected",
  lastSeenAt: null,
}
const offlineCloud: Environments["clouds"][number] = {
  ...connectedCloud,
  id: "env-offline",
  name: "offline-box",
  status: "offline",
}

let status: AppConnectionsStatus = linked
let clouds: Environments["clouds"] = []
let removed: Array<string> = []
let answers: Array<{ id: string; approve: boolean }> = []
let copied: Array<string> = []
let opened: Array<string> = []
let clipboardWorks = true
let pushListeners: Array<Parameters<HinacodeBridge["onEvent"]>[0]> = []

const change = (next: AppConnectionsStatus) => {
  status = next
  for (const listener of pushListeners) listener({ type: "appConnections.changed", status })
  return { result: status }
}

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "environments.list") return { result: { clouds } }
    if (method === "appConnections.status") return { result: status }
    if (method === "appConnections.start") return change({ ...status, waitingUntil: WAITING_UNTIL })
    if (method === "appConnections.answer") {
      answers.push(payload as { id: string; approve: boolean })
      return change({ ...status, waitingUntil: null, requests: [] })
    }
    if (method === "appConnections.remove") {
      const { id } = payload as { id: string }
      removed.push(id)
      return change({ ...status, connections: status.connections.filter((connection) => connection.id !== id) })
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: (listener) => {
    pushListeners.push(listener)
    return () => {
      pushListeners = pushListeners.filter((other) => other !== listener)
    }
  },
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })
Object.defineProperty(navigator, "clipboard", {
  value: {
    writeText: async (text: string) => {
      if (!clipboardWorks) throw new Error("Document is not focused.")
      copied.push(text)
    },
  },
})

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] })
  vi.spyOn(window, "open").mockImplementation((url) => {
    if (typeof url === "string") opened.push(url)
    return null
  })
  clipboardWorks = true
  status = linked
  clouds = []
  removed = []
  answers = []
  copied = []
  opened = []
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const renderSettings = async () => {
  const rootRoute = createRootRoute()
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings",
    component: AppConnectionsSettings,
    validateSearch: (search: Record<string, unknown>): { page?: string } =>
      typeof search.page === "string" ? { page: search.page } : {},
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([settingsRoute]),
    history: createMemoryHistory({ initialEntries: ["/settings?page=apps"] }),
  })
  await router.load()
  const rendered = await render(
    <RegistryProvider>
      <RouterProvider router={router} />
    </RegistryProvider>,
  )
  return { rendered, router }
}

test("asks for the relay when this machine has no address and links to Connections", async () => {
  status = { ...linked, url: null }
  const { router } = await renderSettings()
  await expect.element(page.getByText("Sign in to the relay to connect apps.")).toBeVisible()
  expect(page.getByRole("button", { name: "Claude" }).query()).toBeNull()

  await page.getByRole("button", { name: "Open Connections" }).click()
  await expect.poll(() => router.state.location.search).toEqual({ page: "connections" })
})

test("Claude opens its prefilled connector form and starts waiting with a countdown", async () => {
  await renderSettings()
  await page.getByRole("button", { name: "Claude", exact: true }).click()
  await page.getByRole("button", { name: "Open in Claude" }).click()

  await expect.element(page.getByText("Waiting for sign-in · 10:00")).toBeVisible()
  expect(opened).toEqual([
    `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=HinaCode&connectorUrl=${encodeURIComponent(linked.url!)}`,
  ])
})

test("ChatGPT copies the URL, starts waiting, and opens chatgpt.com/plugins", async () => {
  await renderSettings()
  await page.getByRole("button", { name: "ChatGPT", exact: true }).click()
  await page.getByRole("button", { name: "Copy URL and open ChatGPT" }).click()

  await expect.element(page.getByText("Waiting for sign-in · 10:00")).toBeVisible()
  expect(copied).toEqual([linked.url])
  expect(opened).toEqual(["https://chatgpt.com/plugins"])
})

test("Claude Code and Codex show CLI commands and copying a command starts waiting", async () => {
  await renderSettings()
  await page.getByRole("button", { name: "Claude Code", exact: true }).click()
  const claudeAdd = `claude mcp add --transport http hinacode ${linked.url}`
  await expect.element(page.getByText(claudeAdd)).toBeVisible()
  await expect.element(page.getByText("claude mcp login hinacode")).toBeVisible()

  await page.getByRole("button", { name: "Copy command" }).first().click()
  await expect.element(page.getByText("Waiting for sign-in · 10:00")).toBeVisible()
  expect(copied).toEqual([claudeAdd])

  await page.getByRole("button", { name: "Codex", exact: true }).click()
  await expect.element(page.getByText(`codex mcp add hinacode --url ${linked.url}`)).toBeVisible()
  await expect.element(page.getByText("codex mcp login hinacode")).toBeVisible()
})

test("Other MCP app still waits when the clipboard refuses the URL", async () => {
  clipboardWorks = false
  await renderSettings()
  await page.getByRole("button", { name: /Other MCP app/ }).click()
  await expect.element(page.getByText(/add it to your app as a custom MCP connector/)).toBeVisible()
  await page.getByRole("button", { name: "Copy URL" }).click()

  await expect.element(page.getByText("Waiting for sign-in · 10:00")).toBeVisible()
  await expect.element(page.getByText(linked.url!)).toBeVisible()
})

test("approves an app that asks to connect", async () => {
  status = { ...linked, waitingUntil: WAITING_UNTIL, requests: [grokRequest] }
  await renderSettings()
  await expect.element(page.getByText("Grok Bot wants to connect")).toBeVisible()
  await expect.element(page.getByText("Returns to grok.example")).toBeVisible()
  expect(page.getByText(/Waiting for sign-in/).query()).toBeNull()

  await page.getByRole("button", { name: "Approve" }).click()
  await expect.poll(() => answers).toEqual([{ id: "request-1", approve: true }])
  await expect.poll(() => page.getByText("Grok Bot wants to connect").query()).toBeNull()
})

test("lists connected apps with reachable machines and removes them", async () => {
  clouds = [connectedCloud, offlineCloud]
  await renderSettings()
  change({ ...linked, connections: [claude] })

  const connected = page.getByRole("region", { name: "Connected apps" })
  await expect.element(connected.getByTitle("Claude", { exact: true })).toBeVisible()
  await expect.element(connected.getByText("Reaches This machine, dev-box")).toBeVisible()
  expect(connected.getByText(/offline-box/).query()).toBeNull()

  await connected.getByRole("button", { name: "Remove Claude" }).click()
  await expect.poll(() => removed).toEqual(["connection-1"])
  await expect.poll(() => connected.getByTitle("Claude", { exact: true }).query()).toBeNull()
})

test("an app stays removable after the relay is gone", async () => {
  status = { ...linked, url: null, connections: [claude] }
  await renderSettings()
  await page.getByRole("button", { name: "Remove Claude" }).click()
  await expect.poll(() => removed).toEqual(["connection-1"])
})

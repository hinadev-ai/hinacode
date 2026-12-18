import { RegistryProvider } from "@effect/atom-react"
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router"
import { beforeEach, expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import { SAKANA_KEY_SECRET } from "../../../shared/providers.ts"
import "../../index.css"
import { SakanaConnectionField } from "./SakanaConnectionField.tsx"

let storedKey: string | null = null
let testReply: { models: number; source: "apiKey" | "cli" } | { error: string } = { models: 11, source: "apiKey" }
let testedKeys: Array<string | null> = []

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "secrets.has") return { result: storedKey !== null }
    if (method === "secrets.set") {
      const { name, value } = payload as { name: string; value: string }
      if (name === SAKANA_KEY_SECRET) storedKey = value
      return { result: undefined }
    }
    if (method === "secrets.clear") {
      const { name } = payload as { name: string }
      if (name === SAKANA_KEY_SECRET) storedKey = null
      return { result: undefined }
    }
    if (method === "sakana.test") {
      const { key } = payload as { key: string | null }
      testedKeys.push(key)
      if ("error" in testReply) return { error: { tag: "AgentError", message: testReply.error } }
      return { result: testReply }
    }
    if (method === "models.list") return { result: [] }
    if (method === "agents.account") return { result: { type: storedKey ? "apiKey" : "signedOut" } }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

beforeEach(() => {
  storedKey = null
  testReply = { models: 11, source: "apiKey" }
  testedKeys = []
})

const renderField = async () => {
  const rootRoute = createRootRoute({ component: SakanaConnectionField })
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory() })
  await router.load()
  return render(
    <RegistryProvider>
      <RouterProvider router={router} />
    </RegistryProvider>,
  )
}

test("saves, tests, and clears a Sakana API key", async () => {
  await renderField()

  await expect.element(page.getByText("No key stored.")).toBeVisible()
  await page.getByLabelText("Sakana API key").fill("fish_abc123")
  await page.getByRole("button", { name: "Test" }).click()
  await expect.element(page.getByText("Connected. Models available: 11.")).toBeVisible()
  expect(testedKeys).toStrictEqual(["fish_abc123"])

  await page.getByRole("button", { name: "Save" }).click()
  await expect.element(page.getByText("A key is stored.")).toBeVisible()
  expect(storedKey).toBe("fish_abc123")

  await page.getByRole("button", { name: "Clear" }).click()
  await expect.element(page.getByText("No key stored.")).toBeVisible()
  expect(storedKey).toBeNull()
})

test("tests CLI credentials when no key is typed or saved", async () => {
  testReply = { models: 11, source: "cli" }
  await renderField()

  await page.getByRole("button", { name: "Test" }).click()
  await expect.element(page.getByText("Connected using Sakana CLI credentials. Models available: 11.")).toBeVisible()
  expect(testedKeys).toStrictEqual([null])
})

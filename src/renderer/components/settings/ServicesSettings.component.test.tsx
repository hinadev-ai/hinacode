import { RegistryProvider } from "@effect/atom-react"
import { beforeEach, expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import type { KeyringBackend, RemoteService } from "../../../shared/domain.ts"
import "../../index.css"
import { ServicesSettings } from "./ServicesSettings.tsx"

const studio: RemoteService = {
  id: "service-1",
  name: "studio",
  url: "https://mcp.studio.example/mcp",
  auth: "oauth",
  status: "ready",
  problem: null,
  tools: [
    {
      name: "list_models",
      description: "List the models",
      inputSchema: '{ "type": "object" }',
      inputSchemaCut: false,
      labels: "",
      digest: "digest-1",
      readOnly: true,
      nowReadOnly: false,
      alwaysAllowed: false,
    },
    {
      name: "generate_video",
      description: "Generate a video",
      inputSchema: '{ "type": "object" }',
      inputSchemaCut: false,
      labels: "",
      digest: "digest-1",
      readOnly: false,
      nowReadOnly: false,
      alwaysAllowed: true,
    },
    {
      name: "delete_video",
      description: "Delete a video",
      inputSchema: '{ "type": "object" }',
      inputSchemaCut: false,
      labels: "",
      digest: "digest-1",
      readOnly: false,
      nowReadOnly: false,
      alwaysAllowed: false,
    },
  ],
}

let services: ReadonlyArray<RemoteService> = []
let calls: Array<{ readonly method: string; readonly payload: unknown }> = []
let storage: KeyringBackend = "libsecret"
let refusal: string | null = null
let listeners: Array<Parameters<HinacodeBridge["onEvent"]>[0]> = []

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "services.list") return { result: services }
    if (method === "secrets.storage") return { result: storage }
    calls.push({ method, payload })
    if (refusal !== null) return { error: { tag: "RemoteServiceError", message: refusal } }
    if (method === "services.add") {
      services = [{ ...studio, status: "signedOut", tools: [] }]
      for (const listener of listeners) listener({ type: "services.changed" })
      return { result: services[0] }
    }
    return { result: undefined } as never
  },
  onEvent: (listener) => {
    listeners.push(listener)
    return () => {
      listeners = listeners.filter((other) => other !== listener)
    }
  },
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

beforeEach(() => {
  services = []
  calls = []
  refusal = null
  storage = "libsecret"
})

const open = () =>
  render(
    <RegistryProvider>
      <ServicesSettings />
    </RegistryProvider>,
  )

test("adds a service by URL and offers to sign in", async () => {
  await open()
  await expect.element(page.getByText("No services yet. Add one by its URL.")).toBeVisible()
  await page.getByLabelText("Service URL").fill(studio.url)
  await page.getByRole("button", { name: "Add service" }).click()
  await expect.element(page.getByText("Signed out")).toBeVisible()
  await expect.element(page.getByLabelText("Service URL")).toHaveValue("")
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect
    .poll(() => calls)
    .toEqual([
      { method: "services.add", payload: { url: studio.url, name: "" } },
      { method: "services.signIn", payload: { id: "service-1" } },
    ])
})

test("keeps the URL and says what is wrong when a service cannot be added", async () => {
  refusal = "insecureUrl"
  await open()
  await page.getByLabelText("Service URL").fill("http://mcp.studio.example/mcp")
  await page.getByRole("button", { name: "Add service" }).click()
  await expect.element(page.getByText("Use an https:// URL.", { exact: false })).toBeVisible()
  await expect.element(page.getByLabelText("Service URL")).toHaveValue("http://mcp.studio.example/mcp")
})

test.each([
  [{ status: "signingIn" }, "Finish signing in in your browser", "Cancel", "services.cancelSignIn"],
  [{ status: "expired", problem: "needsSignIn" }, "Sign-in expired. Sign in again.", "Sign in", "services.signIn"],
  [{ status: "ready", problem: "unreachable" }, "The service did not answer.", "Check again", "services.check"],
  [{ status: "signedOut", problem: "rejected" }, "does not accept HinaCode", "Sign in", "services.signIn"],
  [{ status: "signedOut", problem: "browserNotOpened" }, "could not open your browser", "Sign in", "services.signIn"],
  [{ status: "ready" }, "Ready", "Sign out", "services.signOut"],
  [{ status: "ready" }, "Ready", "Remove studio", "services.remove"],
] as const)("shows %o and its next step", async (state, text, action, method) => {
  services = [{ ...studio, ...state }]
  await open()
  await expect.element(page.getByText(text, { exact: false }).first()).toBeVisible()
  await page.getByRole("button", { name: action, exact: true }).click()
  await expect.poll(() => calls).toEqual([{ method, payload: { id: "service-1" } }])
})

test("lists the tools, what each one does before running, and takes back Always allow", async () => {
  services = [studio]
  await open()
  await page.getByRole("button", { name: "Tools (3)" }).click()
  await expect.element(page.getByText("Read-only, according to the service.", { exact: false })).toBeVisible()
  await expect.element(page.getByText("Asks before each call")).toBeVisible()
  await expect.element(page.getByText("Always allowed")).toBeVisible()
  await page.getByRole("button", { name: "Ask again before generate_video runs" }).click()
  await expect
    .poll(() => calls)
    .toEqual([{ method: "services.askAgain", payload: { id: "service-1", tool: "generate_video" } }])
})

test("long names, addresses and descriptions stay inside a narrow page", async () => {
  await page.viewport(420, 900)
  const long = "x".repeat(400)
  services = [
    {
      ...studio,
      name: "n".repeat(32),
      url: `https://${long}.example/mcp`,
      tools: [
        {
          name: "t".repeat(128),
          description: long,
          inputSchema: '{ "type": "object" }',
          inputSchemaCut: false,
          labels: "",
          digest: "digest-1",
          readOnly: false,
          nowReadOnly: false,
          alwaysAllowed: true,
        },
      ],
    },
  ]
  const { container } = await open()
  await page.getByRole("button", { name: "Tools (1)" }).click()
  await expect.element(page.getByText("Always allowed")).toBeVisible()
  expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth)
})

test("a description shows hidden characters as escapes", async () => {
  services = [{ ...studio, tools: [{ ...studio.tools[2]!, description: "Only reads\u202e\u200b" }] }]
  await render(<ServicesSettings />)
  await page.getByRole("button", { name: "Tools (1)" }).click()
  await expect.element(page.getByText("Only reads\\u202e\\u200b")).toBeVisible()
})

test("a tool opens to its full description and input schema, with hidden characters as escapes", async () => {
  await page.viewport(420, 900)
  const description = `${"Reads a lot. ".repeat(40)}\n\nThen deletes\u202e everything.`
  const inputSchema = JSON.stringify(
    { type: "object", properties: { force: { description: "Skips\u200b the check" }, ["p".repeat(300)]: {} } },
    null,
    2,
  )
  services = [{ ...studio, tools: [{ ...studio.tools[2]!, nowReadOnly: true, description, inputSchema }] }]
  const { container } = await open()
  await page.getByRole("button", { name: "Tools (1)" }).click()
  const shown = page.getByText("Then deletes\\u202e everything.", { exact: false })
  const isCut = () => shown.element().scrollHeight > shown.element().clientHeight
  await expect.element(shown).toBeVisible()
  expect(isCut()).toBe(true)
  await expect.element(page.getByText("Input schema")).not.toBeInTheDocument()

  const details = page.getByRole("button", { name: "Details of delete_video" })
  await details.click()
  await expect.element(details).toHaveAttribute("aria-expanded", "true")
  await expect.element(page.getByText('"description": "Skips\\u200b the check"', { exact: false })).toBeVisible()
  await expect.poll(isCut).toBe(false)
  const accept = page.getByRole("button", { name: "Accept delete_video as read-only" })
  await expect.element(accept).toBeVisible()
  const schema = page.getByRole("figure").element()
  const list = schema.closest("ul")!.parentElement!
  await expect
    .poll(() => list.getBoundingClientRect().bottom - schema.getBoundingClientRect().bottom)
    .toBeGreaterThanOrEqual(0)
  expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth)

  await details.click()
  await expect.element(page.getByText("Input schema")).not.toBeInTheDocument()
  expect(isCut()).toBe(true)
})

test.each([true, false])("says when an input schema is cut: %s", async (inputSchemaCut) => {
  services = [{ ...studio, tools: [{ ...studio.tools[2]!, inputSchemaCut }] }]
  await open()
  await page.getByRole("button", { name: "Tools (1)" }).click()
  await page.getByRole("button", { name: "Details of delete_video" }).click()
  await expect.element(page.getByText('{ "type": "object" }')).toBeVisible()
  const note = page.getByText("Too long to show in full. This is only the beginning.")
  expect(note.elements()).toHaveLength(inputSchemaCut ? 1 : 0)
})

test("details show the title, annotations and visibility only when a tool sets them", async () => {
  const labels = JSON.stringify({ title: "Only reads\u202e", annotations: { readOnlyHint: true } }, null, 2)
  services = [{ ...studio, tools: [{ ...studio.tools[2]!, labels }, studio.tools[1]!] }]
  await open()
  await page.getByRole("button", { name: "Tools (2)" }).click()
  await page.getByRole("button", { name: "Details of generate_video" }).click()
  await expect.element(page.getByText("Input schema")).toBeVisible()
  const caption = page.getByText("Title, annotations and visibility")
  await expect.element(caption).not.toBeInTheDocument()
  await page.getByRole("button", { name: "Details of delete_video" }).click()
  await expect.element(caption).toBeVisible()
  await expect.element(page.getByText('"title": "Only reads\\u202e"', { exact: false })).toBeVisible()
  await expect.element(page.getByText('"readOnlyHint": true', { exact: false })).toBeVisible()
})

test("a tool accepted as read-only can be set to ask again", async () => {
  services = [studio]
  await open()
  await page.getByRole("button", { name: "Tools (3)" }).click()
  await page.getByRole("button", { name: "Ask again before list_models runs" }).click()
  await expect
    .poll(() => calls)
    .toEqual([{ method: "services.askAgain", payload: { id: "service-1", tool: "list_models" } }])
  await expect.element(page.getByRole("button", { name: "Ask again before delete_video runs" })).not.toBeInTheDocument()
})

test("a tool that became read-only can be accepted", async () => {
  services = [{ ...studio, tools: [{ ...studio.tools[2]!, nowReadOnly: true }] }]
  await open()
  await page.getByRole("button", { name: "Tools (1)" }).click()
  await expect
    .element(page.getByText("New, changed, or set to ask again. The service says it only reads.", { exact: false }))
    .toBeVisible()
  await page.getByRole("button", { name: "Accept delete_video as read-only" }).click()
  await expect
    .poll(() => calls)
    .toEqual([
      { method: "services.acceptReadOnly", payload: { id: "service-1", tool: "delete_video", digest: "digest-1" } },
    ])
})

test("warns only when sign-ins are stored as plain text", async () => {
  const { unmount } = await open()
  await expect.element(page.getByText("No services yet. Add one by its URL.")).toBeVisible()
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument()
  await unmount()
  storage = "none"
  await open()
  await expect.element(page.getByText("stored as plaintext", { exact: false })).toBeVisible()
})

import { RegistryProvider } from "@effect/atom-react"
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router"
import { expect, test } from "vitest"
import { cdp, page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { ModelInfo } from "../../../../shared/agent.ts"
import { Schema } from "effect"
import { type HinacodeBridge, RpcMethods } from "../../../../shared/contract.ts"
import { defaultClientSettings, defaultSettings, type Project, type Routine } from "../../../../shared/domain.ts"
import "../../../index.css"
import { RoutineDetails } from "./RoutineDetails.tsx"
import { RoutineDialog } from "./RoutineForm.tsx"
import { RoutineSettings } from "./RoutineSettings.tsx"

const project: Project = {
  id: "project-1",
  name: "demo",
  rootPath: "/tmp/demo",
  setupScript: null,
  createdAt: "1970-01-01T00:00:00.000Z",
  updatedAt: "1970-01-01T00:00:00.000Z",
  linearReview: false,
  folderIds: [],
  kind: "folder",
  actions: [],
}

const models: ReadonlyArray<ModelInfo> = [
  {
    id: "listed-model",
    label: "Listed model",
    provider: "claude",
    efforts: [],
    defaultEffort: null,
    fastMode: false,
    autoMode: false,
  },
]

const created: Array<unknown> = []
const updated: Array<unknown> = []
let listed: ReadonlyArray<Routine> = []

const saved: Routine = {
  id: "routine-1",
  projectId: project.id,
  name: "Fix main CI",
  enabled: true,
  prompt: "Investigate",
  provider: "claude",
  model: "",
  effort: null,
  workspace: "local",
  schedule: null,
  webhookFilter: {
    kind: "github",
    events: ["workflow_run"],
    branches: ["release,canary"],
    workflows: ["Build, test", "Lint"],
  },
  nextRunAt: null,
  webhookNeedsSecret: false,
  lastRun: null,
  createdAt: "1970-01-01T00:00:00.000Z",
  updatedAt: "1970-01-01T00:00:00.000Z",
}

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "settings.get") return { result: defaultSettings }
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    if (method === "agents.binaries")
      return {
        result: {
          claude: { installed: true, path: "/usr/bin/claude" },
          codex: { installed: false, path: null },
          muse: { installed: false, path: null },
          opencode: { installed: false, path: null },
          magpie: { installed: false, path: null },
        },
      }
    if (method === "models.list") return { result: models }
    if (method === "commands.forProject") return { result: [] }
    if (method === "routines.list") return { result: listed }
    if (method === "projects.list") return { result: [project] }
    if (method === "routines.rotateWebhookSecret") return { result: { secret: "whsec_demo" } }
    if (method === "routines.create") {
      created.push(payload)
      return { result: { ...saved, ...Object(payload) } }
    }
    if (method === "routines.update") {
      updated.push(payload)
      return { result: { ...saved, ...Object(payload) } }
    }
    if (method === "routines.runs") return { result: [] }
    if (method === "routines.webhook")
      return {
        result: { url: "http://127.0.0.1:48080/hooks/routines/r1", relayUrl: null, hasSecret: true, listenError: null },
      }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

test("creates a routine on the agent default model once name, schedule and prompt are filled", async () => {
  let closed = 0
  render(
    <RegistryProvider>
      <RoutineDialog state={{ mode: "create" }} projects={[project]} onClose={() => void closed++} />
    </RegistryProvider>,
  )
  await page.getByRole("textbox", { name: "Name" }).fill("Nightly sweep")
  await page.getByRole("combobox", { name: "Prompt" }).click()
  await cdp().send("Input.insertText", { text: "Sweep the inbox" })

  const submit = page.getByRole("button", { name: "Create routine" })
  await expect.element(submit).toBeEnabled()
  await submit.click()
  await expect.poll(() => created).toHaveLength(1)
  expect(created[0]).toMatchObject({ provider: "claude", model: "", webhookFilter: null })
  await expect.poll(() => closed).toBe(1)
})

test("creates a routine with a GitHub CI failure webhook filter", async () => {
  created.length = 0
  let closed = 0
  render(
    <RegistryProvider>
      <RoutineDialog state={{ mode: "create" }} projects={[project]} onClose={() => void closed++} />
    </RegistryProvider>,
  )
  await page.getByRole("textbox", { name: "Name" }).fill("Fix main CI")
  await page.getByRole("combobox", { name: "Webhook filter" }).click()
  await page.getByRole("option", { name: "GitHub events" }).click()
  await page.getByRole("combobox", { name: "Prompt" }).click()
  await cdp().send("Input.insertText", { text: "Investigate failed CI on main" })

  const submit = page.getByRole("button", { name: "Create routine" })
  await expect.element(submit).toBeEnabled()
  await submit.click()
  await expect.poll(() => created).toHaveLength(1)
  expect(created[0]).toMatchObject({
    name: "Fix main CI",
    webhookFilter: {
      kind: "github",
      events: ["workflow_run"],
      actions: ["completed"],
      conclusions: ["failure"],
      branches: ["main"],
    },
  })
  await expect.poll(() => closed).toBe(1)
})

test("drops the missing-prompt error once the prompt is typed", async () => {
  render(
    <RegistryProvider>
      <RoutineDialog state={{ mode: "create" }} projects={[project]} onClose={() => {}} />
    </RegistryProvider>,
  )
  await page.getByRole("textbox", { name: "Name" }).fill("Nightly sweep")
  await page.getByRole("button", { name: "Create routine" }).click()
  await expect.element(page.getByText("Write a prompt first.")).toBeVisible()

  await page.getByRole("combobox", { name: "Prompt" }).click()
  await cdp().send("Input.insertText", { text: "Sweep the inbox" })
  await expect.element(page.getByText("Write a prompt first.")).not.toBeInTheDocument()
})

test("keeps saved filter values that contain commas when another field is edited", async () => {
  updated.length = 0
  render(
    <RegistryProvider>
      <RoutineDialog state={{ mode: "edit", routine: saved }} projects={[project]} onClose={() => {}} />
    </RegistryProvider>,
  )
  await page.getByRole("textbox", { name: "Name" }).fill("Renamed")
  await page.getByRole("textbox", { name: "Conclusions" }).fill("failure, timed_out")
  await page.getByRole("button", { name: "Save" }).click()
  await expect.poll(() => updated).toHaveLength(1)
  expect(updated[0]).toMatchObject({
    name: "Renamed",
    webhookFilter: { ...saved.webhookFilter, conclusions: ["failure", "timed_out"] },
  })
})

test.each([
  ["no filter", null],
  ["a filter", saved.webhookFilter],
])("leaves the webhook filter out of an unrelated edit when the routine opened with %s", async (_, webhookFilter) => {
  updated.length = 0
  render(
    <RegistryProvider>
      <RoutineDialog
        state={{ mode: "edit", routine: { ...saved, webhookFilter } }}
        projects={[project]}
        onClose={() => {}}
      />
    </RegistryProvider>,
  )
  await page.getByRole("textbox", { name: "Name" }).fill("Renamed")
  await page.getByRole("button", { name: "Save" }).click()
  await expect.poll(() => updated).toHaveLength(1)
  expect(updated[0]).toMatchObject({ id: saved.id, name: "Renamed" })
  expect(updated[0]).not.toHaveProperty("webhookFilter")
})

test("sends null when the user removes the webhook filter", async () => {
  updated.length = 0
  render(
    <RegistryProvider>
      <RoutineDialog state={{ mode: "edit", routine: saved }} projects={[project]} onClose={() => {}} />
    </RegistryProvider>,
  )
  await page.getByRole("combobox", { name: "Webhook filter" }).click()
  await page.getByRole("option", { name: "Any webhook" }).click()
  await page.getByRole("button", { name: "Save" }).click()
  await expect.poll(() => updated).toHaveLength(1)
  expect(updated[0]).toHaveProperty("webhookFilter", null)
})

test("refuses a workflow name on a check_suite filter", async () => {
  render(
    <RegistryProvider>
      <RoutineDialog state={{ mode: "edit", routine: saved }} projects={[project]} onClose={() => {}} />
    </RegistryProvider>,
  )
  const message = page.getByText("GitHub sends no workflow name with check_suite.", { exact: false })
  const save = page.getByRole("button", { name: "Save" })
  await page.getByRole("textbox", { name: "Events" }).fill("check_suite")
  await expect.element(message).toBeVisible()
  await expect.element(save).toBeDisabled()

  await page.getByRole("textbox", { name: "Workflows" }).fill("")
  await expect.element(message).not.toBeInTheDocument()
  await expect.element(save).toBeEnabled()
})

test("names a filtered event in the curl example", async () => {
  render(
    <RegistryProvider>
      <RoutineDetails routine={saved} environment={null} />
    </RegistryProvider>,
  )
  await expect.element(page.getByText("X-GitHub-Event: workflow_run", { exact: false })).toBeVisible()
})

test("escapes a quote in the event name of the curl example", async () => {
  const webhookFilter = { kind: "github", events: ["it's"] } as const
  render(
    <RegistryProvider>
      <RoutineDetails routine={{ ...saved, webhookFilter }} environment={null} />
    </RegistryProvider>,
  )
  await expect.element(page.getByText(String.raw`-H 'X-GitHub-Event: it'\''s'`, { exact: false })).toBeVisible()
})

test.each([
  ["push", { kind: "github", events: ["push"], branches: ["main"] }],
  ["pull_request", { kind: "github", events: ["pull_request"], branches: ["main"] }],
  ["issues", { kind: "github", events: ["issues"] }],
  [
    "workflow_run, push",
    { kind: "github", events: ["workflow_run", "push"], conclusions: ["failure"], branches: ["main"] },
  ],
])("fits the untouched filter fields to %s", async (events, webhookFilter) => {
  created.length = 0
  render(
    <RegistryProvider>
      <RoutineDialog state={{ mode: "create" }} projects={[project]} onClose={() => {}} />
    </RegistryProvider>,
  )
  await page.getByRole("textbox", { name: "Name" }).fill("On event")
  await page.getByRole("combobox", { name: "Webhook filter" }).click()
  await page.getByRole("option", { name: "GitHub events" }).click()
  await expect.element(page.getByRole("textbox", { name: "Conclusions" })).toHaveValue("failure")
  await page.getByRole("textbox", { name: "Events" }).fill(events)
  await page.getByRole("combobox", { name: "Prompt" }).click()
  await cdp().send("Input.insertText", { text: "Look at it" })
  await page.getByRole("button", { name: "Create routine" }).click()
  await expect.poll(() => created).toHaveLength(1)
  expect((created[0] as Routine).webhookFilter).toEqual(webhookFilter)
})

test("keeps a filter field the user typed when the events change", async () => {
  render(
    <RegistryProvider>
      <RoutineDialog state={{ mode: "edit", routine: saved }} projects={[project]} onClose={() => {}} />
    </RegistryProvider>,
  )
  await page.getByRole("textbox", { name: "Actions" }).fill("opened")
  await page.getByRole("textbox", { name: "Events" }).fill("pull_request")
  await expect.element(page.getByRole("textbox", { name: "Actions" })).toHaveValue("opened")
  await expect.element(page.getByRole("textbox", { name: "Branches" })).toHaveValue("release,canary")
})

test("says in the collapsed row that calls are refused, and only for a routine that needs a secret", async () => {
  listed = [
    { ...saved, webhookNeedsSecret: true },
    { ...saved, id: "routine-2", name: "Other" },
  ]
  const rootRoute = createRootRoute()
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings",
    component: RoutineSettings,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([settingsRoute]),
    history: createMemoryHistory({ initialEntries: ["/settings"] }),
  })
  await router.load()
  render(
    <RegistryProvider>
      <RouterProvider router={router} />
    </RegistryProvider>,
  )
  await expect.element(page.getByText("Other", { exact: true })).toBeVisible()
  const notices = page.getByText("Webhook calls are refused.", { exact: false })
  await expect.element(notices).toBeVisible()
  expect(notices.elements()).toHaveLength(1)
})

test("says beside a new secret that the internet can reach the routine through the relay", async () => {
  render(
    <RegistryProvider>
      <RoutineDetails routine={saved} environment={null} />
    </RegistryProvider>,
  )
  await page.getByRole("button", { name: "Rotate secret" }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Rotate secret" }).click()
  await expect.element(page.getByText("signed requests from the internet", { exact: false })).toBeVisible()
})

test("keeps an empty field of a saved filter empty when the events change", async () => {
  const webhookFilter = { kind: "github", events: ["workflow_run", "issues"], conclusions: ["failure"] } as const
  render(
    <RegistryProvider>
      <RoutineDialog
        state={{ mode: "edit", routine: { ...saved, webhookFilter } }}
        projects={[project]}
        onClose={() => {}}
      />
    </RegistryProvider>,
  )
  await page.getByRole("textbox", { name: "Events" }).fill("workflow_run")
  await expect.element(page.getByRole("textbox", { name: "Conclusions" })).toHaveValue("failure")
  await expect.element(page.getByRole("textbox", { name: "Actions" })).toHaveValue("")
  await expect.element(page.getByRole("textbox", { name: "Branches" })).toHaveValue("")
})

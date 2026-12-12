import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router"
import { beforeEach, expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../shared/contract.ts"
import type { Project, ProjectRepository } from "../../shared/domain.ts"
import "../index.css"
import { ProjectDialog } from "./ProjectDialog.tsx"

const repository = (name: string, extra: Partial<ProjectRepository> = {}): ProjectRepository => ({
  name,
  path: `/work/acme/${name}`,
  source: "discovered",
  ignored: false,
  hasCommits: true,
  remote: `acme/${name}`,
  missing: false,
  ...extra,
})

let repositories: Array<ProjectRepository> = []
let addFails = false
let variables: Array<string> = []
let storage = "keychain"
const calls: Array<{ method: string; payload: unknown }> = []

beforeEach(() => {
  calls.length = 0
  addFails = false
  variables = ["API_URL"]
  storage = "keychain"
  repositories = [
    repository("web"),
    repository("api", { hasCommits: false, remote: null }),
    repository("docs", { ignored: true }),
    repository("sdk", { source: "added", path: "/oss/sdk", hasCommits: false, remote: null, missing: true }),
  ]
})

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    calls.push({ method, payload })
    if (method === "dialog.pickFolder") return { result: "C:\\Users\\me\\code" } as never
    if (method === "projects.list") return { result: [] } as never
    if (method === "projects.repositories")
      return { result: (payload as { id: string }).id === "multi" ? repositories : [] } as never
    if (method === "projects.setRepositoryIgnored") {
      const { name, ignored } = payload as { name: string; ignored: boolean }
      repositories = repositories.map((found) => (found.name === name ? { ...found, ignored } : found))
      return { result: undefined } as never
    }
    if (method === "projects.addRepositoryFolder") {
      if (addFails)
        return { error: { tag: "RepositoryFolderInvalidError", message: "C:\\Users\\me\\code is not a repository" } }
      const added = repository("code", { source: "added", path: (payload as { path: string }).path, remote: null })
      repositories = [...repositories, added]
      return { result: added } as never
    }
    if (method === "projects.removeRepositoryFolder") {
      repositories = repositories.filter((found) => found.name !== (payload as { name: string }).name)
      return { result: undefined } as never
    }
    if (method === "projects.environmentNames") return { result: variables } as never
    if (method === "projects.setEnvironmentVariable") {
      const { name } = payload as { name: string }
      if (name.startsWith("HINACODE_"))
        return { error: { tag: "EnvironmentVariableInvalidError", message: `${name} is set by HinaCode` } }
      variables = [...new Set([...variables, name])].toSorted()
      return { result: undefined } as never
    }
    if (method === "projects.removeEnvironmentVariable") {
      variables = variables.filter((found) => found !== (payload as { name: string }).name)
      return { result: undefined } as never
    }
    if (method === "secrets.storage") return { result: storage } as never
    if (method === "projects.update") return { result: projectOf((payload as { id: string }).id) } as never
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

test("a clone target picked in a Windows folder joins with a backslash", async () => {
  const rootRoute = createRootRoute({
    component: () => (
      <ProjectDialog open onOpenChange={() => {}} source={{ rootPath: "https://github.com/octo/app", name: "app" }} />
    ),
  })
  await render(<RouterProvider router={createRouter({ routeTree: rootRoute, history: createMemoryHistory() })} />)

  await page.getByRole("group").filter({ hasText: "Clone to" }).getByRole("button", { name: "Browse…" }).click()

  await expect.element(page.getByLabelText("Clone to")).toHaveValue("C:\\Users\\me\\code\\app")
})

test("a folder path says a missing folder is created, a GitHub repository does not", async () => {
  const rootRoute = createRootRoute({ component: () => <ProjectDialog open onOpenChange={() => {}} /> })
  await render(<RouterProvider router={createRouter({ routeTree: rootRoute, history: createMemoryHistory() })} />)
  const hint = page.getByText("HinaCode creates the folder if it does not exist.")

  await page.getByLabelText("Folder or GitHub repository").fill("~/code/typo")
  await expect.element(hint).toBeVisible()

  await page.getByLabelText("Folder or GitHub repository").fill("https://github.com/octo/app")
  await expect.element(hint).not.toBeInTheDocument()
})

const projectOf = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  name: "acme",
  rootPath: "/work/acme",
  setupScript: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  linearReview: false,
  kind: "folder",
  actions: [],
  repositoryFolders: [],
  ignoredRepositories: [],
  ...extra,
})

const renderEdit = async (id: string, extra: Partial<Project> = {}) => {
  const rootRoute = createRootRoute({
    component: () => <ProjectDialog open onOpenChange={() => {}} project={projectOf(id, extra)} />,
  })
  await render(<RouterProvider router={createRouter({ routeTree: rootRoute, history: createMemoryHistory() })} />)
}

const repositoryRow = (name: string) =>
  page.getByRole("list", { name: "Repositories" }).getByRole("listitem").filter({ hasText: name })

test("editing a folder of repositories lists each one with its origin and state", async () => {
  await renderEdit("multi")

  await expect.element(repositoryRow("web")).toMatchTextContent("acme/web")
  await expect.element(repositoryRow("api")).toMatchTextContent("No commits yet")
  await expect.element(repositoryRow("docs")).toMatchTextContent("Ignored")
  await expect.element(repositoryRow("sdk")).toMatchTextContent("/oss/sdk")
  await expect.element(repositoryRow("sdk")).toMatchTextContent("Added")
  await expect.element(repositoryRow("sdk")).toMatchTextContent("Missing")
})

test("Ignore and Include change a repository and show it again", async () => {
  await renderEdit("multi")

  await repositoryRow("web").getByRole("button", { name: "Ignore" }).click()
  await expect.element(repositoryRow("web")).toMatchTextContent("Ignored")
  await repositoryRow("docs").getByRole("button", { name: "Include" }).click()
  await expect.element(repositoryRow("docs")).not.toMatchTextContent("Ignored")

  expect(calls.filter((call) => call.method === "projects.setRepositoryIgnored").map((call) => call.payload)).toEqual([
    { id: "multi", name: "web", ignored: true },
    { id: "multi", name: "docs", ignored: false },
  ])
})

test("Add folder adds a picked folder, and Remove forgets it", async () => {
  await renderEdit("multi")

  await page.getByRole("button", { name: "Add folder…" }).click()
  await expect.element(repositoryRow("code")).toMatchTextContent("C:\\Users\\me\\code")
  expect(calls.find((call) => call.method === "projects.addRepositoryFolder")?.payload).toEqual({
    id: "multi",
    path: "C:\\Users\\me\\code",
  })

  await repositoryRow("code").getByRole("button", { name: "Remove" }).click()
  await expect.element(repositoryRow("code")).not.toBeInTheDocument()
  expect(calls.find((call) => call.method === "projects.removeRepositoryFolder")?.payload).toEqual({
    id: "multi",
    name: "code",
  })
})

test("a folder that cannot be added says why", async () => {
  addFails = true
  await renderEdit("multi")

  await page.getByRole("button", { name: "Add folder…" }).click()

  await expect.element(page.getByRole("alert")).toMatchTextContent("C:\\Users\\me\\code is not a repository")
})

test("a single-repository project lists no repositories, and can add a folder", async () => {
  await renderEdit("single")

  await expect.element(page.getByLabelText("Name")).toHaveValue("acme")
  expect(page.getByRole("list", { name: "Repositories" }).query()).toBeNull()
  await page.getByRole("button", { name: "Add folder…" }).click()

  await expect
    .poll(() => calls.find((call) => call.method === "projects.addRepositoryFolder")?.payload)
    .toEqual({
      id: "single",
      path: "C:\\Users\\me\\code",
    })
})

test("Enter in a cloud project's typed folder adds the folder without saving the dialog", async () => {
  await renderEdit("multi", { environmentId: "cloud-1" })

  await page.getByLabelText("Folder to add").fill("/srv/sdk")
  await userEvent.keyboard("{Enter}")

  await expect.element(repositoryRow("code")).toMatchTextContent("/srv/sdk")
  expect(calls.filter((call) => call.method === "projects.update")).toEqual([])
})

const variableRow = (name: string) =>
  page.getByRole("list", { name: "Environment variables" }).getByRole("listitem").filter({ hasText: name })

test("a saved environment variable shows its name and Set, never a value", async () => {
  await renderEdit("single")

  await expect.element(variableRow("API_URL")).toMatchTextContent("Set")
  await expect.element(variableRow("API_URL").getByRole("button", { name: "Replace" })).toBeVisible()
  await expect.element(page.getByLabelText("Value")).toHaveAttribute("type", "password")
})

test("Add stores a variable and clears the value, and Enter adds without saving the dialog", async () => {
  await renderEdit("single")

  await page.getByLabelText("Variable").fill("STRIPE_KEY")
  await page.getByLabelText("Value").fill("sk_live_123")
  await page.getByRole("button", { name: "Add", exact: true }).click()
  await expect.element(variableRow("STRIPE_KEY")).toMatchTextContent("Set")
  await expect.element(page.getByLabelText("Value")).toHaveValue("")

  await page.getByLabelText("Variable").fill("SENTRY_DSN")
  await userEvent.keyboard("{Enter}")
  expect(calls.filter((call) => call.method === "projects.setEnvironmentVariable")).toHaveLength(1)
  await page.getByLabelText("Value").fill("https://sentry.example")
  await userEvent.keyboard("{Enter}")
  await expect.element(variableRow("SENTRY_DSN")).toBeVisible()

  expect(calls.filter((call) => call.method === "projects.setEnvironmentVariable").map((call) => call.payload)).toEqual(
    [
      { id: "single", name: "STRIPE_KEY", value: "sk_live_123" },
      { id: "single", name: "SENTRY_DSN", value: "https://sentry.example" },
    ],
  )
  expect(calls.filter((call) => call.method === "projects.update")).toEqual([])
  expect(document.body.textContent).not.toContain("sk_live_123")
})

test("Replace asks for a new value for that name, and Remove forgets the variable", async () => {
  await renderEdit("single")

  await variableRow("API_URL").getByRole("button", { name: "Replace" }).click()
  await expect.element(page.getByLabelText("Variable")).toHaveValue("API_URL")
  await expect.element(page.getByLabelText("Value")).toHaveFocus()
  await page.getByLabelText("Value").fill("https://api.example")
  await userEvent.keyboard("{Enter}")
  expect(calls.find((call) => call.method === "projects.setEnvironmentVariable")?.payload).toEqual({
    id: "single",
    name: "API_URL",
    value: "https://api.example",
  })

  await variableRow("API_URL").getByRole("button", { name: "Remove" }).click()
  await expect.element(variableRow("API_URL")).not.toBeInTheDocument()
  expect(calls.find((call) => call.method === "projects.removeEnvironmentVariable")?.payload).toEqual({
    id: "single",
    name: "API_URL",
  })
})

test("a refused variable name says why", async () => {
  await renderEdit("single")

  await page.getByLabelText("Variable").fill("HINACODE_BRANCH")
  await page.getByLabelText("Value").fill("main")
  await page.getByRole("button", { name: "Add", exact: true }).click()

  await expect.element(page.getByRole("alert")).toMatchTextContent("HINACODE_BRANCH is set by HinaCode")
})

test("warns that values are plaintext on a machine without a keyring", async () => {
  storage = "none"
  await renderEdit("single", { environmentId: "cloud-without-keyring" })

  await expect
    .element(page.getByRole("alert"))
    .toMatchTextContent("Secrets on this machine are stored as plaintext in its HinaCode database.")
})

import { expect, test } from "vitest"
import type { Project } from "../../shared/domain.ts"
import { rankPalette } from "./rank.ts"
import { projectsSource } from "./sources.tsx"
import type { PaletteContext, PaletteItem } from "./types.ts"

const at = "2026-12-01T00:00:00.000Z"

const project = (id: string, name: string, extra: Partial<Project> = {}): Project => ({
  id,
  name,
  rootPath: `/home/dev/${name}`,
  setupScript: null,
  createdAt: at,
  updatedAt: at,
  linearReview: false,
  folderIds: [],
  kind: "folder",
  actions: [],
  ...extra,
})

const itemsOf = (projects: ReadonlyArray<Project>) =>
  projectsSource.items("", {
    projects,
    threads: {},
    clouds: [],
  } as unknown as PaletteContext) as ReadonlyArray<PaletteItem>

const titles = (projects: ReadonlyArray<Project>, query: string, recent: ReadonlyArray<string> = []) =>
  rankPalette(itemsOf(projects), query, recent).flatMap(({ items }) => items.map(({ item }) => item.title))

const ledger = project("ledger", "ledger")
const checkout = project("checkout", "Checkout revamp", { kind: "bot", folderIds: ["ledger"] })

test("a folder's name lists the folder above a project that works in it", () => {
  expect(titles([checkout, ledger], "ledger")).toStrictEqual(["New thread in ledger", "Checkout revamp"])
})

test("opening a project from the palette does not lift it above the folder it works in", () => {
  expect(titles([checkout, ledger], "ledger", ["project:checkout"])).toStrictEqual([
    "New thread in ledger",
    "Checkout revamp",
  ])
})

test("a project with the typed name comes above a project that works in a folder of that name", () => {
  const projects = [
    project("billing", "Billing v2", { kind: "bot", folderIds: ["api"] }),
    project("api", "api-server"),
    project("api-project", "api-server", { kind: "bot" }),
  ]
  const expected = ["api-server", "New thread in api-server", "Billing v2"]
  expect(titles(projects, "api-server")).toStrictEqual(expected)
  expect(titles(projects, "api-server", ["project:billing"])).toStrictEqual(expected)
})

test("a folder's name does not raise a project whose own name matches it weakly", () => {
  const leads = project("leads", "Lead generator", { kind: "bot", folderIds: ["ledger"] })
  expect(titles([leads, ledger], "ledger")).toStrictEqual(["New thread in ledger", "Lead generator"])
})

test("a project is found by its own name and a folder's name together", () => {
  expect(titles([checkout, ledger], "checkout ledger")).toStrictEqual(["Checkout revamp"])
})

test("a project lists only the folders of its own machine", () => {
  const items = itemsOf([
    checkout,
    ledger,
    project("ledger", "warehouse", { environmentId: "studio" }),
    project("remote", "Remote", { kind: "bot", folderIds: ["ledger"], environmentId: "studio" }),
  ])
  expect(items.filter(({ label }) => label).map(({ title, subtitle }) => [title, subtitle])).toStrictEqual([
    ["Checkout revamp", "ledger"],
    ["Remote", "warehouse"],
  ])
})

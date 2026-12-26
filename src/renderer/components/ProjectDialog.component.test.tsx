import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router"
import { useState } from "react"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../shared/contract.ts"
import type { Project } from "../../shared/domain.ts"
import "../index.css"
import { ProjectDialog } from "./ProjectDialog.tsx"

const updates: Array<unknown> = []
const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "projects.update") {
      updates.push(payload)
      return { result: opened } as never
    }
    if (method === "dialog.pickFolder") return { result: "C:\\Users\\me\\code" } as never
    if (method === "projects.list") return { result: [] } as never
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
const opened = {
  id: "p1",
  name: "app",
  rootPath: "/code/app",
  setupScript: "pnpm install\n",
  linearReview: false,
  kind: "folder",
} as Project
const another: Project = { ...opened, id: "p2", name: "api", rootPath: "/code/api" }
const elsewhere: Project = { ...opened, rootPath: "/code/moved", setupScript: "make", linearReview: true }

function EditedElsewhere() {
  const [project, setProject] = useState(opened)
  return (
    <>
      <ProjectDialog open onOpenChange={() => {}} project={project} />
      <button type="button" data-testid="elsewhere" onClick={() => setProject(elsewhere)}>
        Edit elsewhere
      </button>
      <button type="button" data-testid="another" onClick={() => setProject(another)}>
        Show another
      </button>
    </>
  )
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

const editProject = async () => {
  updates.length = 0
  const rootRoute = createRootRoute({ component: EditedElsewhere })
  await render(<RouterProvider router={createRouter({ routeTree: rootRoute, history: createMemoryHistory() })} />)
}
const changeElsewhere = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid=${id}]`)!.click()
const save = () => page.getByRole("button", { name: "Save" }).click()

test("saving a new name keeps what another window changed while the form was open", async () => {
  await editProject()
  await page.getByLabelText("Name").fill("app 2")
  changeElsewhere("elsewhere")
  await save()
  await expect.poll(() => updates).toEqual([{ id: "p1", name: "app 2" }])
})

test("saves every field the user changed", async () => {
  await editProject()
  await page.getByLabelText("Root path").fill("/code/other")
  await page.getByRole("textbox", { name: /^Setup script/ }).fill("")
  await page.getByRole("switch").click()
  await save()
  await expect
    .poll(() => updates)
    .toEqual([{ id: "p1", rootPath: "/code/other", setupScript: null, linearReview: true }])
})

test("an open form starts over when it is given another project", async () => {
  await editProject()
  await page.getByLabelText("Name").fill("app 2")
  changeElsewhere("another")
  await expect.element(page.getByLabelText("Name")).toHaveValue("api")
  await page.getByLabelText("Name").fill("api 2")
  await save()
  await expect.poll(() => updates).toEqual([{ id: "p2", name: "api 2" }])
})

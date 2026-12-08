import { Schema } from "effect"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../shared/contract.ts"
import { type Changes, defaultClientSettings, type Thread, type Worktree } from "../../shared/domain.ts"
import "../index.css"
import { useWorktrees } from "../stores/worktrees.ts"
import { ThreadDiff } from "./ThreadDiff.tsx"

const paths = ["web/src/App.tsx", "api/server.ts", "packages/ui/Button.tsx", "packages/README.md"]

const changes: Changes = {
  files: paths.map((path) => ({ path, status: "modified" })),
  patch: paths
    .map((path) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-a\n+b\n`)
    .join(""),
}

const calls: Array<string> = []

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    calls.push(method)
    if (method === "threads.changes") return { result: changes } as never
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const worktreeWith = (id: string, names: ReadonlyArray<string>): Worktree => ({
  id,
  projectId: "p-1",
  path: `/worktrees/${id}`,
  branch: "hinacode/add-field",
  baseRef: "",
  status: "ready",
  setupLog: "",
  createdAt: "2026-11-01T00:00:00.000Z",
  repositories: names.map((name) => ({ name, path: `/work/acme/${name}`, baseRef: "main" })),
  links: [],
  setupEntries: [],
})

const threadOn = (worktreeId: string) =>
  ({ id: `t-${worktreeId}`, projectId: "p-1", worktreeId, status: "idle" }) as Thread

test("the repository filter narrows the diff to one repository without loading it again", async () => {
  useWorktrees.getState().replaceAll([worktreeWith("multi", ["web", "api", "packages", "packages/ui"])])
  await render(<ThreadDiff thread={threadOn("multi")} />)
  await expect.element(page.getByText(/^4 files changed/)).toBeVisible()
  const loads = calls.filter((method) => method === "threads.changes").length

  await page.getByRole("combobox", { name: "Repository" }).click()
  await page.getByRole("option", { name: "packages", exact: true }).click()

  await expect.element(page.getByText(/^1 file changed/)).toBeVisible()
  await expect.element(page.getByRole("button", { name: "Open packages/README.md in Files" })).toBeInTheDocument()
  expect(page.getByRole("button", { name: "Open packages/ui/Button.tsx in Files" }).query()).toBeNull()
  expect(calls.filter((method) => method === "threads.changes").length).toBe(loads)

  await page.getByRole("combobox", { name: "Repository" }).click()
  await page.getByRole("option", { name: "All repositories" }).click()
  await expect.element(page.getByText(/^4 files changed/)).toBeVisible()
})

test("a worktree with one repository has no repository filter", async () => {
  useWorktrees.getState().replaceAll([worktreeWith("single", ["web"])])
  await render(<ThreadDiff thread={threadOn("single")} />)

  await expect.element(page.getByText(/^4 files changed/)).toBeVisible()
  expect(page.getByRole("combobox", { name: "Repository" }).query()).toBeNull()
})

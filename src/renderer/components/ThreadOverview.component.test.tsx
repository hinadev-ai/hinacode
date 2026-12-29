import { RegistryContext } from "@effect/atom-react"
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router"
import { Schema } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { expect, test } from "vitest"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../shared/contract.ts"
import { defaultSettings, type Project, type Thread, type Worktree } from "../../shared/domain.ts"
import { useWorktrees } from "../stores/worktrees.ts"
import "../index.css"
import { ThreadOverview } from "./ThreadOverview.tsx"

const rpcCalls: Array<string> = []

const project: Project = {
  id: "proj-1",
  kind: "folder",
  name: "hinacode",
  rootPath: "/repo/hinacode",
  setupScript: null,
  linearReview: false,
  actions: [],
  folderIds: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
}

const worktree: Worktree = {
  id: "wt-1",
  projectId: "proj-1",
  branch: "feat/perf",
  path: "/repo/hinacode-wt",
  status: "ready",
  baseRef: "main",
  setupLog: "",
  createdAt: "2026-01-01T00:00:00.000Z",
}

const thread: Thread = {
  id: "thread-1",
  projectId: "proj-1",
  worktreeId: "wt-1",
  title: "Perf thread",
  provider: "claude",
  model: "claude-opus-4-6",
  effort: null,
  fastMode: false,
  accessMode: "auto",
  accountId: null,
  providerSessionId: null,
  forkedFrom: null,
  sideOf: null,
  parentId: null,
  status: "idle",
  usageLimit: null,
  sortIndex: 0,
  pinnedAt: null,
  snoozedUntil: null,
  settledAt: null,
  turnEndedAt: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
}

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    rpcCalls.push(method)
    if (method === "projects.list") return { result: [project] }
    if (method === "projects.repoConfig") return { result: null }
    if (method === "projects.icon") return { result: null }
    if (method === "settings.get")
      return { result: Schema.encodeSync(RpcMethods["settings.get"].response)(defaultSettings) }
    if (method === "threads.changes") return { result: { files: [], patch: "" } }
    if (method === "pullRequests.list") return { result: [] }
    if (method === "worktrees.pullRequest") return { result: null }
    if (method === "environments.list") return { result: { clouds: [], local: { name: "local" } } }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

test("does not run overview RPCs while hidden below 67rem and mounts when widened", async () => {
  rpcCalls.length = 0
  useWorktrees.setState({ byId: { [worktree.id]: worktree } })
  const registry = AtomRegistry.make()

  const rootRoute = createRootRoute({
    component: () => (
      <RegistryContext.Provider value={registry}>
        <div id="thread-shell" className="[container:thread/size]" style={{ width: "700px", height: "600px" }}>
          <ThreadOverview thread={thread} />
        </div>
      </RegistryContext.Provider>
    ),
  })
  const screen = await render(
    <RouterProvider router={createRouter({ routeTree: rootRoute, history: createMemoryHistory() })} />,
  )

  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  expect(rpcCalls).toStrictEqual([])
  expect(document.querySelector("aside section")).toBeNull()

  const shell = document.getElementById("thread-shell")!
  shell.style.width = "1200px"
  await expect.poll(() => document.querySelectorAll("aside section").length).toBeGreaterThan(0)
  expect(rpcCalls).toContain("threads.changes")

  shell.style.width = "700px"
  await expect.poll(() => document.querySelector("aside section")).toBeNull()

  await screen.unmount()
  registry.dispose()
})

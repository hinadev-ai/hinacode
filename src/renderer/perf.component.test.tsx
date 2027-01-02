import { RegistryContext } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Schema } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { Profiler } from "react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../shared/contract.ts"
import { defaultClientSettings, defaultSettings, type Project, type Thread, type Worktree } from "../shared/domain.ts"
import "./index.css"
import { BotRow } from "./components/bots/BotRow.tsx"
import { Composer } from "./components/Composer.tsx"
import { DockBadge } from "./components/DockBadge.tsx"
import { Markdown } from "./components/Markdown.tsx"
import { SidebarThreadList } from "./components/SidebarThreadList.tsx"
import { ThreadOverview } from "./components/ThreadOverview.tsx"
import { TooltipProvider } from "./components/ui/tooltip.tsx"
import { ThreadRepository } from "./lib/threadRepository.ts"
import { useActivity } from "./stores/activity.ts"
import { useDrafts } from "./stores/drafts.ts"
import { useThreads } from "./stores/threads.ts"
import { useWorktrees } from "./stores/worktrees.ts"

const rpcCalls: Array<string> = []

const project: Project = {
  id: "perf-proj-1",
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
  id: "perf-wt-1",
  projectId: project.id,
  branch: "feat/perf",
  path: "/repo/hinacode-wt",
  status: "ready",
  baseRef: "main",
  setupLog: "",
  createdAt: "2026-01-01T00:00:00.000Z",
}

const makeThread = (id: string, status: Thread["status"], sortIndex = 0): Thread => ({
  id,
  projectId: project.id,
  worktreeId: worktree.id,
  title: `Thread ${id}`,
  provider: "claude",
  model: "claude-sonnet-5-5",
  effort: null,
  fastMode: false,
  accessMode: "full",
  accountId: null,
  providerSessionId: null,
  forkedFrom: null,
  sideOf: null,
  parentId: null,
  status,
  usageLimit: null,
  sortIndex,
  pinnedAt: null,
  settledAt: null,
  turnEndedAt: null,
  snoozedUntil: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
})

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    rpcCalls.push(method)
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    if (method === "settings.get")
      return { result: Schema.encodeSync(RpcMethods["settings.get"].response)(defaultSettings) }
    if (method === "projects.list") return { result: [project] }
    if (method === "projects.currentBranch") return { result: "main" }
    if (method === "projects.branches") return { result: ["main"] }
    if (method === "projects.takenBranches") return { result: [] }
    if (method === "projects.repoConfig") return { result: null }
    if (method === "projects.icon") return { result: null }
    if (method === "commands.list") return { result: [] }
    if (method === "threads.changes") return { result: { files: [], patch: "" } }
    if (method === "pullRequests.list") return { result: [] }
    if (method === "worktrees.pullRequest") return { result: null }
    if (method === "environments.list") return { result: { clouds: [], local: { name: "local" } } }
    if (method === "app.syncTray" || method === "app.setBadgeCount" || method === "app.setWindowTitle")
      return { result: undefined }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const nextFrames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

beforeEach(() => {
  rpcCalls.length = 0
  useWorktrees.setState({ byId: { [worktree.id]: worktree } })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

test("composer typing keeps renders bounded with zero getComputedStyle and zero sync localStorage writes", async () => {
  const thread = makeThread("perf-typing", "idle")
  useDrafts.getState().discard(thread.id)

  let commits = 0
  const rootRoute = createRootRoute({
    component: () => (
      <Profiler
        id="composer"
        onRender={() => {
          commits++
        }}
      >
        <Composer thread={thread} />
      </Profiler>
    ),
  })
  const screen = await render(
    <RouterProvider router={createRouter({ routeTree: rootRoute, history: createMemoryHistory() })} />,
  )

  await expect.poll(() => document.querySelector<HTMLElement>("[contenteditable='true']")).not.toBeNull()
  const editor = document.querySelector<HTMLElement>("[contenteditable='true']")!
  editor.focus()
  await nextFrames()

  const computedStyleSpy = vi.spyOn(window, "getComputedStyle")
  const setItemSpy = vi.spyOn(Storage.prototype, "setItem")
  commits = 0

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const sample = "abcdefghijklmnopqrst"
  await userEvent.keyboard(sample)

  expect(editor.textContent).toBe(sample)
  expect(commits / sample.length).toBeLessThanOrEqual(2.5)
  const rootStyleReads = computedStyleSpy.mock.calls.filter(([el]) => el === document.documentElement)
  expect(rootStyleReads).toStrictEqual([])
  expect(setItemSpy).not.toHaveBeenCalled()

  await screen.unmount()
})

test("streaming Markdown commits at most once per appended chunk", async () => {
  let commits = 0
  let currentText = "Initial paragraph.\n\n"

  const rootRoute = createRootRoute({
    component: () => (
      <ThreadRepository value={{ owner: "hinadev-ai", name: "hinacode" }}>
        <Profiler
          id="markdown"
          onRender={() => {
            commits++
          }}
        >
          <Markdown text={currentText} />
        </Profiler>
      </ThreadRepository>
    ),
  })
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory() })
  const screen = await render(<RouterProvider router={router} />)
  await nextFrames()

  commits = 0
  const chunks = 20
  for (let i = 0; i < chunks; i++) {
    currentText += `chunk-${i} `
    await screen.rerender(
      <ThreadRepository value={{ owner: "hinadev-ai", name: "hinacode" }}>
        <Profiler
          id="markdown"
          onRender={() => {
            commits++
          }}
        >
          <Markdown text={currentText} />
        </Profiler>
      </ThreadRepository>,
    )
  }

  expect(commits).toBeLessThanOrEqual(chunks)
  await screen.unmount()
})

test("DockBadge and SidebarThreadList with 65 threads coalesce tray syncs and isolate unrelated rows", async () => {
  const running = makeThread("perf-running", "running", 0)
  const idleThreads = Array.from({ length: 64 }, (_, index) => makeThread(`perf-idle-${index}`, "idle", index + 1))
  const allThreads = [running, ...idleThreads]
  useThreads.getState().replaceAll(allThreads)
  useActivity.getState().forget(running.id)

  let idleRowsCommits = 0
  const registry = AtomRegistry.make()
  const rootRoute = createRootRoute({
    component: () => (
      <RegistryContext.Provider value={registry}>
        <TooltipProvider>
          <DockBadge />
          <SidebarThreadList group="perf-running" threads={[running]} reorderable={false} />
          <Profiler
            id="idle-rows"
            onRender={() => {
              idleRowsCommits++
            }}
          >
            <SidebarThreadList group="perf-idle" threads={idleThreads} reorderable={false} />
          </Profiler>
        </TooltipProvider>
      </RegistryContext.Provider>
    ),
  })

  const screen = await render(
    <RouterProvider router={createRouter({ routeTree: rootRoute, history: createMemoryHistory() })} />,
  )
  await nextFrames()

  rpcCalls.length = 0
  idleRowsCommits = 0

  for (let i = 0; i < 15; i++) {
    useActivity.getState().receive(running.id, {
      type: "tool_call_started",
      callId: `call-${i}`,
      name: "Read",
      input: { file_path: `src/file-${i}.ts` },
    })
  }
  await nextFrames()

  const syncTrayCalls = rpcCalls.filter((method) => method === "app.syncTray").length
  expect(syncTrayCalls).toBeLessThanOrEqual(2)
  expect(idleRowsCommits).toBe(0)

  await screen.unmount()
  registry.dispose()
})

test("hidden ThreadOverview below 67rem performs zero diff/git RPCs and zero 1s interval re-renders", async () => {
  const running = makeThread("perf-overview-hidden", "running")
  let overviewCommits = 0
  const registry = AtomRegistry.make()

  const rootRoute = createRootRoute({
    component: () => (
      <RegistryContext.Provider value={registry}>
        <div className="[container:thread/size]" style={{ width: "700px", height: "600px" }}>
          <Profiler
            id="overview"
            onRender={() => {
              overviewCommits++
            }}
          >
            <ThreadOverview thread={running} />
          </Profiler>
        </div>
      </RegistryContext.Provider>
    ),
  })

  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] })
  const screen = await render(
    <RouterProvider router={createRouter({ routeTree: rootRoute, history: createMemoryHistory() })} />,
  )
  await nextFrames()

  overviewCommits = 0
  rpcCalls.length = 0

  await vi.advanceTimersByTimeAsync(3500)
  await nextFrames()

  expect(rpcCalls).toStrictEqual([])
  expect(overviewCommits).toBe(0)

  await screen.unmount()
  registry.dispose()
})

test("a project row opens its chat without waiting for the main process", async () => {
  const bot: Project = { ...project, id: "perf-bot", kind: "bot", name: "Billing" }
  const chat = { ...makeThread("perf-bot-chat", "idle"), projectId: bot.id, worktreeId: null }
  const settled = { ...chat, id: "perf-bot-old", createdAt: "2025-12-01T00:00:00.000Z", settledAt: chat.updatedAt }
  const archived = {
    ...chat,
    id: "perf-bot-archived",
    status: "archived" as const,
    createdAt: "2026-02-01T00:00:00.000Z",
  }
  useThreads.getState().replaceAll([settled, chat, archived])
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <BotRow
          overview={{ project: bot, chat, status: { state: "idle", threads: 0 }, activity: chat.updatedAt }}
          focusAfterRemoval={{ current: null }}
        />
      ),
    }),
    history: createMemoryHistory(),
  })
  const screen = await render(<RouterProvider router={router} />)
  rpcCalls.length = 0

  await screen.getByRole("button", { name: "Billing" }).first().click()

  await expect.poll(() => router.history.location.pathname).toBe(`/thread/${chat.id}`)
  expect(rpcCalls).not.toContain("threads.draft")
  await screen.unmount()
})

import { RegistryProvider } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Schema } from "effect"
import { type ReactNode, Suspense } from "react"
import { beforeEach, expect, onTestFinished, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../../shared/contract.ts"
import {
  defaultClientSettings,
  defaultSettings,
  type Project,
  type Routine,
  type Thread,
} from "../../../shared/domain.ts"
import "../../index.css"
import { useThreads } from "../../stores/threads.ts"
import { usePullRequests } from "../../stores/pullRequests.ts"
import { useUnseen } from "../../stores/unseen.ts"
import { ProjectBar } from "../bots/ProjectBar.tsx"
import { ProjectSettingsDialog } from "../bots/ProjectSettingsDialog.tsx"
import { BotContextView } from "./BotContextView.tsx"
import { BotView } from "./BotView.tsx"
import { ThreadSidePanel } from "../ThreadSidePanel.tsx"
import { useUi } from "../../stores/ui.ts"
import { useProjectPanels } from "../../stores/projectPanels.ts"

const at = "2026-12-01T00:00:00.000Z"

const project = (id: string, kind: Project["kind"]): Project => ({
  id,
  name: id,
  rootPath: `/code/${id}`,
  setupScript: null,
  createdAt: at,
  updatedAt: at,
  linearReview: false,
  folderIds: [],
  kind,
  actions: [],
})

const makeThread = (id: string, fields: Partial<Thread>): Thread => ({
  id,
  projectId: "web",
  worktreeId: null,
  title: id,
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
  createdAt: at,
  updatedAt: at,
  ...fields,
})

let projects: ReadonlyArray<Project> = []
let routines: ReadonlyArray<Routine> = []
let calls: Array<{ readonly method: string; readonly payload: unknown }> = []

const botChat = makeThread("bot-chat", { projectId: "Conductor", title: "Conductor" })

const started = { ownerProjectId: "Conductor", createdBy: `thread:${botChat.id}` }

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    calls.push({ method, payload })
    if (method === "projects.list") return { result: projects }
    if (method === "settings.get")
      return { result: { ...defaultSettings, experimental: { ...defaultSettings.experimental, tinyVm: true } } }
    if (method === "vm.get") return { result: { status: "none" } }
    if (method === "vm.start")
      return {
        result: {
          status: "running",
          provider: "sbx",
          sandboxId: "sbx-bot-1",
          template: "default",
          profile: "off",
          control: "agent",
        },
      }
    if (method === "threads.draft") return { result: botChat }
    if (method === "threads.update") return { result: { ...botChat, ...(payload as Partial<Thread>) } }
    if (method === "threads.delete" || method === "projects.delete") return { result: undefined }
    if (method === "agents.account") {
      const { provider } = payload as { provider: string }
      return { result: provider === "claude" ? { type: "apiKey" } : { type: "signedOut" } }
    }
    if (method === "models.list")
      return {
        result: ["claude-opus-5-5", "claude-sonnet-5-5"].map((id) => ({
          id,
          label: id === "claude-opus-5-5" ? "Opus 5.5" : "Sonnet 5.5",
          provider: "claude",
          efforts: ["low", "high"],
          defaultEffort: "high",
          fastMode: false,
          autoMode: false,
        })),
      }
    if (method === "threads.todos")
      return {
        result: [
          { text: "Read the schema", status: "completed" },
          { text: "Add the endpoint", status: "in_progress" },
        ],
      }
    if (method === "threads.continue") return { result: undefined }
    if (method === "bots.connectors") return { result: [] }
    if (method === "routines.list") return { result: routines }
    if (method === "routines.run")
      return {
        result: {
          id: "run-1",
          routineId: "routine-1",
          source: "manual",
          status: "started",
          threadId: botChat.id,
          error: null,
          createdAt: at,
        },
      }
    if (method === "projects.update") {
      const patch = payload as {
        id: string
        folderIds?: ReadonlyArray<string>
        paused?: boolean
        placement?: Project["placement"]
        threadModel?: Project["threadModel"]
        archived?: boolean
        icon?: string | null
      }
      projects = projects.map((each) =>
        each.id === patch.id
          ? {
              ...each,
              ...(patch.folderIds !== undefined ? { folderIds: patch.folderIds } : {}),
              ...(patch.paused !== undefined ? { paused: patch.paused } : {}),
              ...(patch.placement !== undefined ? { placement: patch.placement } : {}),
              ...(patch.threadModel !== undefined ? { threadModel: patch.threadModel } : {}),
              ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
              ...(patch.archived !== undefined ? { archivedAt: patch.archived ? at : null } : {}),
            }
          : each,
      )
      return { result: projects.find((each) => each.id === patch.id) }
    }
    if (method === "github.pullRequest")
      return {
        result: {
          url: "https://github.com/hinadev-ai/hinacode/pull/42",
          number: 42,
          title: "Cloud-first projects",
          status: "open",
          checks: "passing",
          review: null,
          mergeable: "mergeable",
          author: "kalan",
          headRefName: "feat/cloud",
          baseRefName: "main",
          additions: 40,
          deletions: 10,
          viewerReview: null,
        },
      }
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    if (method === "environments.list") return { result: { clouds: [] } }
    if (method === "fs.read") return { result: { content: "# Conductor\n", truncated: false, binary: false } }
    if (method === "fs.watch") return { result: undefined }
    if (method === "pullRequests.all") return { result: [] }
    if (method === "projects.currentBranch") return { result: "main" }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

beforeEach(() => {
  calls = []
  useUi.setState({ projectSettingsId: null })
  useProjectPanels.setState({ panels: {}, hostId: null, focusedThreadId: null, visibleThreadId: null })
  useUnseen.setState({ byThreadId: {} })
  usePullRequests.setState({ byThreadId: {} })
  projects = [project("web", "folder"), project("Conductor", "bot")]
  routines = [
    {
      id: "routine-1",
      projectId: "Conductor",
      name: "Morning triage",
      enabled: true,
      prompt: "Check stuck threads",
      provider: "claude",
      model: "claude-sonnet-5-5",
      effort: null,
      workspace: "local",
      schedule: { cron: "0 9 * * 1-5", timezone: "UTC" },
      nextRunAt: "2026-12-02T09:00:00.000Z",
      lastRun: null,
      createdAt: at,
      updatedAt: at,
    },
  ]
  useThreads.getState().replaceAll([
    botChat,
    makeThread("worker-running", { ...started, title: "Build API", status: "running" }),
    makeThread("worker-limited", {
      ...started,
      title: "Fix flaky auth test",
      status: "limited",
      usageLimit: { kind: "usage", message: "Limit reached", reset: null },
    }),
    makeThread("worker-finished", { ...started, title: "Audit exports" }),
    makeThread("worker-settled", { ...started, title: "Drop v1 metrics", settledAt: at }),
    makeThread("someone-else", { title: "Database migration", status: "awaiting_approval" }),
  ])
})

const open = async (view: ReactNode) => {
  const rootRoute = createRootRoute({ component: () => view })
  const threadRoute = createRoute({ getParentRoute: () => rootRoute, path: "/thread/$threadId" })
  const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/settings" })
  const router = createRouter({
    routeTree: rootRoute.addChildren([threadRoute, settingsRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  })
  await router.load()
  await render(
    <RegistryProvider>
      <Suspense>
        <RouterProvider router={router} />
      </Suspense>
    </RegistryProvider>,
  )
  return router
}

const stop = (name: string) => page.getByRole("region", { name, exact: true })

test("lists the project's threads under what they have in common, with the current step of a working one", async () => {
  const router = await open(<BotView thread={botChat} />)

  await expect.element(stop("Usage limit 1").getByRole("link", { name: "Fix flaky auth test" })).toBeVisible()
  await expect.element(stop("Working 1").getByRole("link", { name: "Build API" })).toBeVisible()
  await expect.element(stop("Working 1").getByText("Add the endpoint")).toBeVisible()
  await expect.element(stop("Working 1").getByText("1 of 2 done")).toBeInTheDocument()
  await expect.element(stop("Finished 1").getByRole("link", { name: "Audit exports" })).toBeVisible()
  await expect.element(page.getByRole("link", { name: "Database migration" })).not.toBeInTheDocument()

  await expect.element(page.getByRole("link", { name: "Drop v1 metrics" })).not.toBeInTheDocument()
  await page.getByRole("button", { name: "Settled 1" }).click()
  await expect.element(stop("Settled 1").getByRole("link", { name: "Drop v1 metrics" })).toBeVisible()

  await page.getByRole("link", { name: "Fix flaky auth test" }).click()
  await expect.poll(() => router.state.location.pathname).toBe("/thread/worker-limited")
})

test("interrupted threads share one stop, and one button continues all of them", async () => {
  for (const id of ["cut-1", "cut-2"])
    useThreads.getState().upsert(makeThread(id, { ...started, title: id, status: "interrupted" }))
  await open(<BotView thread={botChat} />)

  await expect.element(stop("Interrupted 2").getByRole("link", { name: "cut-2" })).toBeVisible()
  await stop("Interrupted 2").getByRole("button", { name: "Continue all" }).click()
  await expect
    .poll(() => calls.filter(({ method }) => method === "threads.continue").map(({ payload }) => payload))
    .toStrictEqual(expect.arrayContaining([{ threadId: "cut-1" }, { threadId: "cut-2" }]))
  expect(calls.filter(({ method }) => method === "threads.continue")).toHaveLength(2)
})

test("a finished thread with an open pull request is ready for review, and marked until it is opened", async () => {
  const link = { url: "https://github.com/hinadev-ai/hinacode/pull/42", createdAt: at, watch: null }
  usePullRequests.getState().replace("worker-finished", [{ ...link, id: "pr-1", threadId: "worker-finished" }])
  useUnseen.setState({ byThreadId: { "worker-finished": "completed" } })
  await open(<BotView thread={botChat} />)

  const review = stop("Ready for review 1")
  await expect.element(review.getByRole("link", { name: "Audit exports" })).toBeVisible()
  await expect.element(review.getByRole("link", { name: "Open pull request #42" })).toBeVisible()
  await expect.element(review.getByText("Checks passing")).toBeVisible()
  await expect.element(review.getByText("Finished, not yet opened")).toBeInTheDocument()

  useUnseen.getState().clear("worker-finished")
  await expect.element(review.getByText("Finished, not yet opened")).not.toBeInTheDocument()
})

test("context links folders, runs routines and starts the VM", async () => {
  await open(<BotContextView thread={botChat} />)

  await page.getByRole("button", { name: "Add a folder" }).click()
  await page.getByRole("menuitem", { name: "web" }).click()
  await expect
    .poll(() => calls.find((call) => call.method === "projects.update")?.payload)
    .toStrictEqual({ id: "Conductor", folderIds: ["web"], seenFolderIds: [] })
  await page.getByRole("button", { name: "Remove web" }).click()
  await expect
    .poll(() => calls.findLast((call) => call.method === "projects.update")?.payload)
    .toStrictEqual({ id: "Conductor", folderIds: [], seenFolderIds: ["web"] })

  await page.getByRole("button", { name: "Run Morning triage" }).click()
  await expect
    .poll(() => calls.find((call) => call.method === "routines.run")?.payload)
    .toStrictEqual({ id: "routine-1" })

  await page.getByRole("button", { name: "Start VM" }).click()
  await expect
    .poll(() => calls.find((call) => call.method === "vm.start")?.payload)
    .toStrictEqual({ threadId: botChat.id })

  await page.getByRole("button", { name: "Cloud" }).click()
  await expect
    .poll(() => calls.findLast((call) => call.method === "projects.update")?.payload)
    .toStrictEqual({ id: "Conductor", placement: "cloud" })

  await page.getByRole("button", { name: "Pause project" }).click()
  await expect
    .poll(() => calls.findLast((call) => call.method === "projects.update")?.payload)
    .toStrictEqual({ id: "Conductor", paused: true })
})

test("project bar shows live counts and aggregates pull requests across project threads", async () => {
  usePullRequests.getState().replace("worker-running", [
    {
      id: "pr-1",
      threadId: "worker-running",
      url: "https://github.com/hinadev-ai/hinacode/pull/42",
      createdAt: at,
      watch: null,
    },
  ])
  await open(
    <>
      <ProjectBar thread={botChat} />
      <BotView thread={botChat} />
    </>,
  )

  await expect.element(page.getByText("1 running")).toBeVisible()
  await expect.element(page.getByText("1 PR")).toBeVisible()
  await expect.element(page.getByText("#42")).toBeVisible()
})

test("a project has no Files, Source control or Side chat tab, and falls back to Threads", async () => {
  useUi.setState({ sidePanelOpen: true, sidePanelViews: { [botChat.id]: "files" } })
  await open(<ThreadSidePanel thread={botChat} />)

  await expect.element(page.getByRole("tab", { name: "Threads" })).toHaveAttribute("aria-selected", "true")
  await expect.element(page.getByRole("tab", { name: "Context" })).toBeVisible()
  for (const name of ["Files", "Source control", "Side chat"])
    await expect.element(page.getByRole("tab", { name })).not.toBeInTheDocument()
})

test("the Threads tab counts the threads that need the user", async () => {
  useUi.setState({ sidePanelOpen: true, sidePanelViews: {} })
  await open(<ThreadSidePanel thread={botChat} />)
  await expect.element(page.getByRole("tab", { name: "Threads" })).toHaveAccessibleDescription("1 needs you")
})

test("+ opens a closed view as a tab, and closing it returns to Threads", async () => {
  useUi.setState({ sidePanelOpen: true, sidePanelViews: {} })
  await open(<ThreadSidePanel thread={botChat} />)
  onTestFinished(useProjectPanels.getState().visit(botChat.id))

  await expect.element(page.getByRole("tab", { name: "Agents" })).not.toBeInTheDocument()
  await page.getByRole("button", { name: "Open a tab" }).click()
  await page.getByRole("menuitem", { name: "Agents" }).click()
  await expect.element(page.getByRole("tab", { name: "Agents" })).toHaveAttribute("aria-selected", "true")

  await page.getByRole("tab", { name: "Context" }).click()
  await expect.element(page.getByRole("tab", { name: "Agents" })).toHaveAttribute("aria-selected", "false")

  await page.getByRole("tab", { name: "Agents" }).click()
  page.getByRole("tab", { name: "Agents" }).element().focus()
  await userEvent.keyboard("{Delete}")
  await expect.element(page.getByRole("tab", { name: "Agents" })).not.toBeInTheDocument()
  await expect.element(page.getByRole("tab", { name: "Threads" })).toHaveAttribute("aria-selected", "true")
})

const openSettings = async () => {
  await open(
    <>
      <ProjectBar thread={botChat} />
      <ProjectSettingsDialog />
    </>,
  )
  await page.getByRole("button", { name: "Project settings" }).click()
  await expect.element(page.getByRole("dialog", { name: "Project settings" })).toBeVisible()
}

const lastPayload = (method: string) => calls.findLast((call) => call.method === method)?.payload

test("project settings pick a model for the coordinator and one for its threads", async () => {
  await openSettings()

  await page.getByRole("button", { name: /^Coordinator:/ }).click()
  await page.getByRole("menuitemradio", { name: "Opus 5.5" }).click()
  await expect
    .poll(() => lastPayload("threads.update"))
    .toStrictEqual({ id: botChat.id, model: "claude-opus-5-5", effort: null })

  const threadsModel = page.getByRole("button", { name: /^Threads:/ })
  const threadsMenu = page.getByRole("menu", { name: /^Threads:/ })
  await expect.element(threadsModel).toHaveTextContent("Same as coordinator")
  await threadsModel.click()
  await threadsMenu.getByRole("menuitemradio", { name: "Sonnet 5.5" }).click()
  await expect.element(threadsModel).toHaveTextContent("Sonnet 5.5High")
  await threadsModel.click()
  await threadsMenu.getByRole("menuitem", { name: "Effort" }).click()
  await page.getByRole("menuitemradio", { name: "Low" }).click()
  await expect
    .poll(() => lastPayload("projects.update"))
    .toStrictEqual({
      id: "Conductor",
      threadModel: { provider: "claude", model: "claude-sonnet-5-5", effort: "low" },
    })

  await threadsModel.click()
  await threadsMenu.getByRole("menuitemradio", { name: "Same as coordinator" }).click()
  await expect.poll(() => lastPayload("projects.update")).toStrictEqual({ id: "Conductor", threadModel: null })
})

test("project settings change the project's icon at once", async () => {
  await open(
    <>
      <ProjectBar thread={botChat} />
      <ProjectSettingsDialog />
    </>,
  )
  await page.getByRole("button", { name: "Project settings" }).click()
  await page.getByRole("button", { name: "Change icon: Default" }).click()
  await page.getByRole("button", { name: "Money", exact: true }).click()
  await expect.element(page.getByRole("button", { name: "Change icon: Money" })).toBeVisible()
  expect(calls).toContainEqual({ method: "projects.update", payload: { id: "Conductor", icon: "coin" } })
})

test("archiving a project closes its settings, and the bar offers to restore it", async () => {
  await openSettings()
  await page.getByRole("button", { name: "Archive" }).click()
  await expect.element(page.getByRole("dialog", { name: "Project settings" })).not.toBeInTheDocument()
  await expect.element(page.getByText("Archived", { exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Restore project" }).click()
  await expect.poll(() => lastPayload("projects.update")).toStrictEqual({ id: "Conductor", archived: false })
})

test("deleting a project deletes the threads it owns and no other", async () => {
  await openSettings()
  await page.getByRole("button", { name: "Delete" }).click()
  const confirm = page.getByRole("alertdialog")
  await expect.element(confirm.getByText("its 5 threads", { exact: false })).toBeVisible()
  expect(calls.some(({ method }) => method === "threads.delete")).toBe(false)

  await confirm.getByRole("button", { name: "Delete" }).click()
  await expect.poll(() => lastPayload("projects.delete")).toStrictEqual({ id: "Conductor" })
  expect(calls.filter(({ method }) => method === "threads.delete").map(({ payload }) => payload)).toStrictEqual(
    ["worker-running", "worker-limited", "worker-finished", "worker-settled"].map((id) => ({ id })),
  )
})

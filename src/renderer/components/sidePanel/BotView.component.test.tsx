import { RegistryProvider } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Schema } from "effect"
import { type ReactNode, Suspense } from "react"
import { beforeEach, expect, onTestFinished, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { Artifact } from "../../../shared/artifact.ts"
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
import { useArtifacts } from "../../stores/artifacts.ts"
import { usePanelTabs } from "../../stores/panelTabs.ts"
import type { Environments } from "../../../shared/domain.ts"
import { useProjectPins } from "../../stores/projectPins.ts"
import { useSeenArtifacts } from "../../stores/seenArtifacts.ts"
import { ProjectBar } from "../bots/ProjectBar.tsx"
import { ProjectMenu, ProjectSettingsButton } from "../bots/ProjectHeader.tsx"
import { ProjectSettingsDialog } from "../bots/ProjectSettingsDialog.tsx"
import { Toaster } from "../ui/sonner.tsx"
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

let clouds: Environments["clouds"] = []
let projects: ReadonlyArray<Project> = []
let routines: ReadonlyArray<Routine> = []
let artifacts: ReadonlyArray<Artifact> = []
let calls: Array<{ readonly method: string; readonly payload: unknown }> = []

const botChat = makeThread("bot-chat", { projectId: "Conductor", title: "Conductor" })

const started = { ownerProjectId: "Conductor", createdBy: `thread:${botChat.id}` }

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    calls.push({ method, payload })
    if (method === "projects.list") return { result: projects }
    if (method === "settings.get")
      return { result: { ...defaultSettings, experimental: { ...defaultSettings.experimental, tinyVm: true } } }
    if (method === "artifacts.list") return { result: artifacts }
    if (method === "threads.closingLine") return { result: "Reply OK and I will start the narration" }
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
    if (method === "environments.list") return { result: { clouds } }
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

beforeEach(async () => {
  await page.viewport(1280, 900)
  calls = []
  clouds = []
  artifacts = []
  useSeenArtifacts.setState({ since: at, versions: {} })
  useUi.setState({ projectSettingsId: null })
  useProjectPanels.setState({ panels: {}, hostId: null, focusedThreadId: null, visibleThreadIds: [] })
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
      webhookFilter: null,
      nextRunAt: "2026-12-02T09:00:00.000Z",
      webhookNeedsSecret: false,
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
    makeThread("worker-finished", { ...started, title: "Audit exports", turnEndedAt: at }),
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

test("groups the project's threads, and says what each one needs or where it stands", async () => {
  const router = await open(<BotView thread={botChat} />)

  await expect.element(stop("Waiting for you · 1").getByRole("link", { name: "Fix flaky auth test" })).toBeVisible()
  await expect.element(stop("Working · 1").getByRole("link", { name: "Build API" })).toBeVisible()
  await expect.element(stop("Working · 1").getByText("Add the endpoint")).toBeVisible()
  await expect.element(stop("Working · 1").getByText("1 of 2 done")).toBeInTheDocument()
  await expect.element(stop("Idle · 1").getByRole("link", { name: "Audit exports" })).toBeVisible()
  await expect.element(stop("Waiting for you · 1").getByText("Usage limit")).toBeVisible()
  await expect.element(stop("Idle · 1").getByText("Reply OK and I will start the narration")).toBeVisible()
  await expect.element(page.getByRole("link", { name: "Database migration" })).not.toBeInTheDocument()

  await expect.element(page.getByRole("link", { name: "Drop v1 metrics" })).not.toBeInTheDocument()
  await page.getByRole("button", { name: "Settled · 1" }).click()
  await expect.element(stop("Settled · 1").getByRole("link", { name: "Drop v1 metrics" })).toBeVisible()

  await page.getByRole("link", { name: "Fix flaky auth test" }).click()
  await expect.poll(() => router.state.location.pathname).toBe("/thread/worker-limited")
})

test("interrupted threads continue one by one or all at once", async () => {
  for (const id of ["cut-1", "cut-2"])
    useThreads.getState().upsert(makeThread(id, { ...started, title: id, status: "interrupted" }))
  await open(<BotView thread={botChat} />)

  const waiting = stop("Waiting for you · 3")
  await expect.element(waiting.getByRole("link", { name: "cut-2" })).toBeVisible()
  await expect.element(waiting.getByRole("button", { name: "Continue", exact: true })).toHaveLength(2)
  await waiting.getByRole("button", { name: "Continue all" }).click()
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

  const review = stop("Ready for review · 1")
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
  await page.getByRole("button", { name: "Actions for web" }).click()
  await page.getByRole("menuitem", { name: "Remove web" }).click()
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
})

test("the files of a project sort by name and by when they were last edited", async () => {
  projects = [{ ...project("web", "folder"), updatedAt: "2026-11-01T00:00:00.000Z" }, project("Conductor", "bot")].map(
    (each) => (each.kind === "bot" ? { ...each, folderIds: ["web"] } : each),
  )
  useThreads.getState().replaceAll([botChat, makeThread("film", { ...started, projectId: "elsewhere", title: "Film" })])
  artifacts = [
    artifact("script", {
      title: "A script",
      kind: "document",
      threadId: "film",
      updatedAt: "2026-12-03T00:00:00.000Z",
    }),
    artifact("budget", { title: "Budget", threadId: botChat.id, updatedAt: "2026-12-05T00:00:00.000Z" }),
    artifact("stranger", { title: "Not ours", threadId: "someone-else" }),
  ]
  await open(<BotContextView thread={botChat} />)

  const names = () =>
    [...document.querySelectorAll("tbody tr")].map((row) => row.querySelector("button, [title]")?.textContent)
  const edited = page.getByRole("columnheader", { name: "Last edited" })
  await expect.element(edited).toHaveAttribute("aria-sort", "descending")
  await expect.poll(names).toStrictEqual(["Budget", "A script", "web"])
  await expect.element(page.getByText("Linked folder · This machine")).toBeVisible()
  await expect.element(page.getByText("Document · Film")).toBeVisible()

  await page.getByRole("button", { name: "Name", exact: true }).click()
  await expect.element(page.getByRole("columnheader", { name: "Name" })).toHaveAttribute("aria-sort", "ascending")
  await expect.element(edited).toHaveAttribute("aria-sort", "none")
  expect(names()).toStrictEqual(["A script", "Budget", "web"])
  await page.getByRole("button", { name: "Name", exact: true }).click()
  expect(names()).toStrictEqual(["web", "Budget", "A script"])
})

test("a dropped file and an artifact can be pinned, and a folder is refused with a reason", async () => {
  useProjectPins.setState({ byProject: {} })
  const realPath = bridge.pathForFile
  Object.assign(bridge, { pathForFile: (file: File) => (file.name === "web" ? "" : `/work/${file.name}`) })
  onTestFinished(() => void Object.assign(bridge, { pathForFile: realPath }))
  artifacts = [artifact("budget", { title: "Budget", threadId: botChat.id })]
  await open(
    <>
      <BotContextView thread={botChat} />
      <Toaster />
    </>,
  )

  const transfer = new DataTransfer()
  transfer.items.add(new File(["brief"], "brief.pdf"))
  transfer.items.add(new File([""], "web"))
  const area = page.getByText("Drag a file here to pin it, or").element()
  area.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }))
  area.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }))

  const pinned = stop("Pinned")
  await expect.element(pinned.getByRole("button", { name: "brief.pdf", exact: true })).toBeVisible()
  await expect.element(page.getByText("Only files on this computer can be pinned.")).toBeVisible()

  await page.getByRole("button", { name: "Actions for Budget" }).click()
  await page.getByRole("menuitem", { name: "Pin" }).click()
  await expect.element(pinned.getByRole("button", { name: "Budget", exact: true })).toBeVisible()
  await pinned.getByRole("button", { name: "Unpin brief.pdf" }).click()
  await expect.element(pinned.getByRole("button", { name: "brief.pdf", exact: true })).not.toBeInTheDocument()
  await expect.element(pinned.getByRole("button", { name: "choose a file" })).toHaveFocus()
  expect(useProjectPins.getState().byProject).toStrictEqual({ Conductor: [{ kind: "artifact", key: ":budget" }] })
})

test("a pin stays when its thread is archived, and a deleted artifact's pin can be removed", async () => {
  artifacts = [artifact("script", { title: "Script", threadId: "archived-thread" })]
  useProjectPins.setState({
    byProject: {
      Conductor: [
        { kind: "artifact", key: ":script" },
        { kind: "artifact", key: ":deleted" },
      ],
    },
  })
  await open(<BotContextView thread={botChat} />)
  const pinned = stop("Pinned")
  await expect.element(pinned.getByRole("button", { name: "Script", exact: true })).toBeVisible()
  await pinned.getByRole("button", { name: "Unpin Artifact not available" }).click()
  await expect.element(pinned.getByText("Artifact not available")).not.toBeInTheDocument()
})

test("a pin on a machine that is not connected names the machine", async () => {
  clouds = [
    {
      id: "studio-id",
      name: "Studio",
      host: "203.0.113.7",
      port: 48081,
      relay: null,
      source: "pairing",
      createdAt: at,
      status: "offline",
      lastSeenAt: null,
    },
  ]
  useProjectPins.setState({ byProject: { Conductor: [{ kind: "artifact", key: "studio-id:script" }] } })
  await open(<BotContextView thread={botChat} />)
  await expect.element(stop("Pinned").getByText("Studio · Offline")).toBeVisible()
})

test("a folder was last edited when its latest thread was, also while one is snoozed", async () => {
  projects = [project("web", "folder"), { ...project("Conductor", "bot"), folderIds: ["web"] }]
  useThreads
    .getState()
    .replaceAll([
      botChat,
      makeThread("recent", { updatedAt: "2026-12-10T00:00:00.000Z" }),
      makeThread("asleep", { updatedAt: "2026-12-03T00:00:00.000Z", snoozedUntil: "2099-01-01T00:00:00.000Z" }),
    ])
  await open(<BotContextView thread={botChat} />)
  await expect
    .poll(() => document.querySelector("tbody time")?.getAttribute("datetime"))
    .toBe("2026-12-10T00:00:00.000Z")
})

test("a pinned file opens in HinaCode when it is in a linked folder, and in its folder otherwise", async () => {
  projects = projects.map((each) => (each.kind === "bot" ? { ...each, folderIds: ["web"] } : each))
  useProjectPins.setState({
    byProject: {
      Conductor: [
        { kind: "file", path: "/code/web/docs/plan.md" },
        { kind: "file", path: "/work/brief.pdf" },
      ],
    },
  })
  await open(<BotContextView thread={botChat} />)
  await stop("Pinned").getByRole("button", { name: "brief.pdf", exact: true }).click()
  await expect
    .poll(() => calls.find((call) => call.method === "shell.reveal")?.payload)
    .toStrictEqual({ path: "/work/brief.pdf" })
  await stop("Pinned").getByRole("button", { name: "plan.md", exact: true }).click()
  expect(usePanelTabs.getState().threads[botChat.id]?.tabs).toMatchObject([
    { kind: "file", root: "/code/web", path: "docs/plan.md" },
  ])
})

test("the instructions open in a dialog, and Escape leaves the editor first", async () => {
  await open(<BotContextView thread={botChat} />)
  const card = page.getByRole("button", { name: /^Instructions/ })
  await card.click()
  const dialog = page.getByRole("dialog", { name: "Instructions" })
  await dialog.getByRole("button", { name: "Edit INSTRUCTIONS.md" }).click()
  const text = dialog.getByRole("textbox")
  await expect.element(text).toHaveFocus()
  await userEvent.keyboard("{Escape}")
  await expect.element(dialog.getByRole("button", { name: "Edit INSTRUCTIONS.md" })).toHaveFocus()
  await userEvent.keyboard("{Escape}")
  await expect.element(dialog).not.toBeInTheDocument()
  await expect.element(card).toHaveFocus()
})

test("a note's title, Edit and close share one row, and close stays while editing", async () => {
  await open(<BotContextView thread={botChat} />)
  await page.getByRole("button", { name: /^Instructions/ }).click()
  const dialog = page.getByRole("dialog")
  const heading = dialog.getByRole("heading", { name: "Instructions", level: 3 })
  const edit = dialog.getByRole("button", { name: "Edit INSTRUCTIONS.md" })
  const close = dialog.getByRole("button", { name: "Close" })
  await expect.element(edit).toBeVisible()

  const box = (locator: typeof close) => locator.element().getBoundingClientRect()
  const middle = (locator: typeof close) => box(locator).top + box(locator).height / 2
  expect(Math.abs(middle(close) - middle(heading))).toBeLessThan(2)
  expect(box(close).left).toBeGreaterThanOrEqual(box(edit).right)

  await edit.click()
  await expect.element(dialog.getByRole("textbox")).toHaveFocus()
  await close.click()
  await expect.element(dialog).not.toBeInTheDocument()
})

test("the project bar stays away until the project is archived or holds reports", async () => {
  await open(<ProjectBar thread={botChat} />)
  await expect.element(page.getByRole("region", { name: "Project overview" })).not.toBeInTheDocument()
})

test("the header menu deletes the project after asking", async () => {
  await open(<ProjectMenu project={project("Conductor", "bot")} chat={botChat} />)
  await page.getByRole("button", { name: /Conductor/ }).click()
  await page.getByRole("menuitem", { name: /^Delete/ }).click()
  await expect.element(page.getByRole("alertdialog")).toBeVisible()
})

const artifact = (id: string, fields: Partial<Artifact>): Artifact => ({
  id,
  title: id,
  entry: "index.html",
  version: 1,
  files: [],
  createdAt: at,
  updatedAt: "2026-12-02T00:00:00.000Z",
  ...fields,
})

test("shows the project's artifacts once, marks unseen ones, and opens one from its thread's row", async () => {
  artifacts = [
    artifact("storyboard", { title: "Storyboard", threadId: "worker-finished" }),
    artifact("budget", { title: "Budget", threadId: botChat.id, updatedAt: "2026-11-01T00:00:00.000Z" }),
    artifact("stranger", { title: "Not ours", threadId: "someone-else" }),
  ]
  await open(<BotView thread={botChat} />)

  const strip = stop("Artifacts · 2")
  await expect.element(strip.getByRole("button", { name: /Storyboard/ })).toMatchTextContent(/New/)
  await expect.element(strip.getByRole("button", { name: /Budget/ })).not.toMatchTextContent(/New/)
  await expect.element(page.getByText("Not ours")).not.toBeInTheDocument()

  await stop("Idle · 1").getByRole("button", { name: "Open Storyboard" }).click()
  expect(useArtifacts.getState().selected[botChat.id]).toBe("storyboard")
  expect(useUi.getState().sidePanelViews[botChat.id]).toBe("artifacts")

  useSeenArtifacts.getState().see({ id: "storyboard", version: 1 })
  await expect.element(strip.getByRole("button", { name: /Storyboard/ })).not.toMatchTextContent(/New/)
})

test("an artifact opened in another window is no longer new here, and this window's stay seen", async () => {
  useSeenArtifacts.setState({ versions: { mine: 2 } })
  const otherWindowStores = (versions: Record<string, number>) => {
    const newValue = JSON.stringify({ state: { since: at, versions }, version: 0 })
    window.dispatchEvent(new StorageEvent("storage", { key: "hinacode.seenArtifacts", newValue }))
  }
  otherWindowStores({ theirs: 1, mine: 1 })
  const merged = useSeenArtifacts.getState()
  expect(merged.versions).toStrictEqual({ mine: 2, theirs: 1 })

  otherWindowStores({ theirs: 1, mine: 2 })
  expect(useSeenArtifacts.getState()).toBe(merged)
})

test("the arrows move along a long row of artifacts and leave at its ends", async () => {
  artifacts = Array.from({ length: 8 }, (_, index) => artifact(`a-${index}`, { threadId: botChat.id }))
  await open(
    <div style={{ width: 360 }}>
      <BotView thread={botChat} />
    </div>,
  )
  const next = page.getByRole("button", { name: "More artifacts" })
  const previous = page.getByRole("button", { name: "Earlier in the row" })
  await expect.element(next).toBeVisible()
  await expect.element(previous).toHaveAttribute("aria-disabled", "true")
  const hidden = previous.element().getBoundingClientRect()
  const below = document.elementFromPoint(hidden.x + hidden.width / 2, hidden.y + hidden.height / 2)
  expect(below?.closest("li")).toBeTruthy()
  await next.click()
  await expect.element(previous).toHaveAttribute("aria-disabled", "false")
  page.getByRole("button", { name: /a-7/ }).element().scrollIntoView({ behavior: "instant", inline: "end" })
  await expect.element(next).toHaveAttribute("aria-disabled", "true")
  expect(document.activeElement).toBe(next.element())
})

test("search and filters narrow the threads, and say when nothing is left", async () => {
  useUnseen.setState({ byThreadId: { "worker-finished": "completed", "worker-settled": "completed" } })
  await open(<BotView thread={botChat} />)

  await page.getByRole("searchbox").fill("metrics")
  await expect.element(stop("Settled · 1").getByRole("link", { name: "Drop v1 metrics" })).toBeVisible()
  await expect.element(page.getByRole("link", { name: "Build API" })).not.toBeInTheDocument()
  await page.getByRole("searchbox").fill("")

  await page.getByRole("button", { name: "Filter project threads" }).click()
  await page.getByRole("menuitemcheckbox", { name: "Unread" }).click()
  await expect.element(page.getByRole("link", { name: "Audit exports", includeHidden: true })).toBeInTheDocument()
  await expect.element(page.getByRole("link", { name: "Build API", includeHidden: true })).not.toBeInTheDocument()
  await expect.element(page.getByRole("link", { name: "Drop v1 metrics", includeHidden: true })).not.toBeInTheDocument()
  await page.getByRole("menuitemcheckbox", { name: "With artifacts" }).click()
  await expect.element(page.getByText("No matching threads")).toBeInTheDocument()
})

test("the search and the filters can be cleared, and the focus stays in the search", async () => {
  await open(<BotView thread={botChat} />)
  const search = page.getByRole("searchbox")
  const clear = page.getByRole("button", { name: "Clear search" })
  const audit = page.getByRole("link", { name: "Audit exports" })

  await expect.element(clear).not.toBeInTheDocument()
  await search.fill("Build")
  await expect.element(audit).not.toBeInTheDocument()
  await clear.click()
  await expect.element(search).toHaveValue("")
  await expect.element(search).toHaveFocus()
  await expect.element(audit).toBeVisible()

  await page.getByRole("button", { name: "Filter project threads" }).click()
  await page.getByRole("menuitemcheckbox", { name: "With artifacts" }).click()
  await userEvent.keyboard("{Escape}")
  await search.fill("nothing like this")
  await expect.element(page.getByText("No matching threads")).toBeVisible()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await expect.element(search).toHaveValue("")
  await expect.element(search).toHaveFocus()
  await expect.element(audit).toBeVisible()
})

test("the circle of an idle thread says so on hover, and still opens the thread", async () => {
  useUi.setState({ sidePanelOverlayOpen: true })
  const router = await open(<BotView thread={botChat} />)
  const circle = page.getByTitle("Idle")
  await expect.element(circle).toBeVisible()
  const { x, y, width, height } = circle.element().getBoundingClientRect()
  expect(document.elementFromPoint(x + width / 2, y + height / 2)?.closest("[title]")).toBe(circle.element())
  await circle.click()
  await expect.poll(() => router.state.location.pathname).toBe("/thread/worker-finished")
  expect(useUi.getState().sidePanelOverlayOpen).toBe(false)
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

  await expect.element(page.getByRole("tab", { name: "Artifacts" })).not.toBeInTheDocument()
  await page.getByRole("button", { name: "Open a tab" }).click()
  await page.getByRole("menuitem", { name: "Artifacts" }).click()
  await expect.element(page.getByRole("tab", { name: "Artifacts" })).toHaveAttribute("aria-selected", "true")

  await page.getByRole("tab", { name: "Context" }).click()
  await expect.element(page.getByRole("tab", { name: "Artifacts" })).toHaveAttribute("aria-selected", "false")

  await page.getByRole("tab", { name: "Artifacts" }).click()
  page.getByRole("tab", { name: "Artifacts" }).element().focus()
  await userEvent.keyboard("{Delete}")
  await expect.element(page.getByRole("tab", { name: "Artifacts" })).not.toBeInTheDocument()
  await expect.element(page.getByRole("tab", { name: "Threads" })).toHaveAttribute("aria-selected", "true")
})

const openSettings = async () => {
  await open(
    <>
      <ProjectBar thread={botChat} />
      <ProjectSettingsButton project={project("Conductor", "bot")} />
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
      <ProjectSettingsButton project={project("Conductor", "bot")} />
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

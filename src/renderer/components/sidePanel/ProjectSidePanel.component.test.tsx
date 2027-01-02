import { RegistryProvider } from "@effect/atom-react"
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Schema } from "effect"
import { Suspense } from "react"
import { toast } from "sonner"
import { beforeEach, expect, onTestFinished, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../../shared/contract.ts"
import { defaultClientSettings, defaultSettings, type Project, type Thread } from "../../../shared/domain.ts"
import "../../index.css"
import { type Command, type CommandContext, type CommandId, commands } from "../../keybindings/commands.ts"
import { notifyThreadEvent } from "../../lib/threadNotifications.ts"
import { useDrafts } from "../../stores/drafts.ts"
import { useMessages } from "../../stores/messages.ts"
import { outbox, useOutbox } from "../../stores/outbox.ts"
import { normalizePanels, selectProjectPanel, useProjectPanels } from "../../stores/projectPanels.ts"
import { useThreads } from "../../stores/threads.ts"
import { useUi } from "../../stores/ui.ts"
import { ThreadSidePanel } from "../ThreadSidePanel.tsx"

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

const chat = makeThread("chat", { projectId: "Billing", title: "Billing", status: "running" })
const started = { ownerProjectId: "Billing", createdBy: `thread:${chat.id}` }
const worker = makeThread("worker", { ...started, title: "Migrate invoices", status: "running" })
const other = makeThread("other", { ...started, title: "Fix webhooks" })
const draft = makeThread("draft", { ...started, title: "New thread", status: "draft" })
const placed = makeThread("placed", { ...started, title: "New thread", status: "draft" })

let calls: Array<{ readonly method: string; readonly payload: unknown }> = []
let placing = Promise.withResolvers<void>()

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    calls.push({ method, payload })
    if (method === "projects.list") return { result: [project("web", "folder"), project("Billing", "bot")] }
    if (method === "settings.get") return { result: defaultSettings }
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    if (method === "environments.list") return { result: { clouds: [] } }
    if (method === "projects.currentBranch") return { result: "main" }
    if (method === "threads.interrupt" || method === "threads.send") return { result: undefined }
    if (method === "threads.place") {
      const { threadId: _threadId, ...rest } = payload as { threadId: string }
      await placing.promise
      return { result: { thread: placed, ...rest } }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const history = {
  status: "ready",
  messages: [],
  approvals: [],
  questions: [],
  secretRequests: [],
  snapshotId: 1,
  missedFinishes: 0,
} as const

beforeEach(async () => {
  await page.viewport(1440, 900)
  calls = []
  placing = Promise.withResolvers<void>()
  useProjectPanels.setState({ panels: {}, hostId: null, focusedThreadId: null, visibleThreadId: null })
  useUi.setState({ sidePanelOpen: true, sidePanelViews: {} })
  useThreads.getState().replaceAll([chat, worker, other, draft])
  useMessages.setState({
    byThread: Object.fromEntries([chat, worker, other, draft, placed].map(({ id }) => [id, history])),
    load: async () => undefined,
  })
})

const panels = () => useProjectPanels.getState()
const openThreadId = () => selectProjectPanel(chat.id)(panels()).threadId

const openPanel = async (threadId: string, open = true, ready = true) => {
  onTestFinished(panels().visit(chat.id))
  if (open) panels().openThread(chat.id, threadId)
  const root = createRootRoute({
    component: () => (
      <main style={{ display: "flex", width: 1400, height: 800 }}>
        <ThreadSidePanel thread={chat} />
      </main>
    ),
  })
  const router = createRouter({
    routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: "/thread/$threadId" })]),
    history: createMemoryHistory({ initialEntries: [`/thread/${chat.id}`] }),
  })
  await router.load()
  await render(
    <RegistryProvider>
      <Suspense>
        <RouterProvider router={router} />
      </Suspense>
    </RegistryProvider>,
  )
  if (ready) await expect.element(composer()).toBeVisible()
  return router
}

const composer = () => page.getByRole("combobox", { name: "Message", exact: true })
const tab = (name: string | RegExp) => page.getByRole("tab", { name })

const openTab = async (name: string) => {
  await page.getByRole("button", { name: "Open a tab" }).click()
  await page.getByRole("menuitem", { name, exact: true }).click()
}

const run = (id: CommandId) =>
  commands
    .find((command) => command.id === id)
    ?.run({ threadId: panels().focusedThreadId ?? chat.id, routeThreadId: chat.id } as CommandContext)

const panelWidth = () => page.getByRole("complementary").element().getBoundingClientRect().width

for (const width of [null, 300, 520])
  test(`the panel stays ${width === null ? "at its default width" : `${width}px wide`} when a thread opens, on every tab, and when it closes`, async () => {
    useUi.setState({ sidePanelWidth: width })
    onTestFinished(() => void useUi.setState({ sidePanelWidth: null }))
    await openPanel(worker.id, false, false)
    await expect.element(tab("Threads")).toBeVisible()
    const before = panelWidth()

    panels().openThread(chat.id, worker.id)
    await expect.element(composer()).toBeVisible()
    expect(panelWidth()).toBe(before)

    await openTab("Changes")
    for (const name of ["Context", /^Changes of/, "Threads"]) {
      await tab(name).click()
      await expect.element(tab(name)).toHaveAttribute("aria-selected", "true")
      expect(panelWidth()).toBe(before)
    }

    await tab("Threads").click()
    await expect.poll(openThreadId).toBeNull()
    await expect.element(composer()).not.toBeInTheDocument()
    expect(panelWidth()).toBe(before)
  })

const interrupted = () => calls.filter(({ method }) => method === "threads.interrupt").map(({ payload }) => payload)

for (const view of ["Changes", "Files"])
  test(`Stop acts on the open thread once the user selects its ${view} tab`, async () => {
    await openPanel(worker.id)
    await openTab(view)
    await tab("Context").click()
    panels().focusPane(null)

    await tab(new RegExp(`^${view} of`)).click()
    await run("turn.interrupt")
    await expect.poll(interrupted).toStrictEqual([{ threadId: worker.id }])

    panels().focusPane(null)
    await run("turn.interrupt")
    await expect.poll(interrupted).toStrictEqual([{ threadId: worker.id }, { threadId: chat.id }])
  })

const waitingMessage = async () => {
  await outbox.enqueue({
    machine: "studio",
    threadId: worker.id,
    text: "and the credit notes",
    attachments: [],
    files: [],
    workspace: null,
    steer: false,
    seen: null,
    reopen: false,
    access: undefined,
    stop: undefined,
  } as never)
  onTestFinished(async () => {
    for (const { id } of useOutbox.getState().messages) await outbox.take(id)
  })
}
const outboxStatuses = () => useOutbox.getState().messages.map(({ status }) => status)

for (const view of [null, "Changes", "Files"])
  test(`Stop holds the messages an idle thread has waiting for its machine, from ${view ?? "its own tab"}`, async () => {
    useThreads.getState().upsert({ ...worker, status: "idle" })
    await waitingMessage()
    await openPanel(worker.id)
    if (view !== null) await openTab(view)
    panels().focusPane(worker.id)
    await run("turn.interrupt")

    await expect.poll(outboxStatuses).toStrictEqual([expect.objectContaining({ type: "failed", reason: "stopped" })])
    expect(interrupted()).toStrictEqual([{ threadId: worker.id }])
  })

test("Stop works while the panel shows a sub-agent of the thread", async () => {
  await openPanel(worker.id)
  panels().showAgent("call-1")
  await expect.element(composer()).not.toBeInTheDocument()
  panels().focusPane(worker.id)
  await run("turn.interrupt")
  await expect.poll(interrupted).toStrictEqual([{ threadId: worker.id }])
})

test("Stop leaves the key alone when the focused thread has nothing to stop", async () => {
  await openPanel(other.id)
  const stop = commands.find(({ id }) => id === "turn.interrupt") as Command
  const applies = () => stop.applies?.({ threadId: panels().focusedThreadId, routeThreadId: chat.id } as CommandContext)

  panels().focusPane(other.id)
  expect(applies()).toBe(false)
  panels().focusPane(null)
  expect(applies()).toBe(true)
})

const sendDraft = async () => {
  onTestFinished(() => placing.resolve())
  await openPanel(draft.id)
  useDrafts.getState().setText(draft.id, "Fix login")
  await page.getByRole("button", { name: "Send", exact: true }).click()
  await expect.poll(() => calls.some(({ method }) => method === "threads.place")).toBe(true)
}

test("the panel follows a draft to its cloud thread and stays on the tab the user picked meanwhile", async () => {
  await sendDraft()
  await openTab("Files")
  placing.resolve()

  await expect.poll(openThreadId).toBe(placed.id)
  expect(selectProjectPanel(chat.id)(panels()).threadView).toBe("files")
})

test("a draft that reaches the cloud does not take the panel from another thread", async () => {
  await sendDraft()
  panels().openThread(chat.id, other.id)
  placing.resolve()

  await expect.poll(() => calls.some(({ method }) => method === "threads.send")).toBe(true)
  expect(openThreadId()).toBe(other.id)
})

test("the composer keeps its text, focus target and undo history between the thread and its changes", async () => {
  await openPanel(worker.id)
  await composer().click()
  await userEvent.keyboard("look at ")
  const input = composer().element()

  await openTab("Changes")
  await expect.element(tab(/^Changes of/)).toHaveAttribute("aria-selected", "true")
  await expect.element(composer()).toBeVisible()
  expect(composer().element()).toBe(input)

  await composer().click()
  await userEvent.keyboard("line 2")
  await tab("Threads").click()
  await expect.element(composer()).toHaveTextContent("look at line 2")
  expect(composer().element()).toBe(input)
})

test("Agents opens from + and closes again, while Threads and Context stay", async () => {
  await openPanel(worker.id)
  await expect.element(tab("Context")).toBeVisible()
  await expect.element(tab("Agents")).not.toBeInTheDocument()
  useProjectPanels.setState({
    panels: normalizePanels({
      [chat.id]: { threadId: worker.id, threadView: null, threadViews: [], views: ["agents", "artifacts"] },
    }),
  })

  await expect.element(tab("Artifacts")).toBeVisible()
  await tab("Agents").click()
  await userEvent.keyboard("{Delete}")
  await expect.element(tab("Agents")).not.toBeInTheDocument()
  await expect.element(tab("Artifacts")).toBeVisible()
})

test("the Agents shortcut opens the agents of the side that has the focus", async () => {
  await openPanel(worker.id)
  panels().focusPane(worker.id)
  await run("view.agents")
  await expect.element(tab("Agents of Migrate invoices")).toHaveAttribute("aria-selected", "true")

  panels().focusPane(null)
  await run("view.agents")
  await expect.element(tab("Agents").first()).toHaveAttribute("aria-selected", "true")
})

test("under Changes, an approval already on screen raises no toast, but a finished reply does", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true)
  onTestFinished(() => {
    vi.restoreAllMocks()
    toast.dismiss()
  })
  const settings = {
    completed: true,
    needsInput: true,
    failed: true,
    sound: false,
    dockBounce: false,
    mutedUntil: null,
  }
  const approval = { type: "approval_requested", request: { id: "a", title: "Edit .env", detail: "" } } as never
  await openPanel(worker.id)
  await openTab("Changes")
  await expect.element(tab(/^Changes of/)).toHaveAttribute("aria-selected", "true")

  notifyThreadEvent(worker.id, approval, settings)
  expect(toast.getToasts()).toHaveLength(0)
  notifyThreadEvent(worker.id, { type: "turn_completed" } as never, settings)
  await expect.poll(() => toast.getToasts()).toHaveLength(1)
})

test("a thread that comes back on its Changes tab loads its messages, so its composer shows", async () => {
  const loaded: Array<string> = []
  useMessages.setState(({ byThread: { [worker.id]: _worker, ...byThread } }) => ({
    byThread,
    load: async (threadId) => {
      loaded.push(threadId)
      useMessages.setState((state) => ({ byThread: { ...state.byThread, [threadId]: history } }))
    },
  }))
  panels().change(chat.id, () => ({ threadId: worker.id, threadView: "changes", threadViews: ["changes"], views: [] }))
  await openPanel(worker.id, false)
  expect(loaded).toContain(worker.id)
})

const failToLoad = async () => {
  const failed = { status: "error", message: "The machine did not answer" } as const
  let next: typeof failed | typeof history = failed
  useMessages.setState(({ byThread }) => ({
    byThread: { ...byThread, [worker.id]: failed },
    load: async (threadId) =>
      useMessages.setState((state) => ({
        byThread: { ...state.byThread, [threadId]: threadId === worker.id ? next : history },
      })),
  }))
  panels().change(chat.id, () => ({ threadId: worker.id, threadView: "changes", threadViews: ["changes"], views: [] }))
  await openPanel(worker.id, false, false)
  await expect.element(tab(/^Changes of/)).toHaveAttribute("aria-selected", "true")
  return () => {
    next = history
  }
}

test("under Changes, an approval raises a toast while the thread's history has not loaded", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true)
  onTestFinished(() => {
    vi.restoreAllMocks()
    toast.dismiss()
  })
  await failToLoad()
  notifyThreadEvent(
    worker.id,
    { type: "approval_requested", request: { id: "a", title: "Edit .env", detail: "" } } as never,
    { completed: true, needsInput: true, failed: true, sound: false, dockBounce: false, mutedUntil: null },
  )
  await expect.poll(() => toast.getToasts()).toHaveLength(1)
})

test("under Changes, a history that does not load says so, and Retry brings the message box", async () => {
  const recover = await failToLoad()
  const error = page.getByText("Could not load messages: The machine did not answer")
  await expect.element(error).toBeVisible()
  recover()
  await page.getByRole("button", { name: "Retry", exact: true }).click()
  await expect.element(composer()).toBeVisible()
  await expect.element(error).not.toBeInTheDocument()
})

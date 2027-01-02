import { RegistryContext } from "@effect/atom-react"
import { AtomRegistry } from "effect/reactivity"
import { toast } from "sonner"
import { beforeEach, expect, test, vi } from "vitest"
import { render } from "vitest-browser-react"
import type { QuestionRequest } from "../../shared/agent.ts"
import type { Project, Thread } from "../../shared/domain.ts"
import { clearShownThreads, setShownThreads } from "../lib/shownThreads.ts"
import { notifyThreadEvent } from "../lib/threadNotifications.ts"
import { useActivity } from "../stores/activity.ts"
import { useDrafts } from "../stores/drafts.ts"
import { useMessages } from "../stores/messages.ts"
import { useThreads } from "../stores/threads.ts"
import { useThreadWindows } from "../stores/threadWindows.ts"
import { useUi } from "../stores/ui.ts"
import { handleNotificationReply, useInboxCount } from "./DockBadge.tsx"
import { Toaster } from "./ui/sonner.tsx"

const threadId = "thread"
let pending: ReadonlyArray<QuestionRequest> = []
let busy = false
let answeredElsewhere = false
let closed: Array<unknown> = []
let opened: Array<unknown> = []
let mutations: Array<{ readonly method: string; readonly request: unknown }> = []

const inboxProject: Project = {
  id: "proj-inbox",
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

const inboxThread: Thread = {
  id: "thread-inbox",
  projectId: "proj-inbox",
  worktreeId: null,
  title: "Streaming thread",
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
  status: "running",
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

const transcript = () => ({
  messages: [],
  approvals: [],
  questions: pending,
  secretRequests: [],
  seq: 1,
  sequenceScope: "thread",
})

vi.stubGlobal("hinacode", {
  rpc: async (method: string, request: unknown) => {
    if (method === "projects.list") return { result: [inboxProject] }
    if (method === "threads.transcript") return { result: transcript() }
    if (method === "notifications.close") closed.push(request)
    if (method === "windows.openThread") opened.push(request)
    if (method !== "questions.respond" && method !== "threads.send") return { result: null }
    mutations.push({ method, request })
    if (method === "questions.respond" && answeredElsewhere) return { result: "stale" }
    if (method === "threads.send" && busy)
      return { error: { tag: "AgentError", message: "A turn is already running on this thread" } }
    return { result: null }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
})

const question = (id: string): QuestionRequest => ({
  id,
  threadId,
  provider: "claude",
  questions: [
    {
      id: `${id}-text`,
      header: "",
      question: `${id}?`,
      options: [],
      multiSelect: false,
      allowsText: true,
      secret: false,
    },
  ],
})

const toasts = () => toast.getHistory().map((entry) => ("title" in entry ? entry : null))

beforeEach(() => {
  pending = []
  busy = false
  answeredElsewhere = false
  mutations = []
  closed = []
  opened = []
  useDrafts.getState().discard(threadId)
  useMessages.getState().unload(threadId)
  vi.spyOn(document, "hasFocus").mockReturnValue(true)
})

test("a reply answers the question its notification showed", async () => {
  pending = [question("a"), question("b")]
  await handleNotificationReply(threadId, "yes", "a")
  expect(mutations).toEqual([
    { method: "questions.respond", request: { requestId: "a", answers: { "a-text": ["yes"] } } },
  ])
})

test("a reply to an answered question does not answer the next one and becomes the draft", async () => {
  pending = [question("b")]
  await useMessages.getState().load(threadId)
  await handleNotificationReply(threadId, "yes", "a")
  expect(mutations).toEqual([])
  expect(useDrafts.getState().byThreadId[threadId]?.text).toBe("yes")
})

test("a reply to a question answered between the check and the reply becomes the draft", async () => {
  pending = [question("a")]
  answeredElsewhere = true
  await handleNotificationReply(threadId, "yes", "a")
  expect(useDrafts.getState().byThreadId[threadId]?.text).toBe("yes")
})

test("a reply that was not sent leaves an existing draft alone and stays in a toast", async () => {
  useDrafts.getState().setText(threadId, "half written")
  await handleNotificationReply(threadId, "keep this answer", "a")
  expect(mutations).toEqual([])
  expect(useDrafts.getState().byThreadId[threadId]?.text).toBe("half written")
  expect(toasts().at(-1)).toMatchObject({ description: "keep this answer", duration: Infinity })
})

test("a reply to a finished turn does not answer a question asked since", async () => {
  pending = [question("b")]
  busy = true
  await useMessages.getState().load(threadId)
  await handleNotificationReply(threadId, "now run the tests", null)
  expect(mutations).toEqual([{ method: "threads.send", request: { threadId, prompt: "now run the tests" } }])
  expect(useDrafts.getState().byThreadId[threadId]?.text).toBe("now run the tests")
})

test("resolving a question takes down only its notification", () => {
  notifyThreadEvent(
    threadId,
    { type: "question_resolved", requestId: "a" },
    { completed: true, needsInput: true, failed: true, sound: false, dockBounce: false, mutedUntil: null },
  )
  expect(closed).toEqual([{ threadId, questionId: "a" }])
})

const clickToast = async () => {
  useThreads.getState().replaceAll([inboxThread])
  notifyThreadEvent(
    inboxThread.id,
    { type: "turn_failed", message: "Out of memory" },
    { completed: true, needsInput: true, failed: true, sound: false, dockBounce: false, mutedUntil: null },
  )
  const screen = await render(<Toaster />)
  await screen
    .getByRole("listitem")
    .filter({ hasText: "Out of memory" })
    .getByRole("button", { name: "Open", exact: true })
    .click()
  await screen.unmount()
}

test("Open on a toast focuses a thread that is on screen", async () => {
  setShownThreads({ page: "other", beside: inboxThread.id, floating: null, pageHasComposer: true })
  await clickToast()
  expect(useUi.getState().threadFocusRequest).toEqual({ threadId: inboxThread.id })
  clearShownThreads()
})

test("Open on a toast closes the side panel over the page", async () => {
  useUi.setState({ sidePanelExpanded: true, sidePanelOverlayOpen: true })
  await clickToast()
  expect(useUi.getState()).toMatchObject({ sidePanelExpanded: false, sidePanelOverlayOpen: false })
})

test("Open on a toast brings up the window the thread was moved to", async () => {
  useThreadWindows.setState({ threadIds: new Set([inboxThread.id]) })
  await clickToast()
  expect(opened).toEqual([{ threadId: inboxThread.id }])
  useThreadWindows.setState({ threadIds: new Set() })
})

test("useInboxCount does not re-render when useActivity updates on tool_call_started", async () => {
  useThreads.getState().replaceAll([inboxThread])
  const registry = AtomRegistry.make()
  let renders = 0

  function Probe() {
    renders++
    return <span data-inbox-count={useInboxCount()} />
  }

  const screen = await render(
    <RegistryContext.Provider value={registry}>
      <Probe />
    </RegistryContext.Provider>,
  )
  await expect.poll(() => document.querySelector("[data-inbox-count]")?.getAttribute("data-inbox-count")).toBe("0")

  const before = renders
  useActivity.getState().receive(inboxThread.id, {
    type: "tool_call_started",
    callId: "c1",
    name: "Read",
    input: { file_path: "a.ts" },
  })
  useActivity.getState().receive(inboxThread.id, {
    type: "tool_call_started",
    callId: "c2",
    name: "Edit",
    input: { file_path: "b.ts" },
  })
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  expect(renders).toBe(before)

  await screen.unmount()
  registry.dispose()
})

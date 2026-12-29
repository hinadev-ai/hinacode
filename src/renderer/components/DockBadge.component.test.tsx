import { toast } from "sonner"
import { beforeEach, expect, test, vi } from "vitest"
import type { QuestionRequest } from "../../shared/agent.ts"
import { useDrafts } from "../stores/drafts.ts"
import { useMessages } from "../stores/messages.ts"
import { notifyThreadEvent } from "../lib/threadNotifications.ts"
import { handleNotificationReply } from "./DockBadge.tsx"

const threadId = "thread"
let pending: ReadonlyArray<QuestionRequest> = []
let busy = false
let answeredElsewhere = false
let closed: Array<unknown> = []
let mutations: Array<{ readonly method: string; readonly request: unknown }> = []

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
    if (method === "threads.transcript") return { result: transcript() }
    if (method === "notifications.close") closed.push(request)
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

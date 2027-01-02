import { expect, test } from "@effect/vitest"
import type { Thread } from "../../shared/domain.ts"
import {
  selectAwakeThreads,
  selectOpenableThread,
  selectInboxThreads,
  selectPinnedThreads,
  selectSnoozedThreads,
  selectBotChat,
  selectProjectChat,
  selectProjectListThreads,
  selectThreadsStartedByBot,
  useThreads,
} from "./threads.ts"

const thread = (id: string, patch: Partial<Thread>): Thread => ({
  id,
  projectId: "p1",
  worktreeId: null,
  title: id,
  provider: "claude",
  model: "m",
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
  settledAt: null,
  turnEndedAt: null,
  snoozedUntil: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-10-14T00:00:00.000Z",
  updatedAt: "2026-10-14T00:00:00.000Z",
  ...patch,
})

const state = {
  byId: Object.fromEntries(
    [
      thread("old", { updatedAt: "2026-10-14T01:00:00.000Z", sortIndex: 0 }),
      thread("new", { projectId: "p2", updatedAt: "2026-10-14T03:00:00.000Z" }),
      thread("archived", { status: "archived", updatedAt: "2026-10-14T04:00:00.000Z" }),
      thread("pinnedLater", { pinnedAt: "2026-10-14T06:00:00.000Z", updatedAt: "2026-10-14T05:00:00.000Z" }),
      thread("pinnedFirst", { pinnedAt: "2026-10-14T02:00:00.000Z", sortIndex: 1 }),
      thread("archivedPinned", { status: "archived", pinnedAt: "2026-10-14T01:00:00.000Z" }),
      thread("wakesLater", { snoozedUntil: "2026-10-16T09:00:00.000Z" }),
      thread("wakesSoon", { snoozedUntil: "2026-10-15T09:00:00.000Z" }),
      thread("woke", { snoozedUntil: "2026-10-14T03:30:00.000Z", updatedAt: "2026-10-14T00:30:00.000Z" }),
      thread("pinnedSnoozed", { pinnedAt: "2026-10-14T07:00:00.000Z", snoozedUntil: "2026-10-16T09:00:00.000Z" }),
    ].map((item) => [item.id, item]),
  ),
}
const ids = (threads: ReadonlyArray<Thread>) => threads.map((item) => item.id)

const now = Date.parse("2026-10-14T12:00:00.000Z")

test("the inbox lists active threads of every project that are neither pinned nor snoozed, latest first", () => {
  expect(ids(selectInboxThreads(now)(state))).toStrictEqual(["woke", "new", "old"])
})

test("snoozed threads are listed apart, the first to wake on top", () => {
  expect(ids(selectSnoozedThreads(now)(state))).toStrictEqual(["wakesSoon", "wakesLater"])
})

test("a snoozed thread returns to the inbox when it wakes", () => {
  const later = Date.parse("2026-10-15T09:00:00.000Z")
  expect(ids(selectInboxThreads(later)(state))).toStrictEqual(["wakesSoon", "woke", "new", "old"])
})

test("pinned threads are listed in the order they were pinned, without archived ones", () => {
  expect(ids(selectPinnedThreads(state))).toStrictEqual(["pinnedFirst", "pinnedLater", "pinnedSnoozed"])
})

test("a project's list leaves out the pinned threads", () => {
  expect(ids(selectProjectListThreads("p1")(state))).toStrictEqual(["old", "wakesLater", "wakesSoon", "woke"])
})

test("a project's list leaves out settled threads, which the Inbox shelves", () => {
  const settled = {
    byId: { open: thread("open", {}), settled: thread("settled", { settledAt: "2026-10-14T05:00:00.000Z" }) },
  }
  expect(ids(selectProjectListThreads("p1")(settled))).toStrictEqual(["open"])
})

test("a project without a conversation uses its draft, which can be pinned", () => {
  const draft = thread("draft", { projectId: "bot", status: "draft", pinnedAt: "2026-10-14T01:00:00.000Z" })
  const chat = thread("chat", { projectId: "bot" })
  expect(selectProjectChat("bot")({ byId: {}, drafts: { draft } })).toBe(draft)
  expect(selectProjectChat("bot")({ byId: { chat }, drafts: { draft } })).toBe(chat)
  expect(selectProjectChat("bot")({ byId: {}, drafts: {} })).toBeUndefined()
})

test("a bot has one chat, and lists the threads it started elsewhere, latest first", () => {
  const byId = {
    chat: thread("chat", { projectId: "bot", updatedAt: "2026-10-14T01:00:00.000Z" }),
    archivedChat: thread("archivedChat", { projectId: "bot", status: "archived" }),
    worker: thread("worker", { createdBy: "thread:chat", updatedAt: "2026-10-14T01:00:00.000Z" }),
    workerOfArchived: thread("workerOfArchived", {
      createdBy: "thread:archivedChat",
      updatedAt: "2026-10-14T02:00:00.000Z",
    }),
    archivedWorker: thread("archivedWorker", { createdBy: "thread:chat", status: "archived" }),
    sidechatWorker: thread("sidechatWorker", {
      createdBy: "thread:sidechat",
      updatedAt: "2026-10-14T03:00:00.000Z",
    }),
    unrelated: thread("unrelated", {}),
  }
  const sidechats = { chat: thread("sidechat", { projectId: "bot", sideOf: "chat" }) }
  expect(selectBotChat("bot")({ byId })?.id).toBe("chat")
  expect(ids(selectThreadsStartedByBot("bot")({ byId, sidechats }))).toStrictEqual([
    "sidechatWorker",
    "workerOfArchived",
    "worker",
  ])
})

test("awake threads are the active ones not snoozed, pinned or not, which the Dock badge counts", () => {
  expect(ids(selectAwakeThreads(now)(state)).toSorted()).toStrictEqual([
    "new",
    "old",
    "pinnedFirst",
    "pinnedLater",
    "woke",
  ])
})

test("keeps side chats apart from the thread list and drops them with their parent", () => {
  const parent = thread("parent", {})
  const side = thread("side", { sideOf: "parent" })
  useThreads.getState().replaceAll([parent])
  useThreads.getState().upsert(side)
  expect(Object.keys(useThreads.getState().byId)).toStrictEqual(["parent"])
  expect(useThreads.getState().sidechats).toStrictEqual({ parent: side })

  useThreads.getState().remove("side")
  expect(useThreads.getState().sidechats).toStrictEqual({})
  useThreads.getState().upsert(side)
  useThreads.getState().remove("parent")
  expect(useThreads.getState()).toMatchObject({ byId: {}, sidechats: {} })
})

test("keeps drafts out of every thread list until their first send lists them", () => {
  const draft = thread("draft", { status: "draft" })
  useThreads.getState().replaceAll([thread("listed", {}), draft])
  expect(Object.keys(useThreads.getState().byId)).toStrictEqual(["listed"])
  expect(selectOpenableThread("draft")(useThreads.getState())).toBe(draft)

  const sent = { ...draft, status: "idle" as const }
  useThreads.getState().upsert(sent)
  expect(useThreads.getState().drafts).toStrictEqual({})
  expect(selectOpenableThread("draft")(useThreads.getState())).toBe(sent)

  useThreads.getState().upsert(draft)
  useThreads.getState().remove("draft")
  expect(useThreads.getState()).toMatchObject({ drafts: {}, byId: { listed: thread("listed", {}) } })
})

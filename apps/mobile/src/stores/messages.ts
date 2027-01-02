import { create } from "zustand"
import type { TranscriptPush } from "@shared/contract.ts"
import type { Message, MessagePart } from "@shared/domain.ts"
import { foldTranscript } from "@shared/foldEvent.ts"
import { foldPendingRequests, type PendingRequests } from "@shared/pendingRequests.ts"
import { isLeadTodoCall, isTodoTool } from "@shared/todos.ts"
import { call } from "@/lib/connection"
import { loaderFamily } from "@/lib/remote"

const STREAM_PUBLICATION_INTERVAL_MS = 100

type ReadyHistory = PendingRequests & {
  readonly status: "ready"
  readonly messages: readonly Message[]
  readonly messageIds: readonly string[]
  readonly byId: Readonly<Record<string, Message>>
  readonly todoVersion: number
  readonly hasEarlier: boolean
  readonly loadingEarlier: boolean
}

export type ThreadHistory =
  | { readonly status: "loading"; readonly pending: readonly TranscriptPush[] }
  | { readonly status: "error"; readonly message: string }
  | ReadyHistory

interface MessagesState {
  readonly byThread: Readonly<Record<string, ThreadHistory>>
  readonly watched: ReadonlySet<string>
  readonly refreshing: ReadonlySet<string>
  readonly watch: (threadId: string) => () => void
  readonly load: (threadId: string) => Promise<void>
  readonly loadEarlier: (threadId: string) => Promise<void>
  readonly reload: () => void
  readonly reset: () => void
  readonly receive: (push: TranscriptPush) => void
  readonly flush: (threadId: string) => void
}

const isEmptiedElsewhere = (messages: readonly Message[], pushes: readonly TranscriptPush[]) =>
  pushes.some(
    (push) => push.type === "transcript.truncated" && !messages.some((message) => message.id === push.beforeMessageId),
  )

export const useMessages = create<MessagesState>()((set, get) => {
  const pendingDeltas = new Map<
    string,
    { pushes: [TranscriptPush, ...TranscriptPush[]]; timer: ReturnType<typeof setTimeout> }
  >()
  const takePending = (threadId: string) => {
    const pending = pendingDeltas.get(threadId)
    if (pending === undefined) return []
    clearTimeout(pending.timer)
    pendingDeltas.delete(threadId)
    return pending.pushes
  }
  const currentLoadToken = new Map<string, object>()
  const pushesDuringReload = new Map<string, { pushes: TranscriptPush[] }>()
  const pushesDuringEarlier = new Map<string, { pushes: TranscriptPush[] }>()
  const screens = new Map<string, number>()
  const setHistory = (threadId: string, update: (history: ThreadHistory | undefined) => ThreadHistory | undefined) =>
    set((state) => {
      const history = state.byThread[threadId]
      const next = update(history)
      return next === undefined || next === history ? state : { byThread: { ...state.byThread, [threadId]: next } }
    })

  const setRefreshing = (threadId: string, active: boolean) =>
    set((state) => {
      if (state.refreshing.has(threadId) === active) return state
      const refreshing = new Set(state.refreshing)
      if (active) refreshing.add(threadId)
      else refreshing.delete(threadId)
      return { refreshing }
    })

  const rereadIfEmptied = (threadId: string, messages: readonly Message[], pushes: readonly TranscriptPush[]) => {
    const history = get().byThread[threadId]
    if (history !== undefined && isEmptiedElsewhere(messages, pushes)) refresh(threadId, history)
  }

  const refresh = (threadId: string, history: ThreadHistory) => {
    if (history.status !== "ready") {
      void get().load(threadId)
      return
    }
    const reload = { pushes: [] as TranscriptPush[] }
    pushesDuringReload.set(threadId, reload)
    setRefreshing(threadId, true)
    readPage(threadId).then(
      ({ seq, messages, hasEarlier = false, approvals, questions, secretRequests }) => {
        if (pushesDuringReload.get(threadId) !== reload) return
        pushesDuringReload.delete(threadId)
        pushesDuringEarlier.delete(threadId)
        takePending(threadId)
        set((state) => {
          const current = state.byThread[threadId]
          const next =
            current?.status === "ready"
              ? (() => {
                  const settledPage = withSettledEarlier(current, { messages, hasEarlier })
                  return reload.pushes
                    .filter((push) => push.seq > seq)
                    .reduce<ReadyHistory>(applyPush, {
                      ...current,
                      ...settledPage,
                      messageIds: sameMessageIds(current.messageIds, settledPage.messages)
                        ? current.messageIds
                        : buildMessageIds(settledPage.messages),
                      byId: buildById(settledPage.messages),
                      todoVersion: current.todoVersion + 1,
                      loadingEarlier: false,
                      approvals,
                      questions,
                      secretRequests,
                    })
                })()
              : current
          const refreshing = new Set(state.refreshing)
          refreshing.delete(threadId)
          return {
            refreshing,
            byThread: next === undefined || next === current ? state.byThread : { ...state.byThread, [threadId]: next },
          }
        })
        rereadIfEmptied(
          threadId,
          messages,
          reload.pushes.filter((push) => push.seq > seq),
        )
      },
      () => {
        if (pushesDuringReload.get(threadId) === reload) {
          pushesDuringReload.delete(threadId)
          setRefreshing(threadId, false)
        }
      },
    )
  }

  return {
    byThread: {},

    load: async (threadId) => {
      const current = get().byThread[threadId]
      if (current?.status === "ready" || (current?.status === "loading" && currentLoadToken.has(threadId))) return
      setHistory(threadId, () => ({ status: "loading", pending: [] }))
      const load = {}
      currentLoadToken.set(threadId, load)
      const settleIfStillCurrent = (update: (pending: readonly TranscriptPush[]) => ThreadHistory) => {
        if (currentLoadToken.get(threadId) !== load) return
        currentLoadToken.delete(threadId)
        setHistory(threadId, (history) => (history?.status === "loading" ? update(history.pending) : history))
      }
      try {
        const { seq, messages, hasEarlier = false, approvals, questions, secretRequests } = await readPage(threadId)
        const arrived: TranscriptPush[] = []
        settleIfStillCurrent((pending) => {
          arrived.push(...pending.filter((push) => push.seq > seq))
          return arrived.reduce<ReadyHistory>(applyPush, {
              status: "ready",
              messages,
              messageIds: buildMessageIds(messages),
              byId: buildById(messages),
              todoVersion: 0,
              hasEarlier,
              loadingEarlier: false,
              approvals,
              questions,
              secretRequests,
            })
        })
        rereadIfEmptied(threadId, messages, arrived)
      } catch (cause) {
        settleIfStillCurrent(() => ({ status: "error", message: cause instanceof Error ? cause.message : String(cause) }))
      }
    },

    reload: () => {
      for (const [threadId, history] of Object.entries(get().byThread))
        if (get().watched.has(threadId)) {
          currentLoadToken.delete(threadId)
          refresh(threadId, history)
        }
    },

    watched: new Set(),
    refreshing: new Set(),

    watch: (threadId) => {
      const count = screens.get(threadId) ?? 0
      screens.set(threadId, count + 1)
      if (count === 0) {
        set((state) => ({ watched: new Set([...state.watched, threadId]) }))
        const history = get().byThread[threadId]
        if (history !== undefined) refresh(threadId, history)
      }
      let left = false
      return () => {
        if (left) return
        left = true
        const remaining = (screens.get(threadId) ?? 1) - 1
        if (remaining > 0) return void screens.set(threadId, remaining)
        screens.delete(threadId)
        currentLoadToken.delete(threadId)
        set((state) => ({ watched: new Set([...state.watched].filter((id) => id !== threadId)) }))
      }
    },

    loadEarlier: async (threadId) => {
      const history = get().byThread[threadId]
      if (history?.status !== "ready" || !history.hasEarlier || history.loadingEarlier) return
      const before = history.messages[0]?.id
      if (before === undefined) return
      const request = { pushes: [] as TranscriptPush[] }
      pushesDuringEarlier.set(threadId, request)
      const finishIfCurrent = () => {
        if (pushesDuringEarlier.get(threadId) !== request) return false
        pushesDuringEarlier.delete(threadId)
        return true
      }
      const settle = (update: (history: ReadyHistory) => ReadyHistory) =>
        setHistory(threadId, (current) =>
          current?.status === "ready" ? update({ ...current, loadingEarlier: false }) : current,
        )
      setHistory(threadId, (current) => (current?.status === "ready" ? { ...current, loadingEarlier: true } : current))
      try {
        const page = await call("threads.transcript", { threadId, compact: true, page: { before } })
        if (!finishIfCurrent()) return
        const live = takePending(threadId)
        settle((current) => {
          const latest = live.reduce(applyPush, current)
          if (latest.messages[0]?.id !== before) return latest
          // oxlint-disable-next-line hinacode/no-comments
          // Folded over the whole transcript so each push finds its message as it did live, but only the page keeps the result: the newer messages already show it, including the ones pushes created.
          const replayed = request.pushes
            .filter((push) => push.seq > page.seq && push.type !== "message.created")
            .reduce(applyPush, { ...latest, messages: [...page.messages, ...latest.messages] })
          const merged = [...replayed.messages.slice(0, page.messages.length), ...latest.messages]
          return {
            ...latest,
            messages: merged,
            messageIds: sameMessageIds(latest.messageIds, merged) ? latest.messageIds : buildMessageIds(merged),
            byId: buildById(merged),
            todoVersion: latest.todoVersion + 1,
            hasEarlier: page.hasEarlier ?? false,
          }
        })
      } catch {
        if (finishIfCurrent()) settle((current) => current)
      }
    },

    reset: () => {
      for (const threadId of Array.from(pendingDeltas.keys())) takePending(threadId)
      currentLoadToken.clear()
      pushesDuringReload.clear()
      pushesDuringEarlier.clear()
      set({ byThread: {}, refreshing: new Set() })
    },

    receive: (push) => {
      const threadId = pushThreadId(push)
      pushesDuringReload.get(threadId)?.pushes.push(push)
      pushesDuringEarlier.get(threadId)?.pushes.push(push)
      const type = deltaType(push)
      const pending = pendingDeltas.get(threadId)
      const current = get().byThread[threadId]
      if (current?.status === "ready" && type !== undefined) {
        if (pending !== undefined && deltaType(pending.pushes[0]) === type) {
          pending.pushes.push(push)
          return
        }
        if (pending === undefined) {
          const timer = setTimeout(() => {
            const pushes = takePending(threadId)
            setHistory(threadId, (history) =>
              history?.status === "ready" ? pushes.reduce(applyPush, history) : history,
            )
          }, STREAM_PUBLICATION_INTERVAL_MS)
          pendingDeltas.set(threadId, { pushes: [push], timer })
          return
        }
      }
      if (
        push.type === "transcript.truncated" &&
        current?.status === "ready" &&
        current.byId[push.beforeMessageId] === undefined
      ) {
        takePending(threadId)
        return refresh(threadId, current)
      }
      const pushes = takePending(threadId)
      setHistory(threadId, (history) => {
        switch (history?.status) {
          case "loading":
            return { ...history, pending: [...history.pending, push] }
          case "ready":
            return applyPush(pushes.reduce(applyPush, history), push)
          default:
            return history
        }
      })
    },

    flush: (threadId) => {
      const pushes = takePending(threadId)
      if (pushes.length === 0) return
      setHistory(threadId, (history) => (history?.status === "ready" ? pushes.reduce(applyPush, history) : history))
    },
  }
})

const runs = (part: MessagePart) =>
  (part.type === "tool_call" && part.status === "running") ||
  (part.type === "compaction" && part.compaction.status === "running")

const settled = (message: Message) => message.completedAt !== null && !message.parts.some(runs)

// oxlint-disable-next-line hinacode/no-comments
// A thread off screen or offline misses pushes, so only the loaded messages that can no longer change stay in front of the newest page.
function withSettledEarlier(current: ReadyHistory, newest: { messages: readonly Message[]; hasEarlier: boolean }) {
  const end = current.messages.findIndex((message) => message.id === newest.messages[0]?.id)
  let start = end
  while (start > 0 && settled(current.messages[start - 1]!)) start--
  if (start === end) return newest
  return {
    messages: [...current.messages.slice(start, end), ...newest.messages],
    hasEarlier: start > 0 || current.hasEarlier,
  }
}

const readPage = (threadId: string) => call("threads.transcript", { threadId, compact: true, page: {} })

export const loadHistoryAtom = loaderFamily(async (threadId: string) => {
  if (useMessages.getState().byThread[threadId] === undefined) await useMessages.getState().load(threadId)
})

export const isTranscriptPush = (event: { readonly type: string }): event is TranscriptPush =>
  event.type === "thread.event" ||
  event.type === "message.created" ||
  event.type === "message.updated" ||
  event.type === "transcript.truncated"

const pushThreadId = (push: TranscriptPush) =>
  push.type === "thread.event" || push.type === "transcript.truncated" ? push.threadId : push.message.threadId
const deltaType = (push: TranscriptPush) =>
  push.type === "thread.event" && (push.event.type === "text_delta" || push.event.type === "reasoning_delta")
    ? push.event.type
    : undefined

function buildMessageIds(messages: readonly Message[]): readonly string[] {
  const ids: string[] = []
  for (let i = messages.length - 1; i >= 0; i--) ids.push(messages[i]!.id)
  return ids
}

function buildById(messages: readonly Message[]): Record<string, Message> {
  const map: Record<string, Message> = {}
  for (const message of messages) map[message.id] = message
  return map
}

function sameMessageIds(ids: readonly string[], messages: readonly Message[]): boolean {
  if (ids.length !== messages.length) return false
  for (let i = 0; i < messages.length; i++) {
    if (ids[i] !== messages[messages.length - 1 - i]!.id) return false
  }
  return true
}

function updateChangedById(
  prevById: Readonly<Record<string, Message>>,
  prevMessages: readonly Message[],
  nextMessages: readonly Message[],
): Readonly<Record<string, Message>> {
  let nextById: Record<string, Message> | undefined
  for (let i = 0; i < nextMessages.length; i++) {
    const message = nextMessages[i]!
    if (message !== prevMessages[i]) {
      nextById ??= { ...prevById }
      nextById[message.id] = message
    }
  }
  return nextById ?? prevById
}

function hasTodoCallId(messages: readonly Message[], callId: string): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.role !== "assistant") continue
    for (const part of message.parts) {
      if (isLeadTodoCall(part) && part.callId === callId) return true
    }
  }
  return false
}

function applyPush(history: ReadyHistory, push: TranscriptPush): ReadyHistory {
  switch (push.type) {
    case "message.created": {
      const affectsTodos =
        push.message.role === "user" || push.message.parts.some(isLeadTodoCall)
      return {
        ...history,
        messages: [...history.messages, push.message],
        messageIds: [push.message.id, ...history.messageIds],
        byId: { ...history.byId, [push.message.id]: push.message },
        todoVersion: affectsTodos ? history.todoVersion + 1 : history.todoVersion,
      }
    }
    case "message.updated": {
      const index = history.messages.findIndex((existing) => existing.id === push.message.id)
      if (index === -1) return history
      const affectsTodos =
        push.message.parts.some(isLeadTodoCall) || history.messages[index]!.parts.some(isLeadTodoCall)
      return {
        ...history,
        messages: history.messages.map((existing, i) => (i === index ? push.message : existing)),
        byId: { ...history.byId, [push.message.id]: push.message },
        todoVersion: affectsTodos ? history.todoVersion + 1 : history.todoVersion,
      }
    }
    case "transcript.truncated": {
      const index = history.messages.findIndex((existing) => existing.id === push.beforeMessageId)
      if (index === -1) return history
      const messages = history.messages.slice(0, index)
      return {
        ...history,
        messages,
        messageIds: buildMessageIds(messages),
        byId: buildById(messages),
        approvals: [],
        questions: [],
        secretRequests: [],
        todoVersion: history.todoVersion + 1,
      }
    }
    case "thread.event": {
      const requests = foldPendingRequests(history, push.event)
      const messages = foldTranscript(history.messages, push.event, new Date().toISOString())
      if (messages === requests.messages) return requests
      const affectsTodos =
        (push.event.type === "tool_call_started" &&
          push.event.parentCallId === undefined &&
          isTodoTool(push.event.name)) ||
        (push.event.type === "tool_call_finished" && hasTodoCallId(messages, push.event.callId))
      return {
        ...requests,
        messages,
        byId: updateChangedById(history.byId, history.messages, messages),
        todoVersion: affectsTodos ? history.todoVersion + 1 : history.todoVersion,
      }
    }
  }
}

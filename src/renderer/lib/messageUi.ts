import { TOO_LARGE, type UiEvent, type UiPayload, type UiView } from "@hinacode/message-ui"
import { createContext, useSyncExternalStore } from "react"
import { errorMessage } from "./errorMessage.ts"
import type {
  MessageUiAction,
  MessageUiAnswer,
  MessageUiProgram,
  MessageUiRequest,
  MessageUiResponse,
} from "./messageUi.worker.ts"
import { callPromise } from "./rpc.ts"

export interface MessageUiScopeValue {
  readonly part: string
  readonly threadId: string
}

export const MessageUiScope = createContext<MessageUiScopeValue | null>(null)

export interface ProposedReply {
  readonly id: number
  readonly text: string
  readonly sending: boolean
  readonly error: string | null
}

export interface MessageUiSnapshot {
  readonly view: UiView
  readonly error: string | null
  readonly acked: number
  readonly reply: ProposedReply | null
  readonly finished: boolean
}

interface Job {
  readonly key: string
  readonly action: MessageUiAction | null
}

const ANSWER_MS = 3_000
const GRACE_MS = 300
const BOOT_MS = 10_000
const MAX_PART_SIZE = 12_000
const NOTHING: UiView = { elements: [], issues: [], size: 0 }
const EMPTY: MessageUiSnapshot = { view: NOTHING, error: null, acked: 0, reply: null, finished: false }

const snapshots = new Map<string, MessageUiSnapshot>()
const listeners = new Map<string, Set<() => void>>()
const unseenReplies = new Set<string>()
const programs = new Map<string, MessageUiProgram>()
const applied = new Map<string, MessageUiProgram>()
const saved = new Map<string, string>()
const stopped = new Set<string>()
const rolledBack = new Set<string>()
const jobs: Array<Job> = []
let running: (Job & { readonly program: MessageUiProgram }) | null = null
let worker: Worker | undefined
let ready = false
let watchdog: ReturnType<typeof setTimeout> | undefined
let lastSeq = 0

const change = (key: string, next: Partial<MessageUiSnapshot>) => {
  snapshots.set(key, { ...(snapshots.get(key) ?? EMPTY), ...next })
  for (const listener of listeners.get(key) ?? []) listener()
}

const partOf = (key: string) => key.slice(0, key.lastIndexOf(":"))

const fitsPart = (key: string, size: number) => {
  let total = size
  for (const [other, { view }] of snapshots) if (other !== key && partOf(other) === partOf(key)) total += view.size
  return total <= MAX_PART_SIZE
}

const receive = ({ state, saved: next }: MessageUiAnswer) => {
  if (running === null) return
  const { key, action, program } = running
  running = null
  clearTimeout(watchdog)
  const fits = fitsPart(key, state.view.size)
  if (action !== null && !fits) {
    rolledBack.add(key)
    change(key, { error: TOO_LARGE, acked: action.seq })
    return
  }
  if (next === null) saved.delete(key)
  else saved.set(key, next)
  const { view, error } = fits ? state : { view: NOTHING, error: TOO_LARGE }
  if (action === null) {
    applied.set(key, program)
    change(key, { view, error, finished: program.complete })
    return
  }
  const text = state.reply ?? null
  if (text !== null) unseenReplies.add(key)
  change(key, {
    view,
    error,
    acked: action.seq,
    ...(text === null ? {} : { reply: { id: action.seq, text, sending: false, error: null } }),
  })
}

const endWorker = () => {
  clearTimeout(watchdog)
  worker?.terminate()
  worker = undefined
  ready = false
  running = null
}

const fail = (keys: ReadonlySet<string>, error: string) => {
  jobs.splice(0, jobs.length, ...jobs.filter(({ key }) => !keys.has(key)))
  for (const key of keys) {
    applied.delete(key)
    change(key, { view: NOTHING, error, acked: lastSeq, reply: null, finished: true })
  }
}

const stopRunning = (error: string) => {
  const culprit = running?.key
  endWorker()
  if (culprit !== undefined) {
    stopped.add(culprit)
    saved.delete(culprit)
    fail(new Set([culprit]), error)
  }
  next()
}

const watch = () => {
  watchdog = setTimeout(() => {
    watchdog = setTimeout(() => stopRunning("The interface stopped answering, so it was closed."), GRACE_MS)
  }, ANSWER_MS)
}

const failWaiting = (error: string) => {
  endWorker()
  fail(new Set(jobs.map(({ key }) => key)), error)
}

const startWorker = () => {
  watchdog = setTimeout(() => failWaiting("The sandbox could not start."), BOOT_MS)
  const started = new Worker(new URL("./messageUi.worker.ts", import.meta.url), { type: "module" })
  started.addEventListener("message", ({ data }: MessageEvent<MessageUiResponse>) => {
    if (worker !== started) return
    if (data === "ready") {
      clearTimeout(watchdog)
      ready = true
    } else receive(data)
    next()
  })
  started.addEventListener("error", (event) => {
    if (worker !== started) return
    const error = event.message || "The sandbox could not start."
    if (running !== null) return stopRunning(error)
    failWaiting(error)
  })
  return started
}

function next() {
  const [job] = jobs
  if (job === undefined || running !== null) return
  worker ??= startWorker()
  if (!ready) return
  jobs.shift()
  const program = programs.get(job.key)
  if (program === undefined) return next()
  running = { ...job, program }
  const request: MessageUiRequest = {
    ...job,
    program,
    saved: saved.get(job.key) ?? null,
    reopen: rolledBack.delete(job.key),
  }
  watch()
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  worker.postMessage(request)
}

export const updateMessageUi = (key: string, source: string, complete: boolean) => {
  if (!snapshots.has(key)) snapshots.set(key, EMPTY)
  if (stopped.has(key)) return
  programs.set(key, { source, complete })
  const last = applied.get(key)
  if (last?.source === source && last.complete === complete) return
  if (!jobs.some((job) => job.key === key && job.action === null)) jobs.push({ key, action: null })
  next()
}

export const dispatchMessageUi = (key: string, id: string, event: UiEvent, payload: UiPayload) => {
  const seq = ++lastSeq
  if (stopped.has(key)) return seq
  jobs.push({ key, action: { seq, id, event, payload } })
  next()
  return seq
}

export const takeUnseenReply = (key: string) => unseenReplies.delete(key)

export const dismissReply = (key: string, id: number) => {
  if (snapshots.get(key)?.reply?.id === id) change(key, { reply: null })
}

export const sendReply = async (key: string, threadId: string) => {
  const reply = snapshots.get(key)?.reply ?? null
  if (reply === null || reply.sending) return
  const settle = (next: ProposedReply | null) => {
    if (snapshots.get(key)?.reply?.id === reply.id) change(key, { reply: next })
  }
  settle({ ...reply, sending: true, error: null })
  try {
    await callPromise("threads.steer", { threadId, text: reply.text })
    settle(null)
  } catch (cause) {
    settle({ ...reply, error: errorMessage(cause) })
  }
}

export const useMessageUi = (key: string) =>
  useSyncExternalStore(
    (listener) => {
      const own = listeners.get(key) ?? new Set()
      listeners.set(key, own.add(listener))
      return () => {
        own.delete(listener)
        if (own.size === 0) listeners.delete(key)
      }
    },
    () => snapshots.get(key) ?? EMPTY,
  )

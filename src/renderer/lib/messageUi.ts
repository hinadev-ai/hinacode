import type { UiEvent, UiPayload, UiView } from "@hinacode/message-ui"
import { createContext, useSyncExternalStore } from "react"
import type { MessageUiRequest, MessageUiResponse } from "./messageUi.worker.ts"

export interface MessageUiScopeValue {
  readonly part: string
  readonly threadId: string
}

export const MessageUiScope = createContext<MessageUiScopeValue | null>(null)

export interface MessageUiSnapshot {
  readonly view: UiView
  readonly error: string | null
  readonly acked: number
  readonly reply: string | null
  readonly finished: boolean
}

const EMPTY: MessageUiSnapshot = {
  view: { elements: [], issues: [] },
  error: null,
  acked: 0,
  reply: null,
  finished: false,
}

const snapshots = new Map<string, MessageUiSnapshot>()
const listeners = new Map<string, Set<() => void>>()
const unseenReplies = new Set<string>()
let worker: Worker | undefined
let lastSeq = 0

const change = (key: string, next: Partial<MessageUiSnapshot>) => {
  snapshots.set(key, { ...(snapshots.get(key) ?? EMPTY), ...next })
  for (const listener of listeners.get(key) ?? []) listener()
}

const receive = ({ data }: MessageEvent<MessageUiResponse>) => {
  const { view, error } = data.state
  if (data.kind === "updated") change(data.key, { view, error, finished: data.complete })
  else {
    if (data.state.reply !== null) unseenReplies.add(data.key)
    change(data.key, {
      view,
      error,
      acked: data.seq,
      ...(data.state.reply === null ? {} : { reply: data.state.reply }),
    })
  }
}

const send = (request: MessageUiRequest) => {
  if (worker === undefined) {
    const started = new Worker(new URL("./messageUi.worker.ts", import.meta.url), { type: "module" })
    started.addEventListener("message", receive)
    started.addEventListener("error", (event) => {
      started.terminate()
      if (worker === started) worker = undefined
      for (const key of snapshots.keys())
        change(key, { error: event.message || "The sandbox could not start.", acked: lastSeq })
    })
    worker = started
  }
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  worker.postMessage(request)
}

export const updateMessageUi = (key: string, source: string, complete: boolean) => {
  if (!snapshots.has(key)) snapshots.set(key, EMPTY)
  send({ kind: "update", key, source, complete })
}

export const dispatchMessageUi = (key: string, id: string, event: UiEvent, payload: UiPayload) => {
  const seq = ++lastSeq
  send({ kind: "dispatch", key, seq, id, event, payload })
  return seq
}

export const takeUnseenReply = (key: string) => unseenReplies.delete(key)

export const dismissReply = (key: string) => change(key, { reply: null })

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

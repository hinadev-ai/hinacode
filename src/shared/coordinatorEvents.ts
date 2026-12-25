import { isPeerMessageId, parsePeerMessage, type PeerMessage, peerMessageSnippet } from "./peerMessage.ts"
import type { RowState } from "./threadStatus.ts"

const stopOfWords = {
  "ended its turn": "finished",
  "waits for an approval or an answer": "waiting",
  "hit its usage limit": "limited",
  failed: "failed",
  "was interrupted by a restart": "interrupted",
} as const

export type WorkerStop = (typeof stopOfWords)[keyof typeof stopOfWords]

const stopStates: Record<WorkerStop, RowState> = {
  finished: "idle",
  waiting: "awaiting_approval",
  limited: "limited",
  failed: "unseen_failed",
  interrupted: "interrupted",
}

export const workerStopState = (stop: WorkerStop | null) => (stop === null ? "idle" : stopStates[stop])

export interface WorkerEvent {
  readonly threadId: string
  readonly title: string
  readonly machine: string | null
  readonly stop: WorkerStop | null
  readonly words: string
}

export type CoordinatorEvent =
  | { readonly kind: "workers"; readonly workers: ReadonlyArray<WorkerEvent> }
  | { readonly kind: "peer"; readonly peer: PeerMessage }

export const isWorkerReportId = (messageId: string) => messageId.startsWith("bot-worker-")

const WORKER_LINE = /^\[HinaCode\] @thread:(\S+) ("(?:[^"\\]|\\.)*")(?: \(on (.+?)\))? ([^()]+)\.$/

const isKnown = (words: string): words is keyof typeof stopOfWords => Object.hasOwn(stopOfWords, words)

function parseWorkerLine(line: string): WorkerEvent | null {
  const [, threadId, title, machine = null, words] = WORKER_LINE.exec(line) ?? []
  if (threadId === undefined || title === undefined || words === undefined) return null
  return {
    threadId,
    title: String(JSON.parse(title)),
    machine,
    stop: isKnown(words) ? stopOfWords[words] : null,
    words,
  }
}

export function parseCoordinatorEvent(messageId: string, text: string): CoordinatorEvent | null {
  const trimmed = text.trim()
  if (isWorkerReportId(messageId)) {
    const lines = trimmed.split("\n")
    const workers = lines.flatMap((line) => parseWorkerLine(line) ?? [])
    return workers.length === lines.length ? { kind: "workers", workers } : null
  }
  if (!isPeerMessageId(messageId)) return null
  const peer = parsePeerMessage(trimmed)
  return peer === null ? null : { kind: "peer", peer }
}

const CUT_NOTICE_START = /^(…?)\[?[^\s"]*(?: @thread:[\w-]+)? "/
const NOTICE_TITLE_END = /(?<!\\)"(?= (?:\(on |ended |waits |hit |was |failed\.))/

export function coordinatorSnippet(messageId: string, snippet: string): string {
  if (isWorkerReportId(messageId))
    return snippet.replace(CUT_NOTICE_START, "$1").replace(NOTICE_TITLE_END, "").replace(/\\"/g, '"')
  return isPeerMessageId(messageId) ? peerMessageSnippet(snippet) : snippet
}

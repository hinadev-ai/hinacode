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

export const latestReports = (events: ReadonlyArray<WorkerEvent>): ReadonlyArray<WorkerEvent> => [
  ...new Map(events.map((event) => [event.threadId, event])).values(),
]

const UNFINISHED_STOPS = ["waiting", "failed", "interrupted", "limited"] as const satisfies ReadonlyArray<WorkerStop>

export const unfinishedStops = (events: ReadonlyArray<WorkerEvent>) =>
  UNFINISHED_STOPS.map((stop) => ({ stop, count: events.filter((event) => event.stop === stop).length })).filter(
    ({ count }) => count > 0,
  )

export type CoordinatorEvent =
  | { readonly kind: "workers"; readonly workers: ReadonlyArray<WorkerEvent> }
  | { readonly kind: "peer"; readonly peer: PeerMessage }

export const isWorkerReportId = (messageId: string) => messageId.startsWith("bot-worker-")

const WORKER_LINE = /^\[HinaCode\] @thread:(\S+) ("(?:[^"\\]|\\.)*")(?: \(on (.+?)\))? ([^()]+)\.$/

const isKnown = (words: string): words is keyof typeof stopOfWords => Object.hasOwn(stopOfWords, words)

const readTitle = (quoted: string) => {
  try {
    return String(JSON.parse(quoted))
  } catch {
    return null
  }
}

function parseWorkerLine(line: string): WorkerEvent | null {
  const [, threadId, quoted, machine = null, words] = WORKER_LINE.exec(line) ?? []
  if (threadId === undefined || quoted === undefined || words === undefined) return null
  const title = readTitle(quoted)
  if (title === null) return null
  return {
    threadId,
    title,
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

const NOTICE_START = "[HinaCode] @thread:"
const WHOLE_PREFIX = /\[HinaCode\] @thread:[\w-]+ "/g
const PREFIX_WITHOUT_START = /^…(?:[^\s"]*(?: @thread:[\w-]+)? )?"(?! )/
const PREFIX_WITHOUT_END = /\s*\[HinaCode\] @thread:[\w-]* ?…$/
const TITLE_QUOTE = /(?<!\\)"/g

const withoutCutPrefix = (snippet: string) => {
  const text = snippet.replace(PREFIX_WITHOUT_END, "…")
  for (let length = NOTICE_START.length; length > 0; length--) {
    const cut = `${NOTICE_START.slice(0, length)}…`
    if (text.endsWith(cut)) return `${text.slice(0, -cut.length).trimEnd()}…`
  }
  return text
}

const workerSnippet = (snippet: string) =>
  withoutCutPrefix(snippet)
    .replace(WHOLE_PREFIX, "")
    .replace(PREFIX_WITHOUT_START, "…")
    .replace(TITLE_QUOTE, "")
    .replace(/\\"/g, '"')

export function coordinatorSnippet(messageId: string, snippet: string): string | null {
  if (isWorkerReportId(messageId)) return workerSnippet(snippet)
  return isPeerMessageId(messageId) ? peerMessageSnippet(snippet) : snippet
}

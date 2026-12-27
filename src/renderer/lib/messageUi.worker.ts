import {
  createSession,
  type UiEvent,
  type UiPayload,
  type UiReaction,
  type UiSession,
  type UiState,
} from "@hinacode/message-ui"

export type MessageUiRequest =
  | { readonly kind: "update"; readonly key: string; readonly source: string; readonly complete: boolean }
  | {
      readonly kind: "dispatch"
      readonly key: string
      readonly seq: number
      readonly id: string
      readonly event: UiEvent
      readonly payload: UiPayload
    }

export type MessageUiResponse =
  | { readonly kind: "updated"; readonly key: string; readonly complete: boolean; readonly state: UiState }
  | { readonly kind: "reacted"; readonly key: string; readonly seq: number; readonly state: UiReaction }

interface Program {
  readonly source: string
  readonly complete: boolean
}

const MAX_OPEN = 8
const MAX_REMEMBERED = 200
const sessions = new Map<string, UiSession>()
const programs = new Map<string, Program>()
const remembered = new Map<string, string>()

const close = (key: string, session: UiSession) => {
  sessions.delete(key)
  try {
    remembered.delete(key)
    remembered.set(key, session.snapshot())
  } catch {
    remembered.delete(key)
  }
  session.dispose()
  const [oldest] = remembered.keys()
  if (remembered.size > MAX_REMEMBERED && oldest !== undefined) {
    remembered.delete(oldest)
    programs.delete(oldest)
  }
}

const sessionFor = async (key: string) => {
  const open = sessions.get(key)
  if (open !== undefined) {
    sessions.delete(key)
    sessions.set(key, open)
    return open
  }
  const state = remembered.get(key)
  const session = await createSession(state === undefined ? {} : { state })
  const program = programs.get(key)
  if (program !== undefined) session.update(program.source, program)
  sessions.set(key, session)
  const [oldest] = sessions
  if (sessions.size > MAX_OPEN && oldest !== undefined) close(...oldest)
  return session
}

const handle = async (request: MessageUiRequest): Promise<MessageUiResponse> => {
  const { key } = request
  const session = await sessionFor(key)
  if (request.kind === "update") {
    programs.set(key, request)
    return { kind: "updated", key, complete: request.complete, state: session.update(request.source, request) }
  }
  return {
    kind: "reacted",
    key,
    seq: request.seq,
    state: session.dispatch(request.id, request.event, request.payload),
  }
}

const failed = (request: MessageUiRequest, error: unknown): MessageUiResponse => {
  const state = {
    view: { elements: [], issues: [] },
    error: error instanceof Error ? error.message : String(error),
    reply: null,
  }
  return request.kind === "update"
    ? { kind: "updated", key: request.key, complete: request.complete, state }
    : { kind: "reacted", key: request.key, seq: request.seq, state }
}

const waiting = new Map<string, MessageUiRequest>()
const newMessagesFirst = () => new Promise((resolve) => setTimeout(resolve))

let queue = Promise.resolve()
addEventListener("message", ({ data }: MessageEvent<MessageUiRequest>) => {
  if (data.kind === "update") {
    const queued = waiting.has(data.key)
    waiting.set(data.key, data)
    if (queued) return
  }
  queue = queue.then(async () => {
    await newMessagesFirst()
    const request = data.kind === "update" ? (waiting.get(data.key) ?? data) : data
    if (data.kind === "update") waiting.delete(data.key)
    const response = await handle(request).catch((error: unknown) => failed(request, error))
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    postMessage(response)
  })
})

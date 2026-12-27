import {
  createSession,
  type UiEvent,
  type UiPayload,
  type UiReaction,
  type UiSession,
  type UiState,
} from "@hinacode/message-ui"

export interface MessageUiProgram {
  readonly source: string
  readonly complete: boolean
}

export interface MessageUiAction {
  readonly seq: number
  readonly id: string
  readonly event: UiEvent
  readonly payload: UiPayload
}

export interface MessageUiRequest {
  readonly key: string
  readonly program: MessageUiProgram
  readonly saved: string | null
  readonly action: MessageUiAction | null
  readonly reopen: boolean
}

export interface MessageUiAnswer {
  readonly state: UiState & Partial<Pick<UiReaction, "reply">>
  readonly saved: string | null
}

export type MessageUiResponse = "ready" | MessageUiAnswer

const MAX_OPEN = 8
const MAX_SAVED_CHARS = 1_000_000
const sessions = new Map<string, UiSession>()
const unsaved = new Set<string>()

const close = (key: string) => {
  const session = sessions.get(key)
  sessions.delete(key)
  unsaved.delete(key)
  session?.dispose()
}

const reopen = async ({ program, saved }: MessageUiRequest) => {
  const session = await createSession(saved === null ? {} : { state: saved }).catch(() => createSession())
  session.update(program.source, program)
  return session
}

const evictOne = () => {
  const others = [...sessions.keys()].slice(0, -1)
  const oldest = others.find((key) => !unsaved.has(key)) ?? others[0]
  if (oldest !== undefined) close(oldest)
}

const sessionFor = async (request: MessageUiRequest) => {
  if (request.reopen) close(request.key)
  const session = sessions.get(request.key) ?? (await reopen(request))
  sessions.delete(request.key)
  sessions.set(request.key, session)
  if (sessions.size > MAX_OPEN) evictOne()
  return session
}

const savedOf = (session: UiSession) => {
  try {
    const saved = session.snapshot()
    return saved.length > MAX_SAVED_CHARS ? null : saved
  } catch {
    return null
  }
}

const answer = async (request: MessageUiRequest): Promise<MessageUiAnswer> => {
  const session = await sessionFor(request)
  const { action, program } = request
  const state =
    action === null
      ? session.update(program.source, program)
      : session.dispatch(action.id, action.event, action.payload)
  const saved = savedOf(session)
  if (saved === null) unsaved.add(request.key)
  else unsaved.delete(request.key)
  return { state, saved }
}

const failed = (key: string, error: unknown): MessageUiAnswer => {
  close(key)
  return {
    state: {
      view: { elements: [], issues: [], size: 0 },
      error: error instanceof Error ? error.message : String(error),
    },
    saved: null,
  }
}

const respond = (response: MessageUiResponse) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  postMessage(response)
}

addEventListener("message", ({ data }: MessageEvent<MessageUiRequest>) => {
  void answer(data)
    .catch((error: unknown) => failed(data.key, error))
    .then(respond)
})
respond("ready")

import { toast } from "sonner"
import { create } from "zustand"
import { errorMessage } from "../lib/errorMessage.ts"
import { type Microphone, openMicrophone } from "../lib/microphone.ts"
import { saveBeforeLeaving } from "../lib/pendingSaves.ts"
import { callPromise, onPushEvent } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { flushDrafts } from "./drafts.ts"

const LONGEST_RECORDING_MS = 5 * 60_000
const HOLD_MS = 300
const REMOUNT_GRACE_MS = 1000
const REFOCUS_GRACE_MS = 2000

export type Dictation = { readonly threadId: string } & (
  | { readonly phase: "preparing"; readonly downloadPercent: number | null }
  | { readonly phase: "recording"; readonly level: () => number; readonly startedAt: number }
  | { readonly phase: "transcribing" }
)

interface Session {
  readonly threadId: string
  readonly insert: (text: string) => void
  readonly onError: (message: string) => void
  microphone?: Microphone
  finishing?: Promise<void>
}

export const useDictation = create<{ readonly current: Dictation | null }>()(() => ({ current: null }))

let session: Session | null = null
const shownComposers = new Map<string, number>()

export const showComposer = (threadId: string) => {
  shownComposers.set(threadId, (shownComposers.get(threadId) ?? 0) + 1)
  return () => {
    const left = (shownComposers.get(threadId) ?? 1) - 1
    if (left > 0) return void shownComposers.set(threadId, left)
    shownComposers.delete(threadId)
    setTimeout(() => {
      if (!shownComposers.has(threadId) && session?.threadId === threadId) void finishDictation()
    }, REMOUNT_GRACE_MS)
  }
}

const show = (current: Dictation | null) => useDictation.setState({ current })

const end = () => {
  session = null
  show(null)
}

const dictationError = (cause: unknown) =>
  cause instanceof DOMException && cause.name === "NotAllowedError"
    ? m.dictation_microphone_denied()
    : cause instanceof DOMException && cause.name === "NotFoundError"
      ? m.dictation_no_microphone()
      : errorMessage(cause)

const fail = (failed: Session, cause: unknown) => {
  if (session !== failed) return
  end()
  failed.onError(dictationError(cause))
}

const prepare = async ({ threadId }: Session) => {
  const stopListening = onPushEvent((event) => {
    if (event.type === "dictation.download" && useDictation.getState().current?.threadId === threadId)
      show({ threadId, phase: "preparing", downloadPercent: event.percent })
  })
  try {
    return await callPromise("dictation.prepare", undefined)
  } finally {
    stopListening()
  }
}

export const startDictation = async (requested: Omit<Session, "microphone" | "finishing">) => {
  if (session !== null) return
  const started: Session = { ...requested }
  const { threadId } = started
  session = started
  show({ threadId, phase: "preparing", downloadPercent: null })
  try {
    const { downloaded } = await prepare(started)
    if (downloaded) toast.success(m.dictation_model_ready())
    if (session !== started) return
    if (downloaded) return end()
    const microphone = await openMicrophone(() => void finishDictation())
    if (session !== started) return microphone.discard()
    started.microphone = microphone
    show({ threadId, phase: "recording", level: microphone.level, startedAt: Date.now() })
    setTimeout(() => session === started && void finishDictation(), LONGEST_RECORDING_MS)
  } catch (cause) {
    fail(started, cause)
  }
}

export const cancelDictation = () => {
  session?.microphone?.discard()
  end()
}

export const cancelRecording = () => {
  if (session !== null && session.finishing === undefined) cancelDictation()
}

export const finishDictation = async () => {
  if (session === null) return
  if (session.microphone === undefined) return cancelDictation()
  session.finishing ??= transcribe(session, session.microphone)
  await session.finishing
}

saveBeforeLeaving(async () => {
  if (session === null) return
  await finishDictation()
  flushDrafts()
})

const transcribe = async (finished: Session, microphone: Microphone) => {
  show({ threadId: finished.threadId, phase: "transcribing" })
  try {
    const pcm = await microphone.finish()
    const { text } = await callPromise("dictation.transcribe", { pcm })
    if (session !== finished) return
    end()
    if (text === "") finished.onError(m.dictation_nothing_heard())
    else finished.insert(text)
  } catch (cause) {
    fail(finished, cause)
  }
}

const finishUnlessFocusReturns = () => {
  const stop = useDictation.subscribe(({ current }) => {
    if (current?.phase === "preparing") return
    stop()
    const recorded = session
    if (current === null) return
    setTimeout(() => {
      if (session === recorded && !document.hasFocus()) void finishDictation()
    }, REFOCUS_GRACE_MS)
  })
}

export const finishDictationOnRelease = () => {
  const pressedAt = performance.now()
  const listening = new AbortController()
  const release = () => {
    listening.abort()
    const { current } = useDictation.getState()
    const downloading = current?.phase === "preparing" && current.downloadPercent !== null
    if (performance.now() - pressedAt >= HOLD_MS && !downloading) void finishDictation()
  }
  window.addEventListener("keyup", release, { capture: true, signal: listening.signal })
  const loseFocus = () => {
    listening.abort()
    const phase = useDictation.getState().current?.phase
    if (phase === "recording") void finishDictation()
    if (phase === "preparing") finishUnlessFocusReturns()
  }
  window.addEventListener("blur", loseFocus, { signal: listening.signal })
}

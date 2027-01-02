import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { callPromise } from "../lib/rpc.ts"
import { openMicrophone } from "../lib/microphone.ts"
import { savePending } from "../lib/pendingSaves.ts"
import { openThreadWindow } from "../lib/threadWindow.ts"
import {
  cancelDictation,
  finishDictation,
  finishDictationOnRelease,
  startDictation,
  useDictation,
} from "./dictation.ts"

vi.mock("sonner", () => ({ toast: { success: vi.fn() } }))
vi.mock("../lib/errorMessage.ts", () => ({ errorMessage: String }))
vi.mock("../lib/microphone.ts", () => ({ openMicrophone: vi.fn() }))
vi.mock("../lib/rpc.ts", () => ({ callPromise: vi.fn(), onPushEvent: () => () => {} }))
vi.mock("../lib/runtime.ts", () => ({ inBrowser: () => false }))
vi.mock("../lib/windowEntry.ts", () => ({ windowRole: { kind: "main" } }))
vi.mock("./drafts.ts", () => ({ flushDrafts: () => log.push("flush") }))
vi.mock("./threads.ts", () => ({
  useThreads: {
    getState: () => ({
      byId: { a: { status: "idle" }, b: { status: "idle" } },
      sidechats: { a: { id: "a-side", sideOf: "a" } },
    }),
  },
}))

const log = vi.hoisted((): Array<string> => [])
const transcript = { current: Promise.withResolvers<{ text: string }>() }
const windowEvents = new EventTarget()

const record = (threadId: string) =>
  startDictation({ threadId, insert: (text) => log.push(`insert ${text}`), onError: (message) => log.push(message) })

beforeEach(() => {
  cancelDictation()
  log.length = 0
  transcript.current = Promise.withResolvers()
  vi.stubGlobal("window", windowEvents)
  vi.mocked(openMicrophone).mockResolvedValue({
    level: () => 0,
    finish: async () => new Float32Array(1),
    discard: () => {},
  })
  vi.mocked(callPromise).mockImplementation((async (method: string) => {
    if (method === "dictation.prepare") return { downloaded: false }
    if (method === "dictation.transcribe") return transcript.current.promise
    log.push(method)
  }) as never)
})

describe("opening a thread in its own window", () => {
  test("waits for a recording that is already being turned into text", async () => {
    await record("a")
    void finishDictation()
    const opened = openThreadWindow("a")
    transcript.current.resolve({ text: "hello" })
    await opened
    expect(log).toStrictEqual(["insert hello", "flush", "windows.openThread"])
  })

  test("waits for a recording in the thread's side chat", async () => {
    await record("a-side")
    const opened = openThreadWindow("a")
    transcript.current.resolve({ text: "hello" })
    await opened
    expect(log).toStrictEqual(["insert hello", "flush", "windows.openThread"])
  })

  test("leaves a recording in another thread running", async () => {
    await record("a")
    await openThreadWindow("b")
    expect(useDictation.getState().current?.phase).toBe("recording")
  })
})

test("closing the window finishes the recording and stores its text first", async () => {
  await record("a")
  const saved = savePending().then(() => log.push("saved"))
  transcript.current.resolve({ text: "hello" })
  await saved
  expect(log).toStrictEqual(["insert hello", "flush", "saved"])
})

describe("holding the shortcut", () => {
  test("finishes and keeps the text when the window loses focus", async () => {
    finishDictationOnRelease()
    await record("a")
    windowEvents.dispatchEvent(new Event("blur"))
    expect(useDictation.getState().current?.phase).toBe("transcribing")
    transcript.current.resolve({ text: "hello" })
    await finishDictation()
    expect(log).toStrictEqual(["insert hello"])
  })

  describe("when the microphone prompt takes the focus", () => {
    const answerPrompt = async () => {
      const prompt = Promise.withResolvers<{ downloaded: boolean }>()
      vi.mocked(callPromise).mockImplementationOnce((() => prompt.promise) as never)
      const recording = record("a")
      finishDictationOnRelease()
      windowEvents.dispatchEvent(new Event("blur"))
      windowEvents.dispatchEvent(new Event("keyup"))
      expect(useDictation.getState().current?.phase).toBe("preparing")
      prompt.resolve({ downloaded: false })
      await recording
    }

    beforeEach(() => void vi.useFakeTimers())
    afterEach(() => void vi.useRealTimers())

    test("keeps recording once the window has the focus back", async () => {
      vi.stubGlobal("document", { hasFocus: () => true })
      await answerPrompt()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(useDictation.getState().current?.phase).toBe("recording")
    })

    test("finishes when the focus does not come back", async () => {
      vi.stubGlobal("document", { hasFocus: () => false })
      await answerPrompt()
      expect(useDictation.getState().current?.phase).toBe("recording")
      await vi.advanceTimersByTimeAsync(10_000)
      expect(useDictation.getState().current?.phase).toBe("transcribing")
    })
  })

  test("finishes when the shortcut is released", async () => {
    vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValue(5000)
    finishDictationOnRelease()
    await record("a")
    windowEvents.dispatchEvent(new Event("keyup"))
    expect(useDictation.getState().current?.phase).toBe("transcribing")
  })
})

import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { SAVE_TIMEOUT_MS } from "../shared/channels.ts"
import { keepWindowsOpen, saveBeforeClose, savePending } from "./pendingSaves.ts"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const openWindow = (save: () => Promise<unknown>, quitting = false) => {
  let closing: (event: { preventDefault(): void }) => void = () => {}
  let destroyed = false
  const executeJavaScript = vi.fn(save)
  const window = {
    webContents: { executeJavaScript },
    isDestroyed: () => destroyed,
    on: (_event: "close", listener: typeof closing) => {
      closing = listener
    },
    close: () => {
      let prevented = false
      closing({ preventDefault: () => (prevented = true) })
      if (!prevented) destroyed = true
    },
  }
  saveBeforeClose(window, () => quitting)
  return { window, executeJavaScript }
}

test("closes once the page has saved", async () => {
  let finish: (value?: unknown) => void = () => {}
  const { window } = openWindow(() => new Promise((resolve) => (finish = resolve)))

  window.close()
  await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS - 1)
  expect(window.isDestroyed()).toBe(false)

  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(window.isDestroyed()).toBe(true)
})

test("closes after the limit when the save never answers", async () => {
  const { window } = openWindow(() => new Promise(() => {}))

  window.close()
  await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS)

  expect(window.isDestroyed()).toBe(true)
})

test("waits past the limit for a transcript the page still has to save", async () => {
  let finish: (value?: unknown) => void = () => {}
  const transcript = Promise.withResolvers<string>()
  void keepWindowsOpen(transcript.promise)
  const { window } = openWindow(() => new Promise((resolve) => (finish = resolve)))

  window.close()
  await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS * 5)
  expect(window.isDestroyed()).toBe(false)

  transcript.resolve("hello")
  await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS - 1)
  expect(window.isDestroyed()).toBe(false)

  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(window.isDestroyed()).toBe(true)
})

test("closes when the page never saves a transcript that has arrived", async () => {
  const transcript = Promise.withResolvers<string>()
  const kept = keepWindowsOpen(transcript.promise)
  const { window } = openWindow(() => new Promise(() => {}))

  window.close()
  await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS)
  transcript.reject(new Error("The speech engine stopped."))
  await expect(kept).rejects.toThrow("stopped")
  await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS)

  expect(window.isDestroyed()).toBe(true)
})

test("closes at once when the page cannot save", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const { window } = openWindow(() => Promise.reject(new Error("page crashed")))

  window.close()
  await vi.advanceTimersByTimeAsync(0)

  expect(window.isDestroyed()).toBe(true)
})

test("does not hold up a window that quitting already saved", async () => {
  const { window, executeJavaScript } = openWindow(() => Promise.resolve())

  await savePending(window)
  window.close()

  expect(window.isDestroyed()).toBe(true)
  expect(executeJavaScript).toHaveBeenCalledTimes(1)
})

test("does not cancel a quit for a window opened after quitting saved the others", () => {
  const { window } = openWindow(() => Promise.resolve(), true)

  window.close()

  expect(window.isDestroyed()).toBe(true)
})

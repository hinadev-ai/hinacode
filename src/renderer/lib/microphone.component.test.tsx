import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { userEvent } from "vitest/browser"
import { openMicrophone } from "./microphone.ts"

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const fakeMicrophone = async () => {
  const context = new AudioContext()
  await context.resume()
  const output = context.createMediaStreamDestination()
  const tone = context.createOscillator()
  tone.connect(output)
  tone.start()
  vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue(output.stream)
  return output.stream
}

beforeEach(() => userEvent.click(document.body))

afterEach(() => {
  vi.restoreAllMocks()
})

test("returns what it heard as 16 kHz samples and releases the microphone", async () => {
  const stream = await fakeMicrophone()
  const microphone = await openMicrophone(() => {})
  await pause(500)
  const pcm = await microphone.finish()
  expect(pcm.length).toBeGreaterThan(16_000 * 0.2)
  expect(stream.getTracks().map((track) => track.readyState)).toStrictEqual(["ended"])
})

test("can be discarded while the recording is turned into text", async () => {
  const rejections: Array<unknown> = []
  const note = (event: PromiseRejectionEvent) => {
    event.preventDefault()
    rejections.push(event.reason)
  }
  window.addEventListener("unhandledrejection", note)
  await fakeMicrophone()
  const microphone = await openMicrophone(() => {})
  await pause(300)
  const finished = microphone.finish()
  microphone.discard()
  await finished
  microphone.discard()
  await pause(50)
  window.removeEventListener("unhandledrejection", note)
  expect(rejections).toStrictEqual([])
})

test("hears nothing in a recording that ends as it starts", async () => {
  await fakeMicrophone()
  const microphone = await openMicrophone(() => {})
  expect((await microphone.finish()).length).toBeLessThan(16_000 * 0.2)
})

test("releases the microphone when recording cannot start", async () => {
  const stream = await fakeMicrophone()
  vi.spyOn(MediaRecorder.prototype, "start").mockImplementation(() => {
    throw new DOMException("cannot record", "NotSupportedError")
  })
  await expect(openMicrophone(() => {})).rejects.toThrow("cannot record")
  expect(stream.getTracks().map((track) => track.readyState)).toStrictEqual(["ended"])
})

import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import { defaultSettings, type Thread, type ThreadVm, type VmAudio } from "../../../shared/domain.ts"
import "../../index.css"
import { useUi } from "../../stores/ui.ts"
import { ControlButton, type RunningVm, SoundButton, TinyVmView } from "./TinyVmView.tsx"
import { preferredAudioEncoding, VmSound } from "./vmSound.ts"

const starts: Array<unknown> = []
const audioPolls: Array<unknown> = []
let currentVm: ThreadVm = { status: "failed", message: "The setup script exited with code 1." }
let audioError: string | null = null
let nextAudioReply: VmAudio = { encoding: "opus", rate: 48_000, channels: 2, frameMs: 20, chunks: [] }

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "settings.get")
      return {
        result: {
          ...defaultSettings,
          experimental: { ...defaultSettings.experimental, tinyVm: true, tinyVmBoatSnapshot: "broken" },
        },
      }
    if (method === "vm.get") return { result: currentVm }
    if (method === "vm.host")
      return {
        result: {
          status: "connected",
          provider: "boat",
          url: "https://boat.test",
          sandboxes: 0,
          maxSandboxes: 1,
          templates: [],
          snapshots: ["broken"],
        },
      }
    if (method === "vm.start") {
      starts.push(payload)
      return { result: { status: "starting" } }
    }
    if (method === "vm.audio") {
      audioPolls.push(payload)
      if (audioError !== null) return { error: { tag: "VmError", message: audioError } }
      return { result: nextAudioReply }
    }
    if (method === "vm.desktop.url") return { result: { url: "about:blank" } }
    if (method === "vm.screen.open") return new Promise(() => {})
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => undefined,
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const tinyVm: RunningVm = {
  status: "running",
  provider: "sbx",
  sandboxId: "sbx-1",
  template: "desktop",
  profile: "off",
  control: "agent",
}

const boatVm: RunningVm = { ...tinyVm, provider: "boat" }

const renderHandBack = (vm: RunningVm) =>
  render(
    <ControlButton
      threadId="t-1"
      vm={{ ...vm, control: "user", agentWaiting: false }}
      pending={false}
      run={() => undefined}
    />,
  )

test("the desktop app's Tiny VM hand-back button names the chord that hands back", async () => {
  await renderHandBack(tinyVm)
  await expect.element(page.getByRole("button", { name: /^Hand back .*Escape$/ })).toBeVisible()
})

test("the Boat hand-back button leaves out the chord its stream never receives", async () => {
  await renderHandBack(boatVm)
  await expect.element(page.getByRole("button", { name: "Hand back", exact: true })).toBeVisible()
})

test("a failed start can be tried again from another snapshot", async () => {
  currentVm = { status: "failed", message: "The setup script exited with code 1." }
  const routeTree = createRootRoute({ component: () => <TinyVmView thread={{ id: "t-1" } as Thread} /> })
  await render(<RouterProvider router={createRouter({ routeTree, history: createMemoryHistory() })} />)
  await page.getByRole("combobox", { name: "Snapshot" }).click()
  await page.getByRole("option", { name: "Fresh sandbox" }).click()
  await page.getByRole("button", { name: "Try again" }).click()
  await expect.poll(() => starts).toEqual([{ threadId: "t-1", snapshot: null }])
})

test("the VM sound button starts off, toggles on, and resets for a new sandbox", async () => {
  useUi.getState().setVmSound("t-sound", null)
  const { rerender } = await render(<SoundButton threadId="t-sound" sandboxId="sbx-1" />)
  const button = page.getByRole("button", { name: "VM sound" })
  await expect.element(button).toHaveAttribute("aria-pressed", "false")
  await button.click()
  await expect.element(button).toHaveAttribute("aria-pressed", "true")
  await rerender(<SoundButton threadId="t-sound" sandboxId="sbx-2" />)
  await expect.element(button).toHaveAttribute("aria-pressed", "false")
})

test("toggling VM sound on a running VM polls vm.audio and surfaces failures", async () => {
  audioPolls.length = 0
  audioError = null
  useUi.getState().setVmSound("t-2", null)
  currentVm = boatVm
  const routeTree = createRootRoute({ component: () => <TinyVmView thread={{ id: "t-2" } as Thread} /> })
  await render(<RouterProvider router={createRouter({ routeTree, history: createMemoryHistory() })} />)
  const button = page.getByRole("button", { name: "VM sound" })
  await expect.element(button).toHaveAttribute("aria-pressed", "false")
  await button.click()
  await expect.poll(() => audioPolls.length).toBeGreaterThan(0)
  expect(audioPolls[0]).toEqual({ threadId: "t-2", after: -1, encoding: "opus" })
  audioError = "This VM template does not stream audio. Update the sbx template to enable sound."
  await expect.element(button).toHaveAttribute("aria-pressed", "false")
})

test("preferredAudioEncoding falls back to pcm-s16le when WebCodecs AudioDecoder is unavailable", async () => {
  expect(await preferredAudioEncoding()).toBe("opus")
  const original = globalThis.AudioDecoder
  Object.defineProperty(globalThis, "AudioDecoder", { value: undefined, configurable: true })
  try {
    expect(await preferredAudioEncoding()).toBe("pcm-s16le")
  } finally {
    Object.defineProperty(globalThis, "AudioDecoder", { value: original, configurable: true })
  }
})

test("VmSound schedules S16LE PCM chunks and advances the sequence cursor", async () => {
  audioPolls.length = 0
  audioError = null
  const pcmBytes = new Uint8Array([0, 64, 0, 64, 0, 64, 0, 64])
  nextAudioReply = {
    encoding: "pcm-s16le",
    rate: 48_000,
    channels: 2,
    frameMs: 20,
    chunks: [{ sequence: 7, data: btoa(String.fromCharCode(...pcmBytes)) }],
  }
  const errors: Array<string> = []
  const sound = new VmSound("t-pcm", (message) => errors.push(message))
  try {
    await expect.poll(() => audioPolls.length).toBeGreaterThanOrEqual(2)
    expect(audioPolls[0]).toEqual({ threadId: "t-pcm", after: -1, encoding: "opus" })
    expect(audioPolls[1]).toEqual({ threadId: "t-pcm", after: 7, encoding: "opus" })
    expect(errors).toEqual([])
  } finally {
    sound.dispose()
    sound.dispose()
    nextAudioReply = { encoding: "opus", rate: 48_000, channels: 2, frameMs: 20, chunks: [] }
  }
})

test("VmSound decodes Opus packets through AudioDecoder for both planar and interleaved AudioData", async () => {
  audioPolls.length = 0
  audioError = null
  const decodedFormats: Array<string> = []
  const OriginalDecoder = globalThis.AudioDecoder
  const OriginalChunk = globalThis.EncodedAudioChunk
  class FakeAudioDecoder {
    state: CodecState = "unconfigured"
    private readonly output: AudioDataOutputCallback
    constructor(init: AudioDecoderInit) {
      this.output = init.output
    }
    static isConfigSupported = async () => ({ supported: true })
    configure() {
      this.state = "configured"
    }
    decode() {
      for (const format of ["f32-planar", "f32"] as const) {
        decodedFormats.push(format)
        const fakeData = {
          format,
          numberOfChannels: 2,
          numberOfFrames: 2,
          sampleRate: 48_000,
          copyTo: (dest: Float32Array) => dest.fill(0.25),
          close: () => undefined,
        }
        this.output(fakeData as unknown as AudioData)
      }
    }
    close() {
      this.state = "closed"
    }
  }
  Object.defineProperty(globalThis, "AudioDecoder", { value: FakeAudioDecoder, configurable: true })
  Object.defineProperty(globalThis, "EncodedAudioChunk", {
    value: class FakeChunk {
      readonly init: EncodedAudioChunkInit
      constructor(init: EncodedAudioChunkInit) {
        this.init = init
      }
    },
    configurable: true,
  })
  nextAudioReply = {
    encoding: "opus",
    rate: 48_000,
    channels: 2,
    frameMs: 20,
    chunks: [{ sequence: 11, data: btoa("opus") }],
  }
  const errors: Array<string> = []
  const sound = new VmSound("t-opus", (message) => errors.push(message))
  try {
    await expect.poll(() => decodedFormats.length).toBeGreaterThanOrEqual(2)
    expect(decodedFormats.slice(0, 2)).toEqual(["f32-planar", "f32"])
    expect(errors).toEqual([])
  } finally {
    sound.dispose()
    Object.defineProperty(globalThis, "AudioDecoder", { value: OriginalDecoder, configurable: true })
    Object.defineProperty(globalThis, "EncodedAudioChunk", { value: OriginalChunk, configurable: true })
    nextAudioReply = { encoding: "opus", rate: 48_000, channels: 2, frameMs: 20, chunks: [] }
  }
})

test("VmSound drops excess burst frames instead of rewinding playAt and overlapping queued audio", async () => {
  audioPolls.length = 0
  audioError = null
  const startsScheduled: Array<{ readonly when: number; readonly duration: number }> = []
  const OriginalAudioContext = globalThis.AudioContext
  const OriginalDecoder = globalThis.AudioDecoder
  const OriginalChunk = globalThis.EncodedAudioChunk

  class FakeAudioContext {
    currentTime = 1.0
    destination = {}
    resume = async () => undefined
    close = async () => undefined
    createBuffer(channels: number, frames: number, rate: number) {
      const channelData = Array.from({ length: channels }, () => new Float32Array(frames))
      return {
        duration: frames / rate,
        getChannelData: (index: number) => channelData[index]!,
      }
    }
    createBufferSource() {
      const source = {
        buffer: null as { readonly duration: number } | null,
        connect: () => undefined,
        start: (when: number) => {
          startsScheduled.push({ when, duration: source.buffer?.duration ?? 0 })
        },
      }
      return source
    }
  }

  class BurstAudioDecoder {
    state: CodecState = "unconfigured"
    private readonly output: AudioDataOutputCallback
    constructor(init: AudioDecoderInit) {
      this.output = init.output
    }
    static isConfigSupported = async () => ({ supported: true })
    configure() {
      this.state = "configured"
    }
    decode() {
      const fakeData = {
        format: "f32-planar",
        numberOfChannels: 2,
        numberOfFrames: 960,
        sampleRate: 48_000,
        copyTo: (dest: Float32Array) => dest.fill(0.1),
        close: () => undefined,
      }
      this.output(fakeData as unknown as AudioData)
    }
    close() {
      this.state = "closed"
    }
  }

  Object.defineProperty(globalThis, "AudioContext", { value: FakeAudioContext, configurable: true })
  Object.defineProperty(globalThis, "AudioDecoder", { value: BurstAudioDecoder, configurable: true })
  Object.defineProperty(globalThis, "EncodedAudioChunk", {
    value: class FakeChunk {
      readonly init: EncodedAudioChunkInit
      constructor(init: EncodedAudioChunkInit) {
        this.init = init
      }
    },
    configurable: true,
  })
  nextAudioReply = {
    encoding: "opus",
    rate: 48_000,
    channels: 2,
    frameMs: 20,
    chunks: Array.from({ length: 30 }, (_, index) => ({ sequence: index + 1, data: btoa("opus") })),
  }
  const errors: Array<string> = []
  const sound = new VmSound("t-burst", (message) => errors.push(message))
  try {
    await expect.poll(() => startsScheduled.length).toBeGreaterThan(10)
    expect(errors).toEqual([])
    for (let i = 1; i < startsScheduled.length; i++) {
      const prev = startsScheduled[i - 1]!
      const curr = startsScheduled[i]!
      expect(curr.when).toBeGreaterThanOrEqual(prev.when + prev.duration - 1e-6)
    }
    expect(startsScheduled.length).toBeLessThan(30)
  } finally {
    sound.dispose()
    Object.defineProperty(globalThis, "AudioContext", { value: OriginalAudioContext, configurable: true })
    Object.defineProperty(globalThis, "AudioDecoder", { value: OriginalDecoder, configurable: true })
    Object.defineProperty(globalThis, "EncodedAudioChunk", { value: OriginalChunk, configurable: true })
    nextAudioReply = { encoding: "opus", rate: 48_000, channels: 2, frameMs: 20, chunks: [] }
  }
})

test("unmounting TinyVmView stops audio playback and closes the AudioContext immediately", async () => {
  audioPolls.length = 0
  audioError = null
  let closed = 0
  const OriginalAudioContext = globalThis.AudioContext
  class TrackingAudioContext {
    currentTime = 0
    destination = {}
    resume = async () => undefined
    close = async () => {
      closed += 1
    }
    createBuffer(channels: number, frames: number, rate: number) {
      const channelData = Array.from({ length: channels }, () => new Float32Array(frames))
      return { duration: frames / rate, getChannelData: (index: number) => channelData[index]! }
    }
    createBufferSource() {
      return { buffer: null, connect: () => undefined, start: () => undefined }
    }
  }
  Object.defineProperty(globalThis, "AudioContext", { value: TrackingAudioContext, configurable: true })
  useUi.getState().setVmSound("t-unmount", null)
  currentVm = boatVm
  const routeTree = createRootRoute({ component: () => <TinyVmView thread={{ id: "t-unmount" } as Thread} /> })
  const view = await render(<RouterProvider router={createRouter({ routeTree, history: createMemoryHistory() })} />)
  try {
    await page.getByRole("button", { name: "VM sound" }).click()
    await expect.poll(() => audioPolls.length).toBeGreaterThan(0)
    await view.unmount()
    expect(closed).toBe(1)
  } finally {
    Object.defineProperty(globalThis, "AudioContext", { value: OriginalAudioContext, configurable: true })
    useUi.getState().setVmSound("t-unmount", null)
  }
})

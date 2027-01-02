import type { EventEmitter } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { makeDictation } from "./dictation.ts"
import { MODEL_FILES } from "./dictationModel.ts"

const model = vi.hoisted(() => ({ "tokens.txt": "the tokens", "model.int8.onnx": "the weights" }))

const electron = vi.hoisted(() => ({
  downloads: [] as Array<string>,
  engines: [] as Array<{ emit(event: string, ...args: Array<unknown>): boolean; killed: boolean }>,
  startEngine: (_engine: { emit(event: string, ...args: Array<unknown>): boolean }) => {},
  answer: (_reply: (message: unknown) => void) => {},
}))

vi.mock("./dictationWorker.ts?modulePath", () => ({ default: "worker.js" }))

vi.mock("./dictationModel.ts", async () => {
  const { createHash } = await import("node:crypto")
  return {
    MODEL_URL: "https://models.test",
    MODEL_FILES: Object.entries(model).map(([name, content]) => ({
      name,
      bytes: content.length,
      sha256: createHash("sha256").update(content).digest("hex"),
    })),
  }
})

vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events")
  class Engine extends Emitter {
    killed = false
    kill() {
      this.killed = true
      this.emit("exit", 0)
    }
    postMessage(_pcm: unknown, [port]: Array<EventEmitter>) {
      electron.answer((data) => port!.emit("message", { data }))
    }
  }
  return {
    net: {
      fetch: async (url: string) => {
        const name = url.split("/").at(-1) as keyof typeof model
        electron.downloads.push(name)
        return new Response(model[name])
      },
    },
    systemPreferences: { askForMediaAccess: async () => true },
    utilityProcess: {
      fork: () => {
        const engine = new Engine()
        electron.engines.push(engine)
        queueMicrotask(() => electron.startEngine(engine))
        return engine
      },
    },
    MessageChannelMain: class {
      port1 = Object.assign(new Emitter(), { start: () => {}, close: () => {} })
      port2 = this.port1
    },
  }
})

const pcm = new Float32Array(1)
let dataDir = ""
let folder = ""

const ready = (engine: { emit(event: string, ...args: Array<unknown>): boolean }) => engine.emit("message", "ready")
const crash = (engine: { emit(event: string, ...args: Array<unknown>): boolean }) => engine.emit("exit", 1)
const install = (files: Partial<typeof model> = {}) => {
  for (const [name, content] of Object.entries({ ...model, ...files })) writeFileSync(join(folder, name), content)
}
const dictation = () => {
  const { prepare, transcribe } = makeDictation(dataDir, () => {})
  return {
    prepare: () => Effect.runPromise(prepare),
    transcribe: () => Effect.runPromise(transcribe(pcm)),
  }
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "kk-dictation-"))
  folder = join(dataDir, "speech", "sense-voice-2024-07-17")
  mkdirSync(folder, { recursive: true })
  electron.downloads = []
  electron.engines = []
  electron.startEngine = ready
  electron.answer = (reply) => reply({ text: "hello" })
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(dataDir, { recursive: true, force: true })
})

test("downloads the model once and transcribes with it", async () => {
  const { prepare, transcribe } = dictation()
  await expect(prepare()).resolves.toStrictEqual({ downloaded: true })
  await expect(prepare()).resolves.toStrictEqual({ downloaded: false })
  await expect(transcribe()).resolves.toStrictEqual({ text: "hello" })
  expect(electron.downloads).toStrictEqual(MODEL_FILES.map(({ name }) => name))
  expect(electron.engines).toHaveLength(1)
})

test("downloads a cut-off model file again", async () => {
  install({ "model.int8.onnx": "the wei" })
  await expect(dictation().prepare()).resolves.toStrictEqual({ downloaded: true })
  expect(electron.downloads).toStrictEqual(["model.int8.onnx"])
  expect(readFileSync(join(folder, "model.int8.onnx"), "utf8")).toBe(model["model.int8.onnx"])
})

test("replaces a damaged model of the right size on the retry after it failed to load", async () => {
  install({ "model.int8.onnx": "the w3ights" })
  electron.startEngine = crash
  const { prepare } = dictation()
  await expect(prepare()).rejects.toMatchObject({ _tag: "DictationEngineError" })
  expect(existsSync(join(folder, "model.int8.onnx"))).toBe(false)

  electron.startEngine = ready
  await expect(prepare()).resolves.toStrictEqual({ downloaded: true })
  expect(electron.downloads).toStrictEqual(["model.int8.onnx"])
})

test("keeps an intact model when the engine fails to start", async () => {
  install()
  electron.startEngine = crash
  const { prepare } = dictation()
  await expect(prepare()).rejects.toMatchObject({ _tag: "DictationEngineError" })

  electron.startEngine = ready
  await expect(prepare()).resolves.toStrictEqual({ downloaded: false })
  expect(electron.downloads).toStrictEqual([])
})

test("is not prepared until the engine has loaded the model", async () => {
  install()
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  electron.startEngine = () => {}
  let prepared = false
  const preparing = dictation()
    .prepare()
    .then(() => (prepared = true))
  await vi.waitFor(() => expect(electron.engines).toHaveLength(1))
  await vi.advanceTimersByTimeAsync(1000)
  expect(prepared).toBe(false)

  ready(electron.engines[0]!)
  await preparing
  expect(prepared).toBe(true)
})

test("gives up on an engine that never loads, and starts a new one next time", async () => {
  install()
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  electron.startEngine = () => {}
  const { prepare } = dictation()
  const stalled = expect(prepare()).rejects.toMatchObject({ _tag: "DictationEngineError" })
  await vi.waitFor(() => expect(electron.engines).toHaveLength(1))
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  await stalled
  expect(electron.engines[0]!.killed).toBe(true)

  electron.startEngine = ready
  await expect(prepare()).resolves.toStrictEqual({ downloaded: false })
  expect(electron.engines).toHaveLength(2)
})

test("gives up on an engine that never answers, and transcribes with a new one next time", async () => {
  install()
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const { prepare, transcribe } = dictation()
  await prepare()
  electron.answer = () => {}
  const stalled = expect(transcribe()).rejects.toMatchObject({ _tag: "DictationError" })
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  await stalled
  expect(electron.engines[0]!.killed).toBe(true)

  electron.answer = (reply) => reply({ text: "hello" })
  await expect(transcribe()).resolves.toStrictEqual({ text: "hello" })
  expect(electron.engines).toHaveLength(2)
})

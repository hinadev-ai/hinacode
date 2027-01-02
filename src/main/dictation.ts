import { createHash } from "node:crypto"
import { createWriteStream, existsSync } from "node:fs"
import { mkdir, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"
import { Effect } from "effect"
import { MessageChannelMain, net, systemPreferences, utilityProcess, type UtilityProcess } from "electron"
import { keepWindowsOpen } from "./pendingSaves.ts"
import type { DictationCalls, HandlerError } from "./rpc.ts"
import type { TranscribeReply } from "./dictationWorker.ts"
// oxlint-disable-next-line import/default -- electron-vite resolves ?modulePath to the built file's path
import workerPath from "./dictationWorker.ts?modulePath"

const MODEL_URL =
  "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07"
const MODEL_FILES = [
  {
    name: "tokens.txt",
    bytes: 315_894,
    sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
  },
  {
    name: "model.int8.onnx",
    bytes: 239_233_841,
    sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
  },
]
const MODEL_BYTES = MODEL_FILES.reduce((total, file) => total + file.bytes, 0)
const STALLED_MS = 30_000
const UNLOAD_AFTER_IDLE_MS = 10 * 60_000

const failure =
  (tag: string) =>
  (cause: unknown): HandlerError => ({ _tag: tag, message: cause instanceof Error ? cause.message : String(cause) })

const downloadFile = async (
  { name, sha256 }: (typeof MODEL_FILES)[number],
  target: string,
  onBytes: (count: number) => void,
) => {
  const stalled = new AbortController()
  const timer = setTimeout(() => stalled.abort(new Error("The download stalled.")), STALLED_MS)
  const part = `${target}.part`
  const hash = createHash("sha256")
  try {
    const response = await net.fetch(`${MODEL_URL}/${name}`, { signal: stalled.signal })
    if (!response.ok || response.body === null) throw new Error(`The server answered ${response.status}.`)
    await pipeline(
      response.body,
      async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          timer.refresh()
          hash.update(chunk)
          onBytes(chunk.length)
          yield chunk
        }
      },
      createWriteStream(part),
      { signal: stalled.signal },
    )
    if (hash.digest("hex") !== sha256) throw new Error("The downloaded file is damaged.")
    await rename(part, target)
  } catch (cause) {
    await rm(part, { force: true })
    throw stalled.signal.aborted ? stalled.signal.reason : cause
  } finally {
    clearTimeout(timer)
  }
}

const downloadModel = async (folder: string, onPercent: (percent: number) => void) => {
  await mkdir(folder, { recursive: true })
  let received = 0
  let shown = -1
  const count = (bytes: number) => {
    received += bytes
    const percent = Math.floor((received / MODEL_BYTES) * 100)
    if (percent === shown) return
    shown = percent
    onPercent(percent)
  }
  for (const file of MODEL_FILES) {
    const target = join(folder, file.name)
    if (existsSync(target)) count(file.bytes)
    else await downloadFile(file, target, count)
  }
}

export const makeDictation = (dataDir: string, onDownload: (percent: number) => void): DictationCalls => {
  const folder = join(dataDir, "speech", "sense-voice-2024-07-17")
  let downloading: Promise<void> | null = null
  let engine: UtilityProcess | null = null
  let unload: NodeJS.Timeout | undefined

  const runningEngine = () => {
    clearTimeout(unload)
    unload = setTimeout(() => engine?.kill(), UNLOAD_AFTER_IDLE_MS)
    if (engine !== null) return engine
    const started = utilityProcess.fork(workerPath, [folder], { serviceName: "HinaCode Dictation" })
    started.once("exit", () => {
      if (engine === started) engine = null
    })
    engine = started
    return started
  }

  const prepare = async () => {
    const installed = MODEL_FILES.every((file) => existsSync(join(folder, file.name)))
    if (!installed) {
      downloading ??= downloadModel(folder, onDownload).finally(() => {
        downloading = null
      })
      await downloading
    }
    runningEngine()
    return { downloaded: !installed }
  }

  const transcribe = (pcm: Float32Array) =>
    new Promise<string>((resolve, reject) => {
      const { port1, port2 } = new MessageChannelMain()
      port1.once("message", ({ data }) => {
        const reply = data as TranscribeReply
        if ("text" in reply) resolve(reply.text)
        else reject(new Error(reply.error))
        port1.close()
      })
      port1.once("close", () => reject(new Error("The speech engine stopped.")))
      port1.start()
      runningEngine().postMessage(pcm, [port2])
    })

  const askForMicrophone =
    process.platform === "darwin"
      ? Effect.promise(() => systemPreferences.askForMediaAccess("microphone"))
      : Effect.succeed(true)

  return {
    prepare: Effect.gen(function* () {
      const prepared = yield* Effect.tryPromise({ try: prepare, catch: failure("DictationModelError") })
      if (!prepared.downloaded && !(yield* askForMicrophone))
        return yield* Effect.fail(failure("MicrophoneDeniedError")("Microphone access is off."))
      return prepared
    }),
    transcribe: (pcm) =>
      Effect.tryPromise({
        try: async () => ({ text: await keepWindowsOpen(transcribe(pcm)) }),
        catch: failure("DictationError"),
      }),
  }
}

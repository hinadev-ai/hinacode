import { createHash } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { mkdir, rename, rm, stat } from "node:fs/promises"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"
import { Effect } from "effect"
import { MessageChannelMain, net, systemPreferences, utilityProcess, type UtilityProcess } from "electron"
import { MODEL_FILES, MODEL_URL } from "./dictationModel.ts"
import { keepWindowsOpen } from "./pendingSaves.ts"
import type { DictationCalls, HandlerError } from "./rpc.ts"
import type { TranscribeReply } from "./dictationWorker.ts"
// oxlint-disable-next-line import/default -- electron-vite resolves ?modulePath to the built file's path
import workerPath from "./dictationWorker.ts?modulePath"

const MODEL_BYTES = MODEL_FILES.reduce((total, file) => total + file.bytes, 0)
const STALLED_MS = 30_000
const LOAD_TIMEOUT_MS = 60_000
const TRANSCRIBE_TIMEOUT_MS = 60_000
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

const isInstalled = async (folder: string, { name, bytes }: (typeof MODEL_FILES)[number]) => {
  const found = await stat(join(folder, name)).catch(() => null)
  return found?.size === bytes
}

const sha256Of = async (path: string) => {
  const hash = createHash("sha256")
  await pipeline(createReadStream(path), hash)
  return hash.digest("hex")
}

const removeDamagedFiles = async (folder: string) => {
  for (const { name, sha256 } of MODEL_FILES) {
    const path = join(folder, name)
    if ((await sha256Of(path).catch(() => null)) !== sha256) await rm(path, { force: true })
  }
}

const within = async <A>(limitMs: number, work: Promise<A>, message: string) => {
  const late = Promise.withResolvers<never>()
  const timer = setTimeout(() => late.reject(new Error(message)), limitMs)
  try {
    return await Promise.race([work, late.promise])
  } finally {
    clearTimeout(timer)
  }
}

interface Engine {
  readonly worker: UtilityProcess
  readonly loaded: Promise<void>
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
    if (await isInstalled(folder, file)) count(file.bytes)
    else await downloadFile(file, join(folder, file.name), count)
  }
}

const ask = (worker: UtilityProcess, pcm: Float32Array) =>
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
    worker.postMessage(pcm, [port2])
  })

export const makeDictation = (dataDir: string, onDownload: (percent: number) => void): DictationCalls => {
  const folder = join(dataDir, "speech", "sense-voice-2024-07-17")
  let downloading: Promise<void> | null = null
  let engine: Engine | null = null
  let unload: NodeJS.Timeout | undefined

  const startEngine = (): Engine => {
    const worker = utilityProcess.fork(workerPath, [folder], { serviceName: "HinaCode Dictation" })
    const loaded = new Promise<void>((resolve, reject) => {
      worker.once("message", () => {
        worker.once("exit", () => {
          if (engine?.worker === worker) engine = null
        })
        resolve()
      })
      worker.once("exit", () => reject(new Error("The speech engine stopped.")))
    })
    return { worker, loaded: within(LOAD_TIMEOUT_MS, loaded, "The speech engine did not start.") }
  }

  const discard = async (failed: Engine) => {
    failed.worker.kill()
    await removeDamagedFiles(folder)
    if (engine === failed) engine = null
  }

  const loadedEngine = async () => {
    clearTimeout(unload)
    unload = setTimeout(() => engine?.worker.kill(), UNLOAD_AFTER_IDLE_MS)
    engine ??= startEngine()
    const used = engine
    try {
      await used.loaded
    } catch (cause) {
      await discard(used)
      throw cause
    }
    return used
  }

  const install = async () => {
    const installed = await Promise.all(MODEL_FILES.map((file) => isInstalled(folder, file)))
    if (installed.every(Boolean)) return { downloaded: false }
    downloading ??= downloadModel(folder, onDownload).finally(() => {
      downloading = null
    })
    await downloading
    return { downloaded: true }
  }

  const transcribe = async (pcm: Float32Array) => {
    const used = await loadedEngine()
    try {
      return await within(TRANSCRIBE_TIMEOUT_MS, ask(used.worker, pcm), "The speech engine did not answer.")
    } catch (cause) {
      await discard(used)
      throw cause
    }
  }

  const askForMicrophone =
    process.platform === "darwin"
      ? Effect.promise(() => systemPreferences.askForMediaAccess("microphone"))
      : Effect.succeed(true)

  return {
    prepare: Effect.gen(function* () {
      const prepared = yield* Effect.tryPromise({ try: install, catch: failure("DictationModelError") })
      yield* Effect.tryPromise({ try: loadedEngine, catch: failure("DictationEngineError") })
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

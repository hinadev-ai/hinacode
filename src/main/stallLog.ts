import { appendFile, rename, stat } from "node:fs/promises"
import { Effect } from "effect"
import type { RendererStall } from "../shared/contract.ts"
import type { StallEntry } from "./watchdog.ts"

const MAX_BYTES = 1024 * 1024
const queues = new Map<string, Promise<void>>()

const append = async (file: string, line: string) => {
  const size = await stat(file).then(
    (stats) => stats.size,
    () => 0,
  )
  if (size >= MAX_BYTES) await rename(file, `${file}.1`)
  await appendFile(file, line, { mode: 0o600 })
}

const enqueue = (file: string, line: string): Promise<void> => {
  const previous = queues.get(file) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(() => append(file, line))
  queues.set(file, next)
  const forget = () => {
    if (queues.get(file) === next) queues.delete(file)
  }
  void next.then(forget, forget)
  return next
}

export const appendStall = (file: string) => (entry: StallEntry | RendererStall) =>
  Effect.tryPromise(() => enqueue(file, `${JSON.stringify(entry)}\n`)).pipe(
    Effect.catch((error) => Effect.logWarning("stall could not be saved", error)),
  )

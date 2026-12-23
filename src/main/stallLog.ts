import { appendFile, rename, stat } from "node:fs/promises"
import { Effect } from "effect"
import type { Stall } from "./watchdog.ts"

const MAX_BYTES = 1024 * 1024

const append = async (file: string, line: string) => {
  const size = await stat(file).then(
    (stats) => stats.size,
    () => 0,
  )
  if (size >= MAX_BYTES) await rename(file, `${file}.1`)
  await appendFile(file, line, { mode: 0o600 })
}

export const appendStall = (file: string) => (stall: Stall) =>
  Effect.tryPromise(() => append(file, `${JSON.stringify(stall)}\n`)).pipe(
    Effect.catch((error) => Effect.logWarning("stall could not be saved", error)),
  )

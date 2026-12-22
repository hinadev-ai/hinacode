import { execFile } from "node:child_process"
import { totalmem } from "node:os"
import { promisify } from "node:util"
import { Effect } from "effect"
import { linuxMemoryFiles, readPhysicalMemory } from "../../memoryGuard.ts"

export interface Memory {
  readonly available: number
  readonly total: number
}

const reported = (): Memory => ({ available: process.availableMemory(), total: totalmem() })

// FIXME: Node counts only untouched pages as available on macOS, which is near zero on a healthy Mac
const onMac = Effect.tryPromise(() =>
  promisify(execFile)("/usr/sbin/sysctl", ["-n", "kern.memorystatus_level"], { timeout: 5_000 }),
).pipe(
  Effect.map(({ stdout }) => Number(stdout.trim())),
  Effect.filterOrFail((percent) => percent > 0 && percent <= 100),
  Effect.map((percent): Memory => ({ available: (totalmem() * percent) / 100, total: totalmem() })),
  Effect.orElseSucceed(reported),
)

const onLinux = Effect.map(
  Effect.promise(() => readPhysicalMemory(linuxMemoryFiles)),
  ({ freeBytes, capacityBytes }): Memory =>
    capacityBytes > 0 ? { available: freeBytes, total: capacityBytes } : reported(),
)

export const readMemory: Effect.Effect<Memory> =
  process.platform === "darwin" ? onMac : process.platform === "linux" ? onLinux : Effect.sync(reported)

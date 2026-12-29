import { execFile } from "node:child_process"
import { totalmem } from "node:os"
import { promisify } from "node:util"
import { Effect } from "effect"
import { linuxMemoryFiles, readPhysicalMemory } from "../../memoryGuard.ts"

const reported = () => process.availableMemory()

// FIXME: Node counts only untouched pages as available on macOS, which is near zero on a healthy Mac
const onMac = Effect.tryPromise(() =>
  promisify(execFile)("/usr/sbin/sysctl", ["-n", "kern.memorystatus_level"], { timeout: 5_000 }),
).pipe(
  Effect.map(({ stdout }) => Number(stdout.trim())),
  Effect.filterOrFail((percent) => percent > 0 && percent <= 100),
  Effect.map((percent) => (totalmem() * percent) / 100),
  Effect.orElseSucceed(reported),
)

const onLinux = Effect.map(
  Effect.promise(() => readPhysicalMemory(linuxMemoryFiles)),
  ({ freeBytes, capacityBytes }) => (capacityBytes > 0 ? freeBytes : reported()),
)

export const readAvailableMemory: Effect.Effect<number> =
  process.platform === "darwin" ? onMac : process.platform === "linux" ? onLinux : Effect.sync(reported)

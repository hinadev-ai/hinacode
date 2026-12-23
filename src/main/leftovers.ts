import { execFile } from "node:child_process"
import { readdir } from "node:fs/promises"
import { sep } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { promisify } from "node:util"
import { readThreadTmp } from "./memoryGuard.ts"
import { scratchRootOf, tmpRootOf } from "./services/Scratch.ts"

const EXIT_GRACE_MS = 2000
const EXIT_CHECK_MS = 50
const PS_MAX_BUFFER = 64 * 1024 * 1024
const INSTALLED_MAC_APP = /^((\/System|\/Users\/[^/]+)?\/Applications)\/.+\.app\/Contents\/MacOS\//

const execFileAsync = promisify(execFile)

type FindStartedUnder = (tmpRoot: string) => Promise<ReadonlyArray<number>>

const findInProc: FindStartedUnder = async (tmpRoot) => {
  const pids = (await readdir("/proc")).map(Number).filter(Number.isInteger)
  return [...(await readThreadTmp(pids))].filter(([, tmp]) => tmp.startsWith(tmpRoot + sep)).map(([pid]) => pid)
}

const startedUnder = (psOutput: string, tmpRoot: string): ReadonlyArray<number> =>
  psOutput.split("\n").flatMap((line) => {
    const [, pid, command = ""] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? []
    // FIXME: `open` hands the agent's environment to the app it opens, such as the user's browser
    if (!command.includes(` TMPDIR=${tmpRoot}${sep}`) || INSTALLED_MAC_APP.test(command)) return []
    return [Number(pid)]
  })

const findWithPs: FindStartedUnder = async (tmpRoot) => {
  const { stdout } = await execFileAsync("ps", ["-axwwE", "-o", "pid=,command="], {
    timeout: EXIT_GRACE_MS,
    maxBuffer: PS_MAX_BUFFER,
  })
  return startedUnder(stdout, tmpRoot)
}

const finders: Partial<Record<NodeJS.Platform, FindStartedUnder>> = { linux: findInProc, darwin: findWithPs }

const signalAll = (pids: ReadonlyArray<number>, name: NodeJS.Signals) => {
  for (const pid of pids) {
    try {
      process.kill(pid, name)
    } catch {}
  }
}

export const stopLeftovers = async (userData: string) => {
  const find = finders[process.platform]
  if (find === undefined) return
  const tmpRoot = tmpRootOf(scratchRootOf(userData))
  const deadline = Date.now() + EXIT_GRACE_MS
  let running = await find(tmpRoot)
  signalAll(running, "SIGTERM")
  while (running.length > 0 && Date.now() < deadline) {
    await sleep(EXIT_CHECK_MS)
    running = await find(tmpRoot)
  }
  signalAll(running, "SIGKILL")
}

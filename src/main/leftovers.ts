import { execFile } from "node:child_process"
import { readdir, readFile } from "node:fs/promises"
import { sep } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { promisify } from "node:util"
import { readThreadTmp } from "./memoryGuard.ts"
import { scratchRootOf, tmpRootOf } from "./services/Scratch.ts"

const EXIT_GRACE_MS = 2000
const EXIT_CHECK_MS = 50
const GIVE_UP_MS = EXIT_GRACE_MS * 2
const NO_TERMINAL = "none"
const PS_MAX_BUFFER = 64 * 1024 * 1024
const INSTALLED_MAC_APP = /^((\/System|\/Users\/[^/]+)?\/Applications)\/.+\.app\/Contents\/MacOS\//

const execFileAsync = promisify(execFile)

interface Process {
  readonly pid: number
  readonly parent: number
  readonly terminal: string
  readonly startedByAgent: boolean
}

type ListProcesses = (tmpRoot: string) => Promise<ReadonlyArray<Process>>

const leftoversIn = (processes: ReadonlyArray<Process>): ReadonlyArray<number> => {
  const byPid = new Map(processes.map((entry) => [entry.pid, entry]))
  const topmostStartedByAgent = (start: Process) => {
    const seen = new Set<number>()
    let topmost: Process | undefined
    for (let at: Process | undefined = start; at !== undefined && !seen.has(at.pid); at = byPid.get(at.parent)) {
      seen.add(at.pid)
      if (at.startedByAgent) topmost = at
    }
    return topmost?.pid
  }
  const notTheUsers = [NO_TERMINAL, byPid.get(process.pid)?.terminal]
  const inUse = new Set(processes.filter(({ terminal }) => !notTheUsers.includes(terminal)).map(topmostStartedByAgent))
  return processes
    .filter((candidate) => candidate.startedByAgent && !inUse.has(topmostStartedByAgent(candidate)))
    .map(({ pid }) => pid)
}

const listInProc: ListProcesses = async (tmpRoot) => {
  const pids = (await readdir("/proc")).map(Number).filter(Number.isInteger)
  const [threadTmp, stats] = await Promise.all([
    readThreadTmp(pids),
    Promise.all(pids.map((pid) => readFile(`/proc/${pid}/stat`, "utf8").catch(() => ""))),
  ])
  return pids.map((pid, index) => {
    const stat = stats[index]!
    const [, parent, , , terminal] = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
    return {
      pid,
      parent: Number(parent),
      terminal: terminal === undefined || terminal === "0" ? NO_TERMINAL : terminal,
      startedByAgent: threadTmp.get(pid)?.startsWith(tmpRoot + sep) ?? false,
    }
  })
}

const listWithPs: ListProcesses = async (tmpRoot) => {
  const { stdout } = await execFileAsync("ps", ["-axwwE", "-o", "pid=,ppid=,tty=,command="], {
    timeout: EXIT_GRACE_MS,
    maxBuffer: PS_MAX_BUFFER,
  })
  return stdout.split("\n").flatMap((line) => {
    const [, pid, parent, terminal, command = ""] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? []
    if (pid === undefined) return []
    return [
      {
        pid: Number(pid),
        parent: Number(parent),
        terminal: terminal === undefined || terminal === "??" ? NO_TERMINAL : terminal,
        // FIXME: `open` hands the agent's environment to the app it opens, such as the user's browser
        startedByAgent: command.includes(` TMPDIR=${tmpRoot}${sep}`) && !INSTALLED_MAC_APP.test(command),
      },
    ]
  })
}

const listers: Partial<Record<NodeJS.Platform, ListProcesses>> = { linux: listInProc, darwin: listWithPs }

const signalAll = (pids: ReadonlyArray<number>, name: NodeJS.Signals) => {
  for (const pid of pids) {
    try {
      process.kill(pid, name)
    } catch {}
  }
}

const stopAll = async (list: ListProcesses, tmpRoot: string) => {
  const find = async () => leftoversIn(await list(tmpRoot))
  const deadline = Date.now() + EXIT_GRACE_MS
  let running = await find()
  signalAll(running, "SIGTERM")
  while (running.length > 0 && Date.now() < deadline) {
    await sleep(EXIT_CHECK_MS)
    running = await find()
  }
  signalAll(running, "SIGKILL")
}

export const stopLeftovers = async (userData: string) => {
  const list = listers[process.platform]
  if (list === undefined) return
  await Promise.race([stopAll(list, tmpRootOf(scratchRootOf(userData))), sleep(GIVE_UP_MS)])
}

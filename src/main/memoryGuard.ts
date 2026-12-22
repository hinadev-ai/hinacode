import { access, readdir, readFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { Clock, Effect, Layer, Schedule } from "effect"
import { threadOfSession } from "./agents/provider.ts"
import { AgentRunner } from "./services/AgentRunner.ts"
import { agentPidsBySession } from "./services/Ports.ts"

const GIB = 1024 ** 3
const MIB = 1024 ** 2
export const STALL_LIMIT_PERCENT = 40
export const STALL_HOLD_MS = 10_000
export const STOP_SETTLE_LIMIT_MS = 60_000
const CHECK_INTERVAL = "1 second"
const REST_AFTER_NOTHING_TO_SHED_MS = 30_000
const COMMAND_CHARS = 80
const PROC = "/proc"
const OOMD_SOCKET = "systemd/oom/io.systemd.ManagedOOM"
const OOMD_KILLS_BELOW = 0.1

export interface MemoryFiles {
  readonly proc: string
  readonly cgroup: string
  readonly run: string
}

const linuxMemoryFiles: MemoryFiles = { proc: PROC, cgroup: "/sys/fs/cgroup", run: "/run" }

interface Room {
  readonly freeBytes: number
  readonly capacityBytes: number
}

export interface MemoryReading extends Room {
  readonly stalledPercent: number
}

export interface ProcessUsage {
  readonly pid: number
  readonly parent: number
  readonly bytes: number
}

export interface ThreadMemory {
  readonly threadId: string
  readonly bytes: number
  readonly tools: ReadonlyArray<ProcessUsage>
}

const textOf = (path: string) => readFile(path, "utf8").catch(() => "")

const kilobytes = (text: string, key: string) =>
  Number(new RegExp(`^${key}:\\s+(\\d+) kB`, "m").exec(text)?.[1] ?? 0) * 1024

const counter = (text: string, key: string) => Number(new RegExp(`^${key} (\\d+)`, "m").exec(text)?.[1] ?? 0)

const limitOf = (text: string) => (text.trim() === "" || text.trim() === "max" ? Infinity : Number(text))

const fullStallPercent = (pressure: string) => Number(/^full avg10=([\d.]+)/m.exec(pressure)?.[1] ?? 0)

const reserveBytes = (capacityBytes: number) => Math.min(GIB, capacityBytes / 10)

const tightness = (room: Room) => room.freeBytes / reserveBytes(room.capacityBytes)

const cgroupDirs = (ownCgroup: string, root: string) => {
  const parts = (/^0::(.*)$/m.exec(ownCgroup)?.[1] ?? "").split("/").filter((part) => part !== "")
  return [root, ...parts.map((_, depth) => join(root, ...parts.slice(0, depth + 1)))]
}

const hostRoom = (meminfo: string, oomdRuns: boolean): Room => {
  const memory = kilobytes(meminfo, "MemTotal")
  const swap = kilobytes(meminfo, "SwapTotal")
  const outOfReach = oomdRuns && swap > 0 ? OOMD_KILLS_BELOW : 0
  const usable = (free: number, total: number) => Math.max(0, free - total * outOfReach)
  return {
    freeBytes: usable(kilobytes(meminfo, "MemAvailable"), memory) + usable(kilobytes(meminfo, "SwapFree"), swap),
    capacityBytes: (memory + swap) * (1 - outOfReach),
  }
}

const limitedRoom = async (dir: string, meminfo: string): Promise<ReadonlyArray<Room>> => {
  const max = limitOf(await textOf(join(dir, "memory.max")))
  if (max === Infinity) return []
  const [current, stat, swapLimit, swapCurrent] = await Promise.all([
    textOf(join(dir, "memory.current")),
    textOf(join(dir, "memory.stat")),
    textOf(join(dir, "memory.swap.max")),
    textOf(join(dir, "memory.swap.current")),
  ])
  const reclaimableCache = counter(stat, "inactive_file") + counter(stat, "active_file")
  const swapMax = limitOf(swapLimit)
  const sharesHostSwap = swapMax === Infinity
  return [
    {
      freeBytes:
        Math.max(0, max - Number(current) + reclaimableCache) +
        (sharesHostSwap ? kilobytes(meminfo, "SwapFree") : Math.max(0, swapMax - Number(swapCurrent))),
      capacityBytes: max + (sharesHostSwap ? kilobytes(meminfo, "SwapTotal") : swapMax),
    },
  ]
}

export const readMemory = async ({ proc, cgroup, run }: MemoryFiles): Promise<MemoryReading> => {
  const [meminfo, systemPressure, ownCgroup, oomdRuns] = await Promise.all([
    textOf(join(proc, "meminfo")),
    textOf(join(proc, "pressure/memory")),
    textOf(join(proc, "self/cgroup")),
    access(join(run, OOMD_SOCKET)).then(
      () => true,
      () => false,
    ),
  ])
  const dirs = cgroupDirs(ownCgroup, cgroup)
  const [pressures, limited] = await Promise.all([
    Promise.all(dirs.map((dir) => textOf(join(dir, "memory.pressure")))),
    Promise.all(dirs.map((dir) => limitedRoom(dir, meminfo))),
  ])
  const tightest = limited
    .flat()
    .reduce((worst, room) => (tightness(room) < tightness(worst) ? room : worst), hostRoom(meminfo, oomdRuns))
  return { stalledPercent: Math.max(...[systemPressure, ...pressures].map(fullStallPercent)), ...tightest }
}

const statusField = (status: string, key: string) =>
  Number(new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(status)?.[1] ?? 0)

export const readProcesses = async (): Promise<ReadonlyArray<ProcessUsage>> => {
  const pids = (await readdir(PROC)).filter((name) => /^\d+$/.test(name))
  const statuses = await Promise.all(pids.map((pid) => textOf(join(PROC, pid, "status"))))
  return statuses.flatMap((status, index) =>
    status === ""
      ? []
      : [
          {
            pid: Number(pids[index]),
            parent: statusField(status, "PPid"),
            bytes: (statusField(status, "VmRSS") + statusField(status, "VmSwap")) * 1024,
          },
        ],
  )
}

export const readThreadTmp = async (pids: ReadonlyArray<number>): Promise<ReadonlyMap<number, string>> => {
  const environments = await Promise.all(pids.map((pid) => textOf(join(PROC, String(pid), "environ"))))
  return new Map(
    environments.flatMap((environment, index) => {
      const tmp = /(?:^|\0)TMPDIR=([^\0]+)/.exec(environment)?.[1]
      return tmp === undefined || tmp === process.env["TMPDIR"] ? [] : [[pids[index]!, tmp] as const]
    }),
  )
}

const commandOf = async (pid: number) => {
  const [executable = "", ...args] = (await textOf(join(PROC, String(pid), "cmdline"))).split("\0")
  const command = [basename(executable), ...args].join(" ").replaceAll("`", "'").replaceAll(/\s+/g, " ").trim()
  return command.length > COMMAND_CHARS ? `${command.slice(0, COMMAND_CHARS)}…` : command
}

const totalBytes = (holders: ReadonlyArray<{ readonly bytes: number } | undefined>) =>
  holders.reduce((sum, holder) => sum + (holder?.bytes ?? 0), 0)

export const memoryByThread = (
  processes: ReadonlyArray<ProcessUsage>,
  agents: ReadonlyMap<string, ReadonlySet<number>>,
  threadTmp: ReadonlyMap<number, string>,
): ReadonlyArray<ThreadMemory> => {
  const byPid = new Map(processes.map((process) => [process.pid, process]))
  const children = new Map<number, Array<ProcessUsage>>()
  for (const process of processes) children.set(process.parent, [...(children.get(process.parent) ?? []), process])

  const toolsUnder = (agentPids: ReadonlySet<number>) => {
    const tools = new Map<number, ProcessUsage>()
    const ownTmp = new Set([...agentPids].map((pid) => threadTmp.get(pid)).filter((tmp) => tmp !== undefined))
    const startedByThread = processes.filter(({ pid }) => ownTmp.has(threadTmp.get(pid) ?? ""))
    const unvisited = [...startedByThread, ...[...agentPids].flatMap((pid) => children.get(pid) ?? [])]
    for (let tool = unvisited.pop(); tool !== undefined; tool = unvisited.pop()) {
      if (tools.has(tool.pid) || agentPids.has(tool.pid)) continue
      tools.set(tool.pid, tool)
      unvisited.push(...(children.get(tool.pid) ?? []))
    }
    return [...tools.values()].toSorted((a, b) => b.bytes - a.bytes)
  }

  return [...agents]
    .map(([threadId, agentPids]) => {
      const tools = toolsUnder(agentPids)
      return { threadId, bytes: totalBytes([...agentPids].map((pid) => byPid.get(pid))) + totalBytes(tools), tools }
    })
    .toSorted((a, b) => b.bytes - a.bytes)
}

export const judge = (
  stalledSince: number | null,
  reading: MemoryReading,
  now: number,
): { readonly stalledSince: number | null; readonly shed: boolean } => {
  const since = reading.stalledPercent >= STALL_LIMIT_PERCENT ? (stalledSince ?? now) : null
  if (reading.freeBytes < reserveBytes(reading.capacityBytes)) return { stalledSince: since, shed: true }
  if (since === null || now - since < STALL_HOLD_MS) return { stalledSince: since, shed: false }
  return { stalledSince: now, shed: true }
}

export const heaviestWorthShedding = (
  threads: ReadonlyArray<ThreadMemory>,
  capacityBytes: number,
  freeBytes: number,
): ThreadMemory | undefined => {
  const [heaviest] = threads
  if (heaviest === undefined) return undefined
  const agentsHoldMost = totalBytes(threads) >= (capacityBytes - freeBytes) / 2
  const heaviestRestoresReserve = heaviest.bytes >= reserveBytes(capacityBytes)
  return agentsHoldMost && heaviestRestoresReserve ? heaviest : undefined
}

const size = (bytes: number) =>
  bytes >= GIB ? `${(bytes / GIB).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / MIB))} MB`

export const shedMessage = (memory: ThreadMemory, largestCommand: string) => {
  const largest = memory.tools[0]
  const held = `Stopped to free memory. This machine was about to run out, and this thread's processes held the most: ${size(memory.bytes)}.`
  return largest === undefined || largestCommand === ""
    ? held
    : `${held} The largest was \`${largestCommand}\` at ${size(largest.bytes)}.`
}

const kill = (pid: number) => {
  try {
    process.kill(pid, "SIGKILL")
    return true
  } catch {
    return false
  }
}

export const memoryGuard = (
  runner: Pick<typeof AgentRunner.Service, "isBusy" | "abort">,
  read: Effect.Effect<MemoryReading>,
) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope
    const shedding = new Set<string>()
    let stalledSince: number | null = null
    let restUntil = 0

    const runningAgents = Effect.gen(function* () {
      const byThread = new Map<string, Set<number>>()
      for (const [sessionId, pids] of agentPidsBySession()) {
        const threadId = threadOfSession(sessionId)
        if (shedding.has(threadId) || !(yield* runner.isBusy(threadId))) continue
        byThread.set(threadId, new Set([...(byThread.get(threadId) ?? []), ...pids]))
      }
      return byThread
    })

    const shedHeaviest = (reading: MemoryReading) =>
      Effect.gen(function* () {
        const agents = yield* runningAgents
        if (agents.size === 0) return false
        const processes = yield* Effect.promise(readProcesses)
        const threadTmp = yield* Effect.promise(() => readThreadTmp(processes.map(({ pid }) => pid)))
        const threads = memoryByThread(processes, agents, threadTmp)
        const victim = heaviestWorthShedding(threads, reading.capacityBytes, reading.freeBytes)
        if (victim === undefined) return false
        const [largest] = victim.tools
        const message = shedMessage(
          victim,
          largest === undefined ? "" : yield* Effect.promise(() => commandOf(largest.pid)),
        )
        if (!(yield* runner.isBusy(victim.threadId))) return true
        for (const tool of victim.tools) kill(tool.pid)
        shedding.add(victim.threadId)
        restUntil = (yield* Clock.currentTimeMillis) + STOP_SETTLE_LIMIT_MS
        const settled = Effect.gen(function* () {
          shedding.delete(victim.threadId)
          restUntil = (yield* Clock.currentTimeMillis) + STALL_HOLD_MS
        })
        yield* runner.abort(victim.threadId, message).pipe(Effect.ensuring(settled), Effect.forkIn(scope))
        yield* Effect.logWarning(
          `memory guard stopped thread ${victim.threadId} holding ${size(victim.bytes)}: ` +
            `${size(reading.freeBytes)} of ${size(reading.capacityBytes)} free, ${reading.stalledPercent}% stalled`,
        )
        return true
      })

    const check = Effect.gen(function* () {
      const reading = yield* read
      const now = yield* Clock.currentTimeMillis
      const verdict = judge(stalledSince, reading, now)
      stalledSince = verdict.stalledSince
      if (!verdict.shed || now < restUntil) return
      if (!(yield* shedHeaviest(reading))) restUntil = now + REST_AFTER_NOTHING_TO_SHED_MS
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("memory guard check failed", cause)))

    yield* Effect.schedule(check, Schedule.spaced(CHECK_INTERVAL)).pipe(Effect.forkScoped)
  })

export const memoryGuardLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    if (process.platform !== "linux") return
    yield* memoryGuard(
      yield* AgentRunner,
      Effect.promise(() => readMemory(linuxMemoryFiles)),
    )
  }),
)

import { access, readdir, readFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { Clock, Effect, Layer } from "effect"
import { threadOfSession } from "./agents/provider.ts"
import { AgentRunner } from "./services/AgentRunner.ts"
import { agentPidsBySession } from "./services/Ports.ts"

const GIB = 1024 ** 3
const MIB = 1024 ** 2
export const STALL_LIMIT_PERCENT = 40
export const STALL_HOLD_MS = 2_000
export const STALL_FADE_MS = 10_000
export const STOP_SETTLE_LIMIT_MS = 60_000
export const KILL_RELIEF_MS = 5_000
const KILL_EXIT_MS = 1_500
const RELIEF_SPAN_MS = 2_000
const STALL_AVERAGE_MS = 10_000
const CHECK_INTERVAL_MS = 1_000
const LONGEST_FREEZE_MS = 10_000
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

export const linuxMemoryFiles: MemoryFiles = { proc: PROC, cgroup: "/sys/fs/cgroup", run: "/run" }

interface Room {
  readonly freeBytes: number
  readonly capacityBytes: number
}

interface Usage {
  readonly memory: Room
  readonly swap: Room
}

export interface MemoryReading extends Room {
  readonly stalledPercent: number
}

type Shortage = "free" | "stall"

interface ProcessKill {
  readonly at: number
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

const withSwap = ({ memory, swap }: Usage): Room => ({
  freeBytes: memory.freeBytes + swap.freeBytes,
  capacityBytes: memory.capacityBytes + swap.capacityBytes,
})

const hostUsage = (meminfo: string): Usage => ({
  memory: { freeBytes: kilobytes(meminfo, "MemAvailable"), capacityBytes: kilobytes(meminfo, "MemTotal") },
  swap: { freeBytes: kilobytes(meminfo, "SwapFree"), capacityBytes: kilobytes(meminfo, "SwapTotal") },
})

const aboveOomd = ({ freeBytes, capacityBytes }: Room): Room => ({
  freeBytes: Math.max(0, freeBytes - capacityBytes * OOMD_KILLS_BELOW),
  capacityBytes: capacityBytes * (1 - OOMD_KILLS_BELOW),
})

const limitedUsage = async (dir: string, meminfo: string): Promise<ReadonlyArray<Usage>> => {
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
  return [
    {
      memory: { freeBytes: Math.max(0, max - Number(current) + reclaimableCache), capacityBytes: max },
      swap:
        swapMax === Infinity
          ? hostUsage(meminfo).swap
          : { freeBytes: Math.max(0, swapMax - Number(swapCurrent)), capacityBytes: swapMax },
    },
  ]
}

const readUsage = async ({ proc, cgroup }: Pick<MemoryFiles, "proc" | "cgroup">) => {
  const [meminfo, ownCgroup] = await Promise.all([textOf(join(proc, "meminfo")), textOf(join(proc, "self/cgroup"))])
  const dirs = cgroupDirs(ownCgroup, cgroup)
  const limited = await Promise.all(dirs.map((dir) => limitedUsage(dir, meminfo)))
  return { dirs, host: hostUsage(meminfo), limited: limited.flat() }
}

export const readPhysicalMemory = async (files: Pick<MemoryFiles, "proc" | "cgroup">): Promise<Room> => {
  const { host, limited } = await readUsage(files)
  return limited
    .map(({ memory }) => memory)
    .reduce((least, room) => (room.freeBytes < least.freeBytes ? room : least), host.memory)
}

export const readMemory = async (files: MemoryFiles): Promise<MemoryReading> => {
  const [{ dirs, host, limited }, systemPressure, oomdRuns] = await Promise.all([
    readUsage(files),
    textOf(join(files.proc, "pressure/memory")),
    access(join(files.run, OOMD_SOCKET)).then(
      () => true,
      () => false,
    ),
  ])
  const pressures = await Promise.all(dirs.map((dir) => textOf(join(dir, "memory.pressure"))))
  const hostRoom = withSwap(
    oomdRuns && host.swap.capacityBytes > 0 ? { memory: aboveOomd(host.memory), swap: aboveOomd(host.swap) } : host,
  )
  const tightest = limited
    .map(withSwap)
    .reduce((worst, room) => (tightness(room) < tightness(worst) ? room : worst), hostRoom)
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

const belowReserve = (reading: MemoryReading) => reading.freeBytes < reserveBytes(reading.capacityBytes)

export const judge = (
  stalledSince: number | null,
  reading: MemoryReading,
  now: number,
): { readonly stalledSince: number | null; readonly shortage: Shortage | null } => {
  const since = reading.stalledPercent >= STALL_LIMIT_PERCENT ? (stalledSince ?? now) : null
  if (belowReserve(reading)) return { stalledSince: since, shortage: "free" }
  if (since === null || now - since < STALL_HOLD_MS) return { stalledSince: since, shortage: null }
  return { stalledSince: now, shortage: "stall" }
}

export const shortageSince = (kill: ProcessKill, reading: MemoryReading, now: number): Shortage | null => {
  if (belowReserve(reading)) return "free"
  const weightFromBefore = Math.exp((kill.at - now) / STALL_AVERAGE_MS)
  const stalledSinceKill = (reading.stalledPercent - kill.stalledPercent * weightFromBefore) / (1 - weightFromBefore)
  return stalledSinceKill >= STALL_LIMIT_PERCENT ? "stall" : null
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

const reasons = {
  free: "This machine was about to run out",
  stall: "This machine was stalled waiting on memory",
} satisfies Record<Shortage, string>

const stopMessage = (shortage: Shortage, memory: ThreadMemory, largestCommand: string) => {
  const largest = memory.tools[0]
  const held = `Stopped to free memory. ${reasons[shortage]}, and this thread's processes held the most: ${size(memory.bytes)}.`
  return largest === undefined || largestCommand === ""
    ? held
    : `${held} The largest was \`${largestCommand}\` at ${size(largest.bytes)}.`
}

const killMessage = (shortage: Shortage, { bytes }: ProcessUsage, command: string) =>
  `HinaCode stopped ${command === "" ? "a process" : `\`${command}\``} to free memory. ${reasons[shortage]}, and the process held ${size(bytes)}. ` +
  "Everything else in this thread is still running. If you need the command again, make it use less memory first."

const logged = (reading: MemoryReading) =>
  `${size(reading.freeBytes)} of ${size(reading.capacityBytes)} free, ${reading.stalledPercent}% stalled`

const kill = (pid: number) => {
  try {
    process.kill(pid, "SIGKILL")
    return true
  } catch {
    return false
  }
}

const monotonicMillis = Effect.map(Clock.monotonicTimeNanos, (nanos) => Number(nanos) / 1_000_000)

export const memoryGuard = (
  runner: Pick<typeof AgentRunner.Service, "isBusy" | "isStopping" | "abort" | "steerWhen">,
  read: Effect.Effect<MemoryReading>,
) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope
    const shedding = new Set<string>()
    let stalledSince: number | null = null
    let startedAt = yield* monotonicMillis
    let nextCheckAt = startedAt
    let readTook = 0
    let restUntil = startedAt
    let stallFadesAt = startedAt
    let lastKill: ProcessKill | null = null

    const awaitRelief = (at: number, stalledPercent: number) => {
      lastKill = { at, stalledPercent }
      restUntil = at + KILL_RELIEF_MS
      stallFadesAt = at + STALL_FADE_MS
      readTook = 0
    }

    const runningAgents = Effect.gen(function* () {
      const byThread = new Map<string, Set<number>>()
      for (const [sessionId, pids] of agentPidsBySession()) {
        const threadId = threadOfSession(sessionId)
        if (shedding.has(threadId) || !(yield* runner.isBusy(threadId))) continue
        byThread.set(threadId, new Set([...(byThread.get(threadId) ?? []), ...pids]))
      }
      return byThread
    })

    const heaviestThread = (reading: MemoryReading) =>
      Effect.gen(function* () {
        const agents = yield* runningAgents
        if (agents.size === 0) return undefined
        const processes = yield* Effect.promise(readProcesses)
        const threadTmp = yield* Effect.promise(() => readThreadTmp(processes.map(({ pid }) => pid)))
        const threads = memoryByThread(processes, agents, threadTmp)
        return heaviestWorthShedding(threads, reading.capacityBytes, reading.freeBytes)
      })

    const killProcess = (threadId: string, largest: ProcessUsage, text: string, reading: MemoryReading) =>
      Effect.gen(function* () {
        kill(largest.pid)
        awaitRelief(yield* monotonicMillis, reading.stalledPercent)
        const when = Effect.all([runner.isBusy(threadId), runner.isStopping(threadId)]).pipe(
          Effect.map(([busy, stopping]) => busy && !stopping),
        )
        yield* runner.steerWhen({ threadId, text, attachments: [], when, priority: "next" }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("memory guard could not tell a thread about its process", cause),
          ),
          Effect.forkIn(scope),
        )
        yield* Effect.logWarning(
          `memory guard killed process ${largest.pid} of thread ${threadId} holding ${size(largest.bytes)}: ${logged(reading)}`,
        )
      })

    const stopThread = ({ threadId, bytes, tools }: ThreadMemory, message: string, reading: MemoryReading) =>
      Effect.gen(function* () {
        for (const tool of tools) kill(tool.pid)
        shedding.add(threadId)
        restUntil = (yield* monotonicMillis) + STOP_SETTLE_LIMIT_MS
        const settled = Effect.gen(function* () {
          shedding.delete(threadId)
          restUntil = (yield* monotonicMillis) + STALL_FADE_MS
          stallFadesAt = restUntil
        })
        yield* runner.abort(threadId, message).pipe(Effect.ensuring(settled), Effect.forkIn(scope))
        yield* Effect.logWarning(`memory guard stopped thread ${threadId} holding ${size(bytes)}: ${logged(reading)}`)
      })

    const shed = (reading: MemoryReading, shortage: Shortage, killWasNotEnough: boolean) =>
      Effect.gen(function* () {
        const victim = yield* heaviestThread(reading)
        if (victim === undefined) {
          restUntil = (yield* monotonicMillis) + REST_AFTER_NOTHING_TO_SHED_MS
          return "nothing to shed"
        }
        const [largest] = victim.tools
        const command = largest === undefined ? "" : yield* Effect.promise(() => commandOf(largest.pid))
        if (!(yield* runner.isBusy(victim.threadId))) return "turn ended"
        const largestRestoresReserve = largest !== undefined && largest.bytes >= reserveBytes(reading.capacityBytes)
        if (killWasNotEnough || (!largestRestoresReserve && shortage === "free"))
          yield* stopThread(victim, stopMessage(shortage, victim, command), reading)
        else if (largestRestoresReserve)
          yield* killProcess(victim.threadId, largest, killMessage(shortage, largest, command), reading)
        else awaitRelief(yield* monotonicMillis, reading.stalledPercent)
        return "acted"
      })

    const check = Effect.gen(function* () {
      startedAt = yield* monotonicMillis
      if (startedAt - nextCheckAt > LONGEST_FREEZE_MS) {
        stalledSince = null
        lastKill = null
      }
      const reading = yield* read
      const readAt = yield* monotonicMillis
      readTook = readAt - startedAt
      const settledReading = startedAt < stallFadesAt ? { ...reading, stalledPercent: 0 } : reading
      const verdict = judge(stalledSince, settledReading, startedAt)
      stalledSince = verdict.stalledSince
      if (lastKill !== null && readAt >= lastKill.at + KILL_EXIT_MS && readAt <= restUntil - RELIEF_SPAN_MS)
        lastKill = { at: readAt, stalledPercent: reading.stalledPercent }
      if (startedAt < restUntil) return
      const outlasting = lastKill === null ? null : shortageSince(lastKill, reading, startedAt)
      lastKill = null
      const shortage = outlasting ?? verdict.shortage
      if (shortage === null) return
      const outcome = yield* shed(reading, shortage, outlasting !== null)
      if (outlasting === "stall" && outcome === "turn ended")
        awaitRelief(yield* monotonicMillis, reading.stalledPercent)
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("memory guard check failed", cause)))

    const untilNextCheck = Effect.gen(function* () {
      let now = yield* monotonicMillis
      const straddlesRest = startedAt < restUntil && now + CHECK_INTERVAL_MS + readTook > restUntil
      nextCheckAt = straddlesRest ? Math.max(now, restUntil) : now + CHECK_INTERVAL_MS
      while (now < nextCheckAt) {
        yield* Effect.sleep(Math.ceil(nextCheckAt - now))
        now = yield* monotonicMillis
      }
    })

    yield* check.pipe(Effect.andThen(untilNextCheck), Effect.forever, Effect.forkScoped)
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

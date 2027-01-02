import { execFile } from "node:child_process"
import { readFile, readlink, realpath } from "node:fs/promises"
import { sep } from "node:path"
import { Clock, Context, Deferred, Effect, Fiber, Layer, Schedule, Schema } from "effect"
import type { OpenPort } from "../../shared/domain.ts"
import type { FolderMissingError, NotFoundError, PersistenceError } from "./errors.ts"
import { makeActiveWorkspace } from "./workspace.ts"

export class PortsError extends Schema.TaggedError<PortsError>()("PortsError", {
  message: Schema.String,
}) {}

export interface ProcessInfo {
  readonly pid: number
  readonly command: string
  readonly cwd: string | null
  readonly ancestors: ReadonlyArray<number>
}

export interface ListeningProcess extends ProcessInfo {
  readonly port: number
}

interface Listener {
  readonly pid: number
  readonly command: string
  readonly port: number
}

type RawListeningScanner = (fresh: boolean) => Effect.Effect<ReadonlyArray<ListeningProcess>, PortsError>

export const PORTS_SNAPSHOT_TTL_MS = 1_500

const MAX_ANCESTORS = 64

const ancestorsIn = (parentOf: ReadonlyMap<number, number>) => (pid: number) => {
  const ancestors: Array<number> = []
  for (let parent = parentOf.get(pid); ancestors.length < MAX_ANCESTORS; parent = parentOf.get(parent)) {
    if (parent === undefined || !Number.isInteger(parent) || parent <= 1) break
    ancestors.push(parent)
  }
  return ancestors
}

const uniqueByPortAndPid = (entries: ReadonlyArray<ListeningProcess>) =>
  [...new Map(entries.map((entry) => [`${entry.port}:${entry.pid}`, entry])).values()].toSorted(
    (a, b) => a.port - b.port || a.pid - b.pid,
  )

// FIXME: lsof exits 1 when it cannot read one of the requested pids, and still prints the rest
const exec = (file: string, args: ReadonlyArray<string>) =>
  Effect.callback<string, PortsError>((resume) => {
    execFile(file, args, { timeout: 10_000, killSignal: "SIGKILL" }, (error, stdout) =>
      resume(
        error && typeof error.code !== "number"
          ? Effect.fail(new PortsError({ message: `Could not run ${file}: ${error.message}` }))
          : Effect.succeed(stdout),
      ),
    )
  })

const portOf = (address: string) => Number(address.slice(address.lastIndexOf(":") + 1))

export const parseSs = (text: string): Array<Listener> =>
  text.split("\n").flatMap((line) => {
    const [, , , local = "", , ...users] = line.trim().split(/\s+/)
    const port = portOf(local)
    if (local === "" || !Number.isInteger(port)) return []
    return [...users.join(" ").matchAll(/\("(.*?)",pid=(\d+),fd=\d+\)/g)].map(([, command = "", pid]) => ({
      pid: Number(pid),
      command,
      port,
    }))
  })

const parseLsofFields = (text: string) => {
  const processes: Array<{ pid: number; command: string; names: Array<string> }> = []
  for (const line of text.split("\n")) {
    const value = line.slice(1)
    const current = processes.at(-1)
    if (line.startsWith("p")) processes.push({ pid: Number(value), command: "", names: [] })
    else if (line.startsWith("c") && current) current.command = value
    else if (line.startsWith("n") && current) current.names.push(value)
  }
  return processes
}

const psParentPids = exec("ps", ["-axo", "pid=,ppid="]).pipe(
  Effect.map(
    (text) =>
      new Map(
        text
          .split("\n")
          .map((line) => line.trim().split(/\s+/).map(Number))
          .filter((fields): fields is [number, number] => fields.length === 2 && fields.every(Number.isInteger)),
      ),
  ),
)

const procParentOf = (pid: number) =>
  readFile(`/proc/${pid}/stat`, "utf8").then(
    (stat) => Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]),
    () => undefined,
  )

export const collectProcParents = async (
  pids: ReadonlyArray<number>,
  readParent: (pid: number) => Promise<number | undefined>,
): Promise<ReadonlyMap<number, number>> => {
  const parents = new Map<number, number>()
  const pending = new Map<number, Promise<number | undefined>>()
  const parentOf = (pid: number) => {
    let request = pending.get(pid)
    if (request === undefined) {
      request = readParent(pid)
      pending.set(pid, request)
    }
    return request
  }
  await Promise.all(
    pids.map(async (pid) => {
      const seen = new Set<number>()
      for (let child = pid, depth = 0; child > 1 && depth < MAX_ANCESTORS && !seen.has(child); depth++) {
        seen.add(child)
        const parent = await parentOf(child)
        if (parent === undefined || !Number.isInteger(parent) || parent === child) return
        parents.set(child, parent)
        child = parent
      }
    }),
  )
  return parents
}

const procParentPids = (pids: ReadonlyArray<number>) => Effect.promise(() => collectProcParents(pids, procParentOf))

const attribute = (
  listeners: ReadonlyArray<Listener>,
  parentsOf: (pids: ReadonlyArray<number>) => Effect.Effect<ReadonlyMap<number, number>, PortsError>,
  cwds: (pids: ReadonlyArray<number>) => Effect.Effect<ReadonlyMap<number, string | null>, PortsError>,
) =>
  Effect.gen(function* () {
    if (listeners.length === 0) return []
    const pids = [...new Set(listeners.map(({ pid }) => pid))]
    const [parents, cwdOf] = yield* Effect.all([parentsOf(pids), cwds(pids)], { concurrency: 2 })
    const ancestorsOf = ancestorsIn(parents)
    return uniqueByPortAndPid(
      listeners.map(({ pid, command, port }) => ({
        pid,
        command,
        cwd: cwdOf.get(pid) ?? null,
        ancestors: ancestorsOf(pid),
        port,
      })),
    )
  })

const procCwds = (pids: ReadonlyArray<number>) =>
  Effect.promise(() =>
    Promise.all(
      pids.map((pid) =>
        readlink(`/proc/${pid}/cwd`).then(
          (cwd) => [pid, cwd] as const,
          () => [pid, null] as const,
        ),
      ),
    ),
  ).pipe(Effect.map((entries) => new Map(entries)))

const lsofCwds = (pids: ReadonlyArray<number>) =>
  exec("lsof", ["-a", "-p", pids.join(","), "-d", "cwd", "-Fn"]).pipe(
    Effect.map((text) => new Map(parseLsofFields(text).map(({ pid, names }) => [pid, names[0] ?? null]))),
  )

const TCP_LISTEN = "0A"

export const listeningSockets = (procNetTcp: string) =>
  procNetTcp
    .split("\n")
    .slice(1)
    .flatMap((line) => {
      const [, local, , state, , , , , , inode] = line.trim().split(/\s+/)
      return state === TCP_LISTEN ? [`${local}/${inode}`] : []
    })

type ProcTable = { readonly text: string } | { readonly error: NodeJS.ErrnoException }

export const socketsFingerprint = (tables: ReadonlyArray<ProcTable>): string | null =>
  tables.some((table) => "error" in table && table.error.code !== "ENOENT")
    ? null
    : tables
        .flatMap((table) => ("text" in table ? listeningSockets(table.text) : []))
        .toSorted()
        .join(" ")

const procListeningSockets = Effect.promise(() =>
  Promise.all(
    ["/proc/net/tcp", "/proc/net/tcp6"].map((table) =>
      readFile(table, "utf8").then(
        (text): ProcTable => ({ text }),
        (error: NodeJS.ErrnoException): ProcTable => ({ error }),
      ),
    ),
  ),
).pipe(Effect.map(socketsFingerprint))

let ssForSockets: { readonly key: string; readonly listeners: ReadonlyArray<Listener> } | undefined

const scanSs = exec("ss", ["-Hltnp"]).pipe(Effect.map(parseSs))

const ssListeners = (fresh: boolean) =>
  Effect.gen(function* () {
    const key = yield* procListeningSockets
    if (!fresh && key !== null && ssForSockets?.key === key) return ssForSockets.listeners
    const listeners = yield* scanSs
    if (key !== null) ssForSockets = { key, listeners }
    return listeners
  })

const findListeningPortsWithSs: RawListeningScanner = (fresh) =>
  ssListeners(fresh).pipe(Effect.flatMap((listeners) => attribute(listeners, procParentPids, procCwds)))

const findListeningPortsWithLsof: RawListeningScanner = () =>
  // FIXME: lsof cuts the command name to nine characters unless given +c 0
  exec("lsof", ["-nP", "+c", "0", "-iTCP", "-sTCP:LISTEN", "-Fpcn"]).pipe(
    Effect.map((text) =>
      parseLsofFields(text).flatMap(({ pid, command, names }) =>
        names
          .map(portOf)
          .filter(Number.isInteger)
          .map((port) => ({ pid, command, port })),
      ),
    ),
    Effect.flatMap((listeners) => attribute(listeners, () => psParentPids, lsofCwds)),
  )

const LISTENING_REMOTE = /^(0\.0\.0\.0|\[::\]):0$/

export const parseNetstat = (text: string): Array<{ pid: number; port: number }> =>
  text.split("\n").flatMap((line) => {
    const [protocol, local = "", remote = "", , owner] = line.trim().split(/\s+/)
    const port = portOf(local)
    const pid = Number(owner)
    if (protocol !== "TCP" || !LISTENING_REMOTE.test(remote) || !Number.isInteger(port) || !Number.isInteger(pid)) {
      return []
    }
    return [{ pid, port }]
  })

interface WindowsProcess {
  readonly parent: number
  readonly command: string
}

const WINDOWS_PROCESSES =
  "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.Name }"

const windowsProcesses = exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_PROCESSES]).pipe(
  Effect.map(
    (text) =>
      new Map(
        text.split("\n").flatMap((line): Array<[number, WindowsProcess]> => {
          const [pid, parent, ...name] = line.trim().split(" ")
          return pid && parent ? [[Number(pid), { parent: Number(parent), command: name.join(" ") }]] : []
        }),
      ),
  ),
)

let processesForListeners: { readonly key: string; readonly table: ReadonlyMap<number, WindowsProcess> } | undefined

const windowsProcessesFor = (listenerPids: ReadonlyArray<number>) => {
  const key = [...new Set(listenerPids)].toSorted((a, b) => a - b).join(",")
  if (processesForListeners?.key === key) return Effect.succeed(processesForListeners.table)
  return windowsProcesses.pipe(Effect.tap((table) => Effect.sync(() => (processesForListeners = { key, table }))))
}

const noCwds = () => Effect.succeed(new Map<number, string | null>())

const findListeningPortsWithNetstat: RawListeningScanner = () =>
  Effect.gen(function* () {
    const sockets = parseNetstat(yield* exec("netstat", ["-ano"]))
    if (sockets.length === 0) return []
    const table = yield* windowsProcessesFor(sockets.map(({ pid }) => pid))
    const listeners = sockets.map(({ pid, port }) => ({ pid, port, command: table.get(pid)?.command ?? "" }))
    const parents = new Map([...table].map(([pid, { parent }]) => [pid, parent]))
    return yield* attribute(listeners, () => Effect.succeed(parents), noCwds)
  })

const isInside = (path: string, root: string) =>
  path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)

export const belongsToWorkspace =
  ({
    workspacePath,
    agentPids,
    selfPid,
  }: {
    readonly workspacePath: string | null
    readonly agentPids: ReadonlySet<number>
    readonly selfPid: number
  }) =>
  (proc: ProcessInfo): boolean => {
    if (proc.pid === selfPid || agentPids.has(proc.pid)) return false
    if (proc.ancestors.some((pid) => agentPids.has(pid))) return true
    if (proc.ancestors.includes(selfPid) || workspacePath === null) return false
    return proc.cwd !== null && isInside(proc.cwd, workspacePath)
  }

type PidOf = () => number | undefined

type PidRegistry = Map<string, Set<PidOf>>

const agentPidsBySessionId: PidRegistry = new Map()
const terminalPidsByThread: PidRegistry = new Map()

const register =
  (registry: PidRegistry) =>
  (key: string, pidOf: PidOf): (() => void) => {
    const pids = registry.get(key) ?? new Set()
    pids.add(pidOf)
    registry.set(key, pids)
    return () => {
      pids.delete(pidOf)
      if (pids.size === 0) registry.delete(key)
    }
  }

const livePids = (pids: Iterable<PidOf> = []) =>
  new Set([...pids].map((pidOf) => pidOf()).filter((pid) => pid !== undefined))

export const registerAgentPid = register(agentPidsBySessionId)

export const registerTerminalPid = register(terminalPidsByThread)

export const agentPidsOf = (threadId: string) => livePids(agentPidsBySessionId.get(threadId))

export const agentPidsBySession = (): ReadonlyMap<string, ReadonlySet<number>> =>
  new Map(
    [...agentPidsBySessionId]
      .map(([sessionId, pids]) => [sessionId, livePids(pids)] as const)
      .filter(([, pids]) => pids.size > 0),
  )

const launchedPidsOf = (threadId: string) =>
  livePids([...(agentPidsBySessionId.get(threadId) ?? []), ...(terminalPidsByThread.get(threadId) ?? [])])

export interface CachedScannerOptions<E> {
  readonly scan: (fresh: boolean) => Effect.Effect<ReadonlyArray<ListeningProcess>, E>
  readonly ttlMs: number
  readonly fingerprint?: Effect.Effect<string | null>
}

export const makeCachedScanner = <E>({ scan, ttlMs, fingerprint }: CachedScannerOptions<E>) => {
  let cached:
    | {
        readonly entries: ReadonlyArray<ListeningProcess>
        readonly cachedAt: number
        readonly expiresAt: number
        readonly fingerprint: string | null
      }
    | undefined
  let inFlight:
    | {
        readonly fresh: boolean
        readonly fingerprint: string | null
        readonly deferred: Deferred.Deferred<ReadonlyArray<ListeningProcess>, E>
      }
    | undefined
  let generation = 0
  let scanSeq = 0
  let latestPublishedSeq = 0

  const invalidate = () => {
    generation += 1
    cached = undefined
    inFlight = undefined
  }

  const snapshot = (fresh: boolean): Effect.Effect<ReadonlyArray<ListeningProcess>, E> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const currentFingerprint = !fresh && fingerprint !== undefined ? yield* fingerprint : undefined
      if (
        !fresh &&
        cached !== undefined &&
        now >= cached.cachedAt &&
        now < cached.expiresAt &&
        (fingerprint === undefined || (currentFingerprint !== null && cached.fingerprint === currentFingerprint))
      ) {
        return cached.entries
      }
      if (
        inFlight !== undefined &&
        (!fresh || inFlight.fresh) &&
        (fingerprint === undefined ||
          currentFingerprint === undefined ||
          (currentFingerprint !== null && inFlight.fingerprint === currentFingerprint))
      ) {
        return yield* Deferred.await(inFlight.deferred)
      }
      const deferred = yield* Deferred.make<ReadonlyArray<ListeningProcess>, E>()
      const gen = generation
      const seq = ++scanSeq
      const entry = { fresh, fingerprint: currentFingerprint ?? null, deferred }
      inFlight = entry
      const work = Effect.gen(function* () {
        const fp =
          fingerprint === undefined ? null : currentFingerprint !== undefined ? currentFingerprint : yield* fingerprint
        const entries = yield* scan(fresh)
        return { entries, fp }
      })
      yield* work.pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            if (inFlight === entry) inFlight = undefined
            if (exit._tag === "Success") {
              if (generation === gen && seq > latestPublishedSeq) {
                latestPublishedSeq = seq
                const finishedAt = yield* Clock.currentTimeMillis
                cached = {
                  entries: exit.value.entries,
                  cachedAt: finishedAt,
                  expiresAt: finishedAt + ttlMs,
                  fingerprint: exit.value.fp,
                }
              }
              yield* Deferred.succeed(deferred, exit.value.entries)
            } else {
              yield* Deferred.failCause(deferred, exit.cause)
            }
          }),
        ),
        Effect.forkDetach,
      )
      return yield* Deferred.await(deferred)
    })

  return { snapshot, invalidate }
}

const scanners: Partial<Record<NodeJS.Platform, RawListeningScanner>> = {
  linux: findListeningPortsWithSs,
  darwin: findListeningPortsWithLsof,
  win32: findListeningPortsWithNetstat,
}
const rawScanListening: RawListeningScanner = scanners[process.platform] ?? (() => Effect.succeed([]))
const cachedListening = makeCachedScanner({
  scan: rawScanListening,
  ttlMs: PORTS_SNAPSHOT_TTL_MS,
  ...(process.platform === "linux" ? { fingerprint: procListeningSockets } : {}),
})

const scanListening = (include: (process: ProcessInfo) => boolean, fresh: boolean) =>
  cachedListening.snapshot(fresh).pipe(Effect.map((entries) => entries.filter(include)))

const KILL_GRACE = "3 seconds"
const EXIT_CHECK_INTERVAL = "50 millis"

const signal = (pid: number, name: NodeJS.Signals | 0) => {
  try {
    process.kill(pid, name)
    return true
  } catch {
    return false
  }
}

export class Ports extends Context.Service<
  Ports,
  {
    readonly listForThread: (
      threadId: string,
      options?: { readonly fresh?: boolean },
    ) => Effect.Effect<ReadonlyArray<OpenPort>, PersistenceError | NotFoundError | FolderMissingError | PortsError>
    readonly kill: (pid: number) => Effect.Effect<void, PortsError>
    readonly closeThread: (threadId: string) => Effect.Effect<void>
  }
>()("hinacode/Ports") {}

const exited = (pid: number) =>
  Effect.sync(() => !signal(pid, 0)).pipe(
    Effect.repeat({ until: (gone) => gone, schedule: Schedule.spaced(EXIT_CHECK_INTERVAL) }),
  )

const terminate = (pid: number) =>
  Effect.gen(function* () {
    if (!signal(pid, "SIGTERM")) return yield* new PortsError({ message: `Could not stop process ${pid}` })
    return yield* exited(pid).pipe(
      Effect.timeoutOrElse({ duration: KILL_GRACE, orElse: () => Effect.sync(() => signal(pid, "SIGKILL")) }),
      Effect.forkDetach,
    )
  })

export const stopListenersIn = (folder: string) =>
  Effect.gen(function* () {
    const path = yield* Effect.promise(() => realpath(folder).catch(() => folder))
    const listening = yield* scanListening(
      ({ pid, cwd }) => pid !== process.pid && cwd !== null && isInside(cwd, path),
      true,
    )
    yield* Effect.forEach(
      new Set(listening.map(({ pid }) => pid)),
      (pid) => terminate(pid).pipe(Effect.flatMap(Fiber.join), Effect.ignore),
      { concurrency: "unbounded", discard: true },
    )
    if (listening.length > 0) cachedListening.invalidate()
  }).pipe(Effect.catch((error) => Effect.logWarning("could not stop the listeners in a folder", folder, error)))

const kill = (pid: number) =>
  Effect.gen(function* () {
    const listening = yield* scanListening((proc) => proc.pid === pid, true)
    if (listening.length === 0) {
      return yield* new PortsError({ message: `Process ${pid} is not listening on a port` })
    }
    yield* terminate(pid)
    cachedListening.invalidate()
  })

const make = Effect.gen(function* () {
  const activeWorkspace = yield* makeActiveWorkspace

  const listListening = (threadId: string, workspaceCwd: string | null, fresh: boolean) =>
    Effect.gen(function* () {
      // FIXME: process cwds are resolved paths, and macOS's /tmp is a symlink
      const workspacePath =
        workspaceCwd === null ? null : yield* Effect.promise(() => realpath(workspaceCwd).catch(() => workspaceCwd))
      const listening = yield* scanListening(
        belongsToWorkspace({
          workspacePath,
          agentPids: launchedPidsOf(threadId),
          selfPid: process.pid,
        }),
        fresh,
      )
      return listening.map(({ port, pid, command, cwd }): OpenPort => ({ port, pid, command, cwd }))
    })

  const listForThread = (threadId: string, options?: { readonly fresh?: boolean }) =>
    activeWorkspace(threadId).pipe(
      Effect.flatMap((workspace) => listListening(threadId, workspace.cwd, options?.fresh === true)),
    )

  const listOwnedByThread = (threadId: string) =>
    activeWorkspace(threadId).pipe(
      Effect.flatMap((workspace) => listListening(threadId, workspace.worktreeRemoved ? null : workspace.cwd, true)),
    )

  const closeThread = (threadId: string) =>
    listOwnedByThread(threadId).pipe(
      Effect.flatMap((ports) =>
        Effect.forEach(new Set(ports.map((port) => port.pid)), (pid) => terminate(pid).pipe(Effect.ignore), {
          discard: true,
        }).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (ports.length > 0) cachedListening.invalidate()
            }),
          ),
        ),
      ),
      Effect.catch((error) => Effect.logWarning("could not stop the ports of a thread", threadId, error)),
    )

  return Ports.of({ listForThread, kill, closeThread })
})

export const layer = Layer.effect(Ports, make)

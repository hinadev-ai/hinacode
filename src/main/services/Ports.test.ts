import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Fiber } from "effect"
import { TestClock } from "effect/testing"
import {
  agentPidsBySession,
  agentPidsOf,
  belongsToWorkspace,
  collectProcParents,
  type ListeningProcess,
  listeningSockets,
  makeCachedScanner,
  parseNetstat,
  parseSs,
  PORTS_SNAPSHOT_TTL_MS,
  PortsError,
  registerAgentPid,
  registerTerminalPid,
  socketsFingerprint,
} from "./Ports.ts"

const SS = `LISTEN 0      4096   127.0.0.53%lo:53      0.0.0.0:*
LISTEN 0      511        127.0.0.1:5173    0.0.0.0:* users:(("node",pid=30,fd=21))
LISTEN 0      511             [::]:8080       [::]:* users:(("claude",pid=21,fd=40),("my (dev) srv",pid=22,fd=12))
LISTEN 0      128                *:4000          *:* users:(("python3",pid=40,fd=3))
`

describe("parseSs", () => {
  it("reads every process holding each listening socket, across address families", () => {
    expect(parseSs(SS)).toStrictEqual([
      { pid: 30, command: "node", port: 5173 },
      { pid: 21, command: "claude", port: 8080 },
      { pid: 22, command: "my (dev) srv", port: 8080 },
      { pid: 40, command: "python3", port: 4000 },
    ])
  })
})

const PROC_NET_TCP = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 5230216 1 0000000000000000 100 0 0 10 0
   1: 0100007F:1435 0100007F:A2C4 01 00000000:00000000 00:00000000 00000000  1000        0 5230299 1 0000000000000000 20 4 30 10 -1
   2: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 39232875 1 0000000000000000 100 0 0 10 0
`

describe("listeningSockets", () => {
  it("keys each listening socket by address and inode, skipping connections", () => {
    expect(listeningSockets(PROC_NET_TCP)).toStrictEqual(["0100007F:1435/5230216", "00000000:1F90/39232875"])
  })
})

describe("socketsFingerprint", () => {
  const missing = Object.assign(new Error("no such file"), { code: "ENOENT" })
  const denied = Object.assign(new Error("permission denied"), { code: "EACCES" })

  it("is unavailable when a table could not be read for a reason other than ENOENT", () => {
    expect(socketsFingerprint([{ text: PROC_NET_TCP }, { error: denied }])).toBeNull()
  })

  it("treats an absent table as empty and still fingerprints the rest", () => {
    expect(socketsFingerprint([{ text: PROC_NET_TCP }, { error: missing }])).toBe(
      "00000000:1F90/39232875 0100007F:1435/5230216",
    )
    expect(socketsFingerprint([{ error: missing }, { error: missing }])).toBe("")
  })
})

const NETSTAT = `
使用中連線

  協定   本機位址               外部位址               狀態            PID
  TCP    0.0.0.0:22             0.0.0.0:0              LISTENING       3120
  TCP    127.0.0.1:5173         0.0.0.0:0              ABHÖREN         7788
  TCP    10.10.10.50:22         10.10.10.1:50122       ESTABLISHED     3120
  TCP    [::]:8080              [::]:0                 LISTENING       4412
  TCP    [::1]:9235             [::]:0                 LISTENING       4412
`

describe("parseNetstat", () => {
  it("reads listening sockets in any display language, across address families", () => {
    expect(parseNetstat(NETSTAT)).toStrictEqual([
      { pid: 3120, port: 22 },
      { pid: 7788, port: 5173 },
      { pid: 4412, port: 8080 },
      { pid: 4412, port: 9235 },
    ])
  })
})

describe("belongsToWorkspace", () => {
  const SELF = 10
  const AGENT = 20
  const include = belongsToWorkspace({ workspacePath: "/ws", agentPids: new Set([AGENT]), selfPid: SELF })
  const proc = (pid: number, cwd: string | null, ancestors: ReadonlyArray<number>) => ({
    pid,
    command: `cmd ${pid}`,
    cwd,
    ancestors,
  })

  it("keeps the agent's descendants wherever they run, and processes started inside the workspace", () => {
    expect(include(proc(22, "/tmp", [21, AGENT, SELF]))).toBe(true)
    expect(include(proc(30, "/ws/app", []))).toBe(true)
  })

  it("leaves out HinaCode, the agent itself, HinaCode's other children and processes outside the workspace", () => {
    expect(include(proc(SELF, "/ws", []))).toBe(false)
    expect(include(proc(AGENT, "/ws", [SELF]))).toBe(false)
    expect(include(proc(11, "/ws", [SELF]))).toBe(false)
    expect(include(proc(40, "/elsewhere", []))).toBe(false)
    expect(include(proc(41, "/ws-sibling", []))).toBe(false)
    expect(include(proc(42, null, []))).toBe(false)
  })

  it("keeps only the agent's descendants when the thread has no workspace of its own", () => {
    const agentOnly = belongsToWorkspace({ workspacePath: null, agentPids: new Set([AGENT]), selfPid: SELF })
    expect(agentOnly(proc(22, "/tmp", [21, AGENT, SELF]))).toBe(true)
    expect(agentOnly(proc(30, "/ws/app", []))).toBe(false)
  })
})

describe("agent pid registry", () => {
  it("lists live agent processes by session and leaves terminal shells out", () => {
    const unregister = [
      registerAgentPid("registry-thread", () => 101),
      registerAgentPid("registry-thread:agent:a", () => 102),
      registerAgentPid("registry-thread:agent:a", () => undefined),
      registerAgentPid("registry-exited", () => undefined),
      registerTerminalPid("registry-thread", () => 103),
    ]

    expect([...agentPidsOf("registry-thread")]).toStrictEqual([101])
    expect([...agentPidsBySession()].filter(([sessionId]) => sessionId.startsWith("registry-"))).toStrictEqual([
      ["registry-thread", new Set([101])],
      ["registry-thread:agent:a", new Set([102])],
    ])

    unregister.forEach((release) => release())
    expect([...agentPidsBySession().keys()].filter((sessionId) => sessionId.startsWith("registry-"))).toStrictEqual([])
  })
})

describe("collectProcParents", () => {
  it("memoizes shared ancestor /proc stat lookups across concurrent pids", async () => {
    const tree = new Map<number, number>([
      [401, 300],
      [402, 300],
      [403, 300],
      [404, 300],
      [300, 200],
      [200, 100],
      [100, 1],
    ])
    const reads = new Map<number, number>()
    const parents = await collectProcParents([401, 402, 403, 404], async (pid) => {
      reads.set(pid, (reads.get(pid) ?? 0) + 1)
      await Promise.resolve()
      return tree.get(pid)
    })

    expect(parents).toStrictEqual(tree)
    expect(reads.get(300)).toBe(1)
    expect(reads.get(200)).toBe(1)
    expect(reads.get(100)).toBe(1)
  })

  it("stops on cycles and missing pids without re-reading them", async () => {
    const reads = new Map<number, number>()
    const parents = await collectProcParents([10, 11, 20], async (pid) => {
      reads.set(pid, (reads.get(pid) ?? 0) + 1)
      if (pid === 10) return 11
      if (pid === 11) return 10
      return undefined
    })

    expect(parents.get(10)).toBe(11)
    expect(parents.get(11)).toBe(10)
    expect(parents.has(20)).toBe(false)
    expect(reads.get(10)).toBe(1)
    expect(reads.get(11)).toBe(1)
    expect(reads.get(20)).toBe(1)
  })
})

const sampleListener = (port: number): ListeningProcess => ({
  pid: port,
  command: "node",
  cwd: "/ws",
  ancestors: [],
  port,
})

describe("makeCachedScanner", () => {
  it.effect("deduplicates concurrent scans, caches within TTL, and re-scans after expiry or invalidation", () =>
    Effect.gen(function* () {
      let scans = 0
      const gate = yield* Deferred.make<void>()
      const scanner = makeCachedScanner({
        ttlMs: PORTS_SNAPSHOT_TTL_MS,
        scan: () =>
          Effect.gen(function* () {
            const current = ++scans
            if (current === 1) yield* Deferred.await(gate)
            return [sampleListener(3000 + current)]
          }),
      })

      const concurrent = yield* Effect.forkDetach(
        Effect.all(
          [scanner.snapshot(false), scanner.snapshot(false), scanner.snapshot(false), scanner.snapshot(false)],
          { concurrency: "unbounded" },
        ),
      )
      yield* Effect.yieldNow
      yield* Deferred.succeed(gate, undefined)
      const firstBatch = yield* Fiber.await(concurrent)
      expect(firstBatch._tag).toBe("Success")
      expect(scans).toBe(1)

      expect(yield* scanner.snapshot(false)).toStrictEqual([sampleListener(3001)])
      expect(scans).toBe(1)

      yield* TestClock.adjust("1600 millis")
      expect(yield* scanner.snapshot(false)).toStrictEqual([sampleListener(3002)])
      expect(scans).toBe(2)

      expect(yield* scanner.snapshot(true)).toStrictEqual([sampleListener(3003)])
      expect(scans).toBe(3)

      scanner.invalidate()
      expect(yield* scanner.snapshot(false)).toStrictEqual([sampleListener(3004)])
      expect(scans).toBe(4)
    }),
  )

  it.effect("re-scans immediately within TTL when socket fingerprint changes, and does not cache failures", () =>
    Effect.gen(function* () {
      let fp = "sock-a"
      let scans = 0
      let shouldFail = false
      const scanner = makeCachedScanner({
        ttlMs: PORTS_SNAPSHOT_TTL_MS,
        fingerprint: Effect.sync(() => fp),
        scan: () =>
          Effect.suspend(() => {
            scans += 1
            if (shouldFail) return Effect.fail(new PortsError({ message: "boom" }))
            return Effect.succeed([sampleListener(4000 + scans)])
          }),
      })

      expect(yield* scanner.snapshot(false)).toStrictEqual([sampleListener(4001)])
      expect(yield* scanner.snapshot(false)).toStrictEqual([sampleListener(4001)])
      expect(scans).toBe(1)

      fp = "sock-b"
      shouldFail = true
      const failed = yield* scanner.snapshot(false).pipe(Effect.flip)
      expect(failed.message).toBe("boom")
      expect(scans).toBe(2)

      shouldFail = false
      expect(yield* scanner.snapshot(false)).toStrictEqual([sampleListener(4003)])
      expect(scans).toBe(3)
    }),
  )

  it.effect("does not let an older slow scan overwrite a newer fresh snapshot", () =>
    Effect.gen(function* () {
      const releaseSlow = yield* Deferred.make<void>()
      const slowStarted = yield* Deferred.make<void>()
      let scans = 0
      const scanner = makeCachedScanner({
        ttlMs: PORTS_SNAPSHOT_TTL_MS,
        scan: (fresh) =>
          Effect.gen(function* () {
            scans += 1
            if (!fresh) {
              yield* Deferred.succeed(slowStarted, undefined)
              yield* Deferred.await(releaseSlow)
              return [sampleListener(5001)]
            }
            return [sampleListener(5002)]
          }),
      })

      const slowFiber = yield* Effect.forkDetach(scanner.snapshot(false))
      yield* Deferred.await(slowStarted)

      const freshResult = yield* scanner.snapshot(true)
      expect(freshResult).toStrictEqual([sampleListener(5002)])

      yield* Deferred.succeed(releaseSlow, undefined)
      expect(yield* Fiber.join(slowFiber)).toStrictEqual([sampleListener(5001)])

      expect(yield* scanner.snapshot(false)).toStrictEqual([sampleListener(5002)])
      expect(scans).toBe(2)
    }),
  )
})

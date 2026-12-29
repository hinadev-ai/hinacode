import { type ChildProcess, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterAll, afterEach, describe, expect, it } from "@effect/vitest"
import { Clock, Deferred, Duration, Effect } from "effect"
import { TestClock } from "effect/testing"
import { vi } from "vitest"
import {
  KILL_RELIEF_MS,
  memoryGuard,
  type MemoryFiles,
  type MemoryReading,
  readMemory,
  readPhysicalMemory,
  readProcesses,
  STALL_HOLD_MS,
  STALL_FADE_MS,
  STALL_LIMIT_PERCENT,
  STOP_SETTLE_LIMIT_MS,
} from "./memoryGuard.ts"
import { registerAgentPid } from "./services/Ports.ts"

const MIB = 1024 ** 2
const GIB = 1024 ** 3
const root = mkdtempSync(join(tmpdir(), "hinacode-memory-guard-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const pressure = (full: number) =>
  `some avg10=${full} avg60=0.00 avg300=0.00 total=0\nfull avg10=${full} avg60=0.00 avg300=0.00 total=0\n`

const meminfo = (kib: { total: number; available: number; swapTotal?: number; swapFree?: number }) =>
  [
    `MemTotal:       ${kib.total} kB`,
    `MemFree:        ${kib.available} kB`,
    `MemAvailable:   ${kib.available} kB`,
    `SwapTotal:      ${kib.swapTotal ?? 0} kB`,
    `SwapFree:       ${kib.swapFree ?? 0} kB`,
    "",
  ].join("\n")

const machine = (name: string, files: Readonly<Record<string, string>>): MemoryFiles => {
  const dir = join(root, name)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return { proc: join(dir, "proc"), cgroup: join(dir, "cgroup"), run: join(dir, "run") }
}

describe("readPhysicalMemory", () => {
  it("counts file cache under a memory limit as free, and leaves swap out", async () => {
    const files = machine("cached", {
      "proc/meminfo": meminfo({ total: 32 * MIB, available: 12 * MIB, swapTotal: 8 * MIB, swapFree: 8 * MIB }),
      "proc/self/cgroup": "0::/app.slice\n",
      "cgroup/app.slice/memory.max": `${18 * GIB}\n`,
      "cgroup/app.slice/memory.current": `${17 * GIB}\n`,
      "cgroup/app.slice/memory.stat": `inactive_file ${6 * GIB}\nactive_file ${2 * GIB}\n`,
      "cgroup/app.slice/memory.swap.max": "max\n",
    })

    expect(await readPhysicalMemory(files)).toStrictEqual({ freeBytes: 9 * GIB, capacityBytes: 18 * GIB })
  })
})

describe("readMemory", () => {
  it("reads the host's free memory and swap, and the worst stall on the way up its cgroups", async () => {
    const files = machine("host", {
      "proc/meminfo": meminfo({ total: 16 * MIB, available: 4 * MIB, swapTotal: 8 * MIB, swapFree: 6 * MIB }),
      "proc/pressure/memory": pressure(12.5),
      "proc/self/cgroup": "0::/user.slice/app.slice/hinacode.service\n",
      "cgroup/user.slice/memory.max": "max\n",
      "cgroup/user.slice/memory.pressure": pressure(3),
      "cgroup/user.slice/app.slice/memory.pressure": pressure(41.2),
      "cgroup/user.slice/app.slice/hinacode.service/memory.pressure": pressure(20),
    })

    expect(await readMemory(files)).toStrictEqual({
      stalledPercent: 41.2,
      freeBytes: 10 * GIB,
      capacityBytes: 24 * GIB,
    })
  })

  it.each([
    { name: "nothing once memory and swap are both past 90%", available: 1, swapFree: 0.5, free: 0 },
    { name: "the swap above its last tenth while memory is past 90%", available: 1, swapFree: 3, free: 2 },
    { name: "the memory above its last tenth while swap is full", available: 5, swapFree: 0, free: 3 },
  ])("counts $name as free where systemd-oomd runs", async ({ name, available, swapFree, free }) => {
    const files = machine(`oomd ${name}`, {
      "proc/meminfo": meminfo({
        total: 20 * MIB,
        available: available * MIB,
        swapTotal: 10 * MIB,
        swapFree: swapFree * MIB,
      }),
      "run/systemd/oom/io.systemd.ManagedOOM": "",
    })

    expect(await readMemory(files)).toStrictEqual({ stalledPercent: 0, freeBytes: free * GIB, capacityBytes: 27 * GIB })
  })

  it("counts all free memory where systemd-oomd runs without swap, since it only acts on pressure there", async () => {
    const files = machine("oomd without swap", {
      "proc/meminfo": meminfo({ total: 20 * MIB, available: 1 * MIB }),
      "run/systemd/oom/io.systemd.ManagedOOM": "",
    })

    expect(await readMemory(files)).toStrictEqual({ stalledPercent: 0, freeBytes: GIB, capacityBytes: 20 * GIB })
  })

  it("reads the room under a cgroup limit that allows no swap", async () => {
    const files = machine("limited", {
      "proc/meminfo": meminfo({ total: 16 * MIB, available: 12 * MIB, swapTotal: 8 * MIB, swapFree: 8 * MIB }),
      "proc/pressure/memory": pressure(0),
      "proc/self/cgroup": "0::/user.slice/hinacode.service\n",
      "cgroup/user.slice/memory.max": `${8 * GIB}\n`,
      "cgroup/user.slice/memory.current": `${7.5 * GIB}\n`,
      "cgroup/user.slice/memory.stat": `anon ${7 * GIB}\ninactive_file ${96 * MIB}\nactive_file ${32 * MIB}\n`,
      "cgroup/user.slice/memory.swap.max": "0\n",
      "cgroup/user.slice/memory.swap.current": "0\n",
    })

    expect(await readMemory(files)).toStrictEqual({ stalledPercent: 0, freeBytes: 0.625 * GIB, capacityBytes: 8 * GIB })
  })

  it("lets a limited cgroup use the host's swap when its own swap is unlimited", async () => {
    const files = machine("container", {
      "proc/meminfo": meminfo({ total: 64 * MIB, available: 48 * MIB, swapTotal: 2 * MIB, swapFree: 1 * MIB }),
      "proc/self/cgroup": "0::/\n",
      "cgroup/memory.max": `${4 * GIB}\n`,
      "cgroup/memory.current": `${3.5 * GIB}\n`,
      "cgroup/memory.stat": "inactive_file 0\nactive_file 0\n",
      "cgroup/memory.swap.max": "max\n",
      "cgroup/memory.pressure": pressure(55),
    })

    expect(await readMemory(files)).toStrictEqual({ stalledPercent: 55, freeBytes: 1.5 * GIB, capacityBytes: 6 * GIB })
  })
})

interface Agent {
  readonly process: ChildProcess
  readonly toolPid: number
  readonly toolExit: Promise<string>
}

const toolScript = (bytes: number) =>
  `const held = Buffer.alloc(${bytes}, 1); process.stdout.write("ready\\n"); setInterval(() => held[0]++, 1000)`

const agentScript = (bytes: number) => `
  const tool = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(toolScript(bytes))}], {
    stdio: ["ignore", "pipe", "ignore"],
  })
  tool.stdout.once("data", () => process.stdout.write("tool " + tool.pid + "\\n"))
  tool.once("exit", (code, signal) => process.stdout.write("exit " + signal + "\\n"))
  setInterval(() => {}, 1000)
`

const signal = (pid: number | undefined, name: NodeJS.Signals | 0) => {
  try {
    return pid !== undefined && process.kill(pid, name)
  } catch {
    return false
  }
}

const detachingAgentScript = (bytes: number) => `
  const shell = require("node:child_process").spawn(
    "sh",
    ["-c", '"$0" -e "$1" & echo "tool $!"', process.execPath, ${JSON.stringify(toolScript(bytes))}],
    { stdio: ["ignore", "pipe", "ignore"] },
  )
  let output = ""
  shell.stdout.on("data", (chunk) => {
    output += chunk
    if (output.includes("ready")) process.stdout.write(/tool \\d+/.exec(output)[0] + "\\n")
  })
  setInterval(() => {}, 1000)
`

const running: Array<ChildProcess> = []
afterEach(() => {
  for (const agent of running.splice(0)) signal(agent.pid === undefined ? undefined : -agent.pid, "SIGKILL")
})

const startAgent = (toolBytes: number, script = agentScript, env = process.env) =>
  new Promise<Agent>((resolve) => {
    const agent = spawn(process.execPath, ["-e", script(toolBytes)], {
      stdio: ["ignore", "pipe", "ignore"],
      detached: true,
      env,
    })
    running.push(agent)
    const lines = (prefix: string) =>
      new Promise<string>((found) => {
        agent.stdout.on("data", (chunk: Buffer) => {
          const line = String(chunk)
            .split("\n")
            .find((text) => text.startsWith(prefix))
          if (line !== undefined) found(line.slice(prefix.length))
        })
      })
    const toolExit = lines("exit ")
    void lines("tool ").then((pid) => resolve({ process: agent, toolPid: Number(pid), toolExit }))
  })

const isAlive = (pid: number | undefined) => signal(pid, 0)

const guarded = (reading: MemoryReading, abort: (threadId: string) => Effect.Effect<void> = () => Effect.void) => {
  const state = {
    reading,
    reads: 0,
    readTakes: 0,
    stopping: false,
    isBusy: (_threadId: string) => true,
    told: [] as Array<{ readonly threadId: string; readonly text: string; readonly priority?: string | undefined }>,
    aborted: [] as Array<{ readonly threadId: string; readonly message: string }>,
  }
  const guard = memoryGuard(
    {
      isBusy: (threadId) => Effect.sync(() => state.isBusy(threadId)),
      isStopping: () => Effect.sync(() => state.stopping),
      steerWhen: ({ threadId, text, priority, when }) =>
        Effect.tap(when, (tells) => Effect.sync(() => void (tells && state.told.push({ threadId, text, priority })))),
      abort: (threadId, message) =>
        Effect.andThen(
          Effect.sync(() => void state.aborted.push({ threadId, message })),
          abort(threadId),
        ),
    },
    Effect.suspend(() => {
      state.reads++
      return Effect.succeed(state.reading).pipe(Effect.delay(state.readTakes))
    }),
  )
  const untilRead = (count: number) =>
    TestClock.adjust("1 second").pipe(
      Effect.andThen(Effect.promise(readProcesses)),
      Effect.repeat({ until: () => state.reads >= count }),
    )
  const untilTold = (count: number) =>
    Effect.promise(() => vi.waitFor(() => expect(state.told).toHaveLength(count), { timeout: 10_000 }))
  const untilAborted = (count: number) =>
    Effect.promise(() => vi.waitFor(() => expect(state.aborted).toHaveLength(count), { timeout: 10_000 }))
  return { state, guard, untilRead, untilTold, untilAborted }
}

const OOMD_LIMIT_PERCENT = 60
const OOMD_HOLD_SECONDS = 10

const pressureOf = (stallEndsAt: () => number, firstUpdate: number) => {
  const averages = [0]
  return (second: number) => {
    const updates = Math.max(0, Math.floor((second - firstUpdate) / 2) + 1)
    while (averages.length <= updates) {
      const until = firstUpdate + (averages.length - 1) * 2
      const stalled = Math.max(0, Math.min(until, stallEndsAt()) - Math.max(0, until - 2)) / 2
      averages.push(averages.at(-1)! * Math.exp(-0.2) + 100 * stalled * (1 - Math.exp(-0.2)))
    }
    return averages[updates]!
  }
}

const oomdKills = (pressure: (second: number) => number) => {
  let above = 0
  for (let second = 0; second < 60; second++) {
    above = pressure(second) > OOMD_LIMIT_PERCENT ? above + 1 : 0
    if (above > OOMD_HOLD_SECONDS) return true
  }
  return false
}

const RELIEF_CHECKS = KILL_RELIEF_MS / 1000
const HOLD_CHECKS = STALL_HOLD_MS / 1000
const FADE_CHECKS = STALL_FADE_MS / 1000

describe.runIf(process.platform === "linux")("memoryGuard", () => {
  it.effect("does not leave a note in the queue of a thread the user is stopping", () =>
    Effect.gen(function* () {
      const agent = yield* Effect.promise(() => startAgent(160 * MIB))
      const unregister = registerAgentPid("stopping", () => agent.process.pid)
      const { state, guard, untilRead } = guarded({
        stalledPercent: 0,
        freeBytes: 20 * MIB,
        capacityBytes: 512 * MIB,
      })
      state.stopping = true

      yield* guard
      yield* untilRead(1)
      state.reading = { stalledPercent: 0, freeBytes: 200 * MIB, capacityBytes: 512 * MIB }
      yield* untilRead(1 + RELIEF_CHECKS + FADE_CHECKS)

      expect(yield* Effect.promise(() => agent.toolExit)).toBe("SIGKILL")
      expect(state.told).toStrictEqual([])
      unregister()
    }).pipe(Effect.scoped),
  )

  it.effect("kills only the largest process of the heaviest thread, and tells its agent why", () =>
    Effect.gen(function* () {
      const [light, heavy] = yield* Effect.promise(() => Promise.all([startAgent(48 * MIB), startAgent(160 * MIB)]))
      const unregister = [
        registerAgentPid("light", () => light!.process.pid),
        registerAgentPid("heavy", () => heavy!.process.pid),
      ]
      const { state, guard, untilRead, untilTold } = guarded({
        stalledPercent: 0,
        freeBytes: 20 * MIB,
        capacityBytes: 512 * MIB,
      })

      yield* guard
      yield* untilRead(1)
      yield* untilTold(1)
      state.reading = { stalledPercent: 0, freeBytes: 200 * MIB, capacityBytes: 512 * MIB }
      yield* untilRead(1 + RELIEF_CHECKS + FADE_CHECKS)

      expect(state.told).toStrictEqual([
        {
          threadId: "heavy",
          text: expect.stringMatching(
            /^HinaCode stopped `node -e const held = Buffer\.alloc\(167772160, 1\); .+…` to free memory\. This machine was about to run out, and the process held \d+ MB\. Everything else in this thread is still running\. If you need the command again, make it use less memory first\.$/,
          ),
          priority: "next",
        },
      ])
      expect(yield* Effect.promise(() => heavy!.toolExit)).toBe("SIGKILL")
      expect(state.aborted).toStrictEqual([])
      expect({ heavyAgent: isAlive(heavy!.process.pid), lightTool: isAlive(light!.toolPid) }).toStrictEqual({
        heavyAgent: true,
        lightTool: true,
      })
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  it.effect("stops the heaviest thread whole when the shortage outlasts the kill", () =>
    Effect.gen(function* () {
      const [light, heavy] = yield* Effect.promise(() => Promise.all([startAgent(100 * MIB), startAgent(160 * MIB)]))
      const unregister = [
        registerAgentPid("light", () => light!.process.pid),
        registerAgentPid("heavy", () => heavy!.process.pid),
      ]
      const { state, guard, untilRead, untilTold, untilAborted } = guarded({
        stalledPercent: 0,
        freeBytes: 10 * MIB,
        capacityBytes: 300 * MIB,
      })

      yield* guard
      yield* untilRead(1)
      yield* untilTold(1)
      expect(yield* Effect.promise(() => heavy!.toolExit)).toBe("SIGKILL")
      yield* untilRead(RELIEF_CHECKS - 1)
      expect(state.aborted).toStrictEqual([])

      yield* untilRead(RELIEF_CHECKS + 2)
      yield* untilAborted(1)
      expect(state.told).toHaveLength(1)
      expect(state.aborted[0]?.threadId).toBe("light")
      expect(state.aborted[0]?.message).toMatch(
        /^Stopped to free memory\. This machine was about to run out, and this thread's processes held the most: \d+ MB\. The largest was `node -e .+…` at \d+ MB\.$/,
      )
      expect(yield* Effect.promise(() => light!.toolExit)).toBe("SIGKILL")
      expect(isAlive(light!.process.pid)).toBe(true)
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  it.effect("says the machine was stalled when that is why it acted", () =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([startAgent(100 * MIB), startAgent(160 * MIB)]))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const { state, guard, untilRead, untilTold, untilAborted } = guarded({
        stalledPercent: STALL_LIMIT_PERCENT + 20,
        freeBytes: 100 * MIB,
        capacityBytes: 400 * MIB,
      })

      yield* guard
      yield* untilRead(HOLD_CHECKS + 1)
      yield* untilTold(1)
      yield* untilRead(HOLD_CHECKS + 1 + RELIEF_CHECKS + 1)
      yield* untilAborted(1)

      const reason = "This machine was stalled waiting on memory, and"
      expect(state.told[0]?.text).toContain(reason)
      expect(state.aborted[0]?.message).toContain(reason)
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  it.effect.each([0.5, 1, 1.5, 2])(
    "finishes both steps of a sudden full stall before systemd-oomd acts, with pressure first updated at %s s",
    (firstUpdate) =>
      Effect.gen(function* () {
        const agents = yield* Effect.promise(() => Promise.all([startAgent(100 * MIB), startAgent(160 * MIB)]))
        const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
        const { state, guard, untilRead, untilTold, untilAborted } = guarded({
          stalledPercent: 0,
          freeBytes: 100 * MIB,
          capacityBytes: 400 * MIB,
        })
        const unrelieved = pressureOf(() => Infinity, firstUpdate)
        const advance = Effect.suspend(() => {
          state.reading = { ...state.reading, stalledPercent: unrelieved(state.reads) }
          return untilRead(state.reads + 1)
        })

        yield* guard
        yield* advance.pipe(Effect.repeat({ until: () => unrelieved(state.reads - 1) >= STALL_LIMIT_PERCENT }))
        for (let check = 0; check < HOLD_CHECKS; check++) yield* advance
        yield* untilTold(1)
        for (let check = 0; check <= RELIEF_CHECKS; check++) yield* advance
        yield* untilAborted(1)

        expect(oomdKills(unrelieved)).toBe(true)
        expect(oomdKills(pressureOf(() => state.reads, firstUpdate))).toBe(false)
        for (const release of unregister) release()
      }).pipe(Effect.scoped),
  )

  it.effect.each([0.5, 1, 1.5, 2])(
    "leaves threads alone through a five second full stall, with pressure first updated at %s s",
    (firstUpdate) =>
      Effect.gen(function* () {
        const agent = yield* Effect.promise(() => startAgent(160 * MIB))
        const unregister = registerAgentPid("building", () => agent.process.pid)
        const { state, guard, untilRead } = guarded({
          stalledPercent: 0,
          freeBytes: 100 * MIB,
          capacityBytes: 400 * MIB,
        })
        const spike = pressureOf(() => 5, firstUpdate)

        yield* guard
        for (let second = 0; second < 20; second++) {
          state.reading = { ...state.reading, stalledPercent: spike(second) }
          yield* untilRead(state.reads + 1)
        }

        expect({ told: state.told, aborted: state.aborted }).toStrictEqual({ told: [], aborted: [] })
        expect(isAlive(agent.toolPid)).toBe(true)
        unregister()
      }).pipe(Effect.scoped),
  )

  it.effect.each([
    { stallSeconds: 8, stopped: 0 },
    { stallSeconds: Infinity, stopped: 1 },
  ])(
    "stops a thread of small processes $stopped times when a full stall lasts $stallSeconds s",
    ({ stallSeconds, stopped }) =>
      Effect.gen(function* () {
        const agent = yield* Effect.promise(() => startAgent(16 * MIB))
        const unregister = registerAgentPid("workers", () => agent.process.pid)
        const { state, guard, untilRead } = guarded({
          stalledPercent: 0,
          freeBytes: 800 * MIB,
          capacityBytes: 900 * MIB,
        })
        const pressure = pressureOf(() => stallSeconds, 1)

        yield* guard
        for (let second = 0; second < 18; second++) {
          state.reading = { ...state.reading, stalledPercent: pressure(second) }
          yield* untilRead(state.reads + 1)
        }

        expect(state.told).toStrictEqual([])
        expect(state.aborted).toHaveLength(stopped)
        unregister()
      }).pipe(Effect.scoped),
  )

  it.effect("stops the thread when the stall delays the first reading after a kill past the relief", () =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([startAgent(100 * MIB), startAgent(160 * MIB)]))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const { state, guard, untilRead, untilTold, untilAborted } = guarded({
        stalledPercent: 75,
        freeBytes: 100 * MIB,
        capacityBytes: 400 * MIB,
      })

      yield* guard
      yield* untilRead(HOLD_CHECKS + 1)
      yield* untilTold(1)
      state.readTakes = KILL_RELIEF_MS
      yield* untilRead(HOLD_CHECKS + 2)
      state.readTakes = 0
      yield* untilRead(HOLD_CHECKS + 3)
      yield* untilAborted(1)

      expect(state.told).toHaveLength(1)
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  it.effect("does not stop a thread on a reading from before the recovery that arrives after the relief", () =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([startAgent(100 * MIB), startAgent(160 * MIB)]))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const { state, guard, untilRead, untilTold } = guarded({
        stalledPercent: 75,
        freeBytes: 100 * MIB,
        capacityBytes: 400 * MIB,
      })

      yield* guard
      yield* untilRead(HOLD_CHECKS + 1)
      yield* untilTold(1)
      state.readTakes = KILL_RELIEF_MS - 1_000
      yield* untilRead(HOLD_CHECKS + 2)
      state.readTakes = 0
      for (let second = KILL_RELIEF_MS / 1000; second < 15; second++) {
        state.reading = { ...state.reading, stalledPercent: 75 * Math.exp(-(second - 1) / 10) }
        yield* untilRead(state.reads + 1)
      }

      expect(state.told).toHaveLength(1)
      expect(state.aborted).toStrictEqual([])
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  it.effect.each([600, 800])("judges the relief as soon as it is over when a reading takes %s ms", (readTakes) =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([startAgent(100 * MIB), startAgent(160 * MIB)]))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const { state, guard, untilRead, untilTold } = guarded({
        stalledPercent: 75,
        freeBytes: 100 * MIB,
        capacityBytes: 400 * MIB,
      })

      yield* guard
      yield* untilRead(HOLD_CHECKS + 1)
      yield* untilTold(1)
      state.readTakes = readTakes
      yield* TestClock.adjust("1 second")
      yield* TestClock.adjust(KILL_RELIEF_MS - 1_000 + readTakes)
      yield* Effect.promise(() => vi.waitFor(() => expect(state.aborted).toHaveLength(1), { timeout: 3_000 }))
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  const HOUR_MS = 3_600_000
  it.effect.each([
    { change: "jumps an hour ahead", by: HOUR_MS, recovers: true, stopped: 0 },
    { change: "is set back an hour", by: -HOUR_MS, recovers: false, stopped: 1 },
  ])("stops $stopped threads when the wall clock $change after a kill", ({ by, recovers, stopped }) =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([startAgent(100 * MIB), startAgent(160 * MIB)]))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const { state, guard, untilRead, untilTold } = guarded({
        stalledPercent: 75,
        freeBytes: 100 * MIB,
        capacityBytes: 400 * MIB,
      })
      const clock = yield* Clock.Clock
      let shift = 0
      const shifted = {
        ...clock,
        currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe() + shift,
        currentTimeMillis: Effect.sync(() => clock.currentTimeMillisUnsafe() + shift),
      }

      yield* guard.pipe(Effect.provideService(Clock.Clock, shifted))
      yield* untilRead(HOLD_CHECKS + 1)
      yield* untilTold(1)
      shift = by
      for (let second = 1; second <= RELIEF_CHECKS + 1; second++) {
        if (recovers) state.reading = { ...state.reading, stalledPercent: 75 * Math.exp(-second / 10) }
        yield* untilRead(state.reads + 1)
      }

      expect(state.told).toHaveLength(1)
      expect(state.aborted).toHaveLength(stopped)
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  it.effect("starts over when the process was frozen between two readings", () =>
    Effect.gen(function* () {
      const agent = yield* Effect.promise(() => startAgent(160 * MIB))
      const unregister = registerAgentPid("paused", () => agent.process.pid)
      const { state, guard, untilRead } = guarded({
        stalledPercent: 75,
        freeBytes: 100 * MIB,
        capacityBytes: 400 * MIB,
      })
      const clock = yield* Clock.Clock
      let frozenMs = 0
      const freezing = {
        ...clock,
        currentTimeMillis: Effect.sync(() => clock.currentTimeMillisUnsafe() + frozenMs),
        monotonicTimeNanos: Effect.sync(() => clock.monotonicTimeNanosUnsafe() + BigInt(frozenMs) * 1_000_000n),
      }

      yield* guard.pipe(Effect.provideService(Clock.Clock, freezing))
      yield* untilRead(1)
      frozenMs = 20_000
      yield* untilRead(2)
      state.reading = { ...state.reading, stalledPercent: 0 }
      yield* untilRead(5)

      expect({ told: state.told, aborted: state.aborted }).toStrictEqual({ told: [], aborted: [] })
      unregister()
    }).pipe(Effect.scoped),
  )

  it.effect.each([5_100, 9_500, 12_000])("still takes both steps when every reading takes %s ms", (readTakes) =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([startAgent(100 * MIB), startAgent(160 * MIB)]))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const { state, guard, untilRead, untilTold, untilAborted } = guarded({
        stalledPercent: 75,
        freeBytes: 100 * MIB,
        capacityBytes: 400 * MIB,
      })
      state.readTakes = readTakes

      yield* guard
      yield* untilRead(3)
      yield* untilTold(1)
      yield* untilRead(6)
      yield* untilAborted(1)

      expect(state.told).toHaveLength(1)
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  it.effect("keeps the reading at the end of the relief when timers fire a fraction early", () =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([startAgent(100 * MIB), startAgent(160 * MIB)]))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const { state, guard, untilRead, untilTold } = guarded({
        stalledPercent: 75,
        freeBytes: 100 * MIB,
        capacityBytes: 400 * MIB,
      })
      const clock = yield* Clock.Clock
      const early = {
        ...clock,
        sleep: (duration: Duration.Duration) =>
          clock.sleep(Duration.millis(Math.max(0.1, Duration.toMillis(duration) - 0.9))),
      }

      yield* guard.pipe(Effect.provideService(Clock.Clock, early))
      yield* untilRead(HOLD_CHECKS + 1)
      yield* untilTold(1)
      state.readTakes = 300
      yield* untilRead(HOLD_CHECKS + 2)
      yield* TestClock.adjust(KILL_RELIEF_MS - 1_000 + 2 * state.readTakes - 100)
      yield* Effect.promise(() => vi.waitFor(() => expect(state.aborted).toHaveLength(1), { timeout: 3_000 }))
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  const afterStall = (second: number) => {
    const updates = Math.floor(second / 2)
    return updates === 0 ? 75 : (75 * Math.exp(-0.2) + 100 * (1 - Math.exp(-0.2))) * Math.exp(-0.2 * (updates - 1))
  }

  it.effect("forgets a kill from before the process was frozen", () =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([startAgent(100 * MIB), startAgent(160 * MIB)]))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const { state, guard, untilRead, untilTold } = guarded({
        stalledPercent: 75,
        freeBytes: 100 * MIB,
        capacityBytes: 400 * MIB,
      })
      const clock = yield* Clock.Clock
      let frozenMs = 0
      const freezing = {
        ...clock,
        monotonicTimeNanos: Effect.sync(() => clock.monotonicTimeNanosUnsafe() + BigInt(frozenMs) * 1_000_000n),
      }

      yield* guard.pipe(Effect.provideService(Clock.Clock, freezing))
      yield* untilRead(HOLD_CHECKS + 1)
      yield* untilTold(1)
      frozenMs = 20_000
      yield* untilRead(HOLD_CHECKS + 2)
      state.reading = { ...state.reading, stalledPercent: 0 }
      yield* untilRead(HOLD_CHECKS + 5)

      expect(state.told).toHaveLength(1)
      expect(state.aborted).toStrictEqual([])
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  it.effect("spares the thread when readings were slow only until the kill", () =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([startAgent(100 * MIB), startAgent(160 * MIB)]))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const { state, guard, untilRead, untilTold } = guarded({
        stalledPercent: 60,
        freeBytes: 100 * MIB,
        capacityBytes: 400 * MIB,
      })
      state.readTakes = 5_100

      yield* guard
      yield* untilRead(2)
      yield* TestClock.adjust(state.readTakes)
      yield* untilTold(1)
      state.readTakes = 0
      for (let second = 1; second <= RELIEF_CHECKS + 2; second++) {
        state.reading = { ...state.reading, stalledPercent: 80 * Math.exp(-(second - 1) / 10) }
        yield* TestClock.adjust("1 second")
        yield* Effect.promise(readProcesses)
      }

      expect(state.told).toHaveLength(1)
      expect(state.aborted).toStrictEqual([])
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  it.effect.each([
    { case: "the stall goes on", recovers: false, within: RELIEF_CHECKS + 1, stopped: ["next"] },
    { case: "the stall ends with that turn", recovers: true, within: 12, stopped: [] },
  ])(
    "stops $stopped after the thread to stop ended its own turn during the scan, when $case",
    ({ recovers, within, stopped }) =>
      Effect.gen(function* () {
        const agents = yield* Effect.promise(() =>
          Promise.all([startAgent(200 * MIB), startAgent(140 * MIB), startAgent(80 * MIB)]),
        )
        const unregister = ["killed", "ending", "next"].map((id, index) =>
          registerAgentPid(id, () => agents[index]!.process.pid),
        )
        const { state, guard, untilRead, untilTold } = guarded({
          stalledPercent: 75,
          freeBytes: 200 * MIB,
          capacityBytes: 400 * MIB,
        })

        yield* guard
        yield* untilRead(HOLD_CHECKS + 1)
        yield* untilTold(1)
        const asked: Array<string> = []
        state.isBusy = (threadId) => {
          asked.push(threadId)
          return threadId !== "ending" || asked.filter((id) => id === "ending").length === 1
        }
        yield* untilRead(state.reads + RELIEF_CHECKS)
        yield* Effect.promise(() =>
          vi.waitFor(() => expect(asked.filter((id) => id === "ending")).toHaveLength(2), { timeout: 10_000 }),
        )
        for (let second = 1; second <= within; second++) {
          if (recovers) state.reading = { ...state.reading, stalledPercent: afterStall(second) }
          yield* untilRead(state.reads + 1)
        }
        yield* Effect.promise(() =>
          vi.waitFor(() => expect(state.aborted.map(({ threadId }) => threadId)).toStrictEqual(stopped), {
            timeout: 3_000,
          }),
        )

        expect(state.told).toHaveLength(1)
        for (const release of unregister) release()
      }).pipe(Effect.scoped),
  )

  it.effect("does not blame a second process for a stall that ended with the first kill", () =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([startAgent(100 * MIB), startAgent(160 * MIB)]))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const { state, guard, untilRead, untilTold } = guarded({
        stalledPercent: 75,
        freeBytes: 100 * MIB,
        capacityBytes: 400 * MIB,
      })

      yield* guard
      yield* untilRead(HOLD_CHECKS + 1)
      yield* untilTold(1)
      for (let second = 1; second <= FADE_CHECKS + 5; second++) {
        state.reading = { ...state.reading, stalledPercent: 75 * Math.exp(-second / 10) }
        yield* untilRead(state.reads + 1)
      }

      expect(state.told).toHaveLength(1)
      expect(state.aborted).toStrictEqual([])
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  it.effect("kills a tool that left its agent's process tree", () =>
    Effect.gen(function* () {
      const agent = yield* Effect.promise(() =>
        startAgent(160 * MIB, detachingAgentScript, { ...process.env, TMPDIR: join(root, "thread-tmp") }),
      )
      const unregister = registerAgentPid("detached", () => agent.process.pid)
      const detached = (yield* Effect.promise(readProcesses)).find(({ pid }) => pid === agent.toolPid)
      expect(detached?.parent).not.toBe(agent.process.pid)
      const { state, guard, untilRead, untilTold } = guarded({
        stalledPercent: 0,
        freeBytes: 20 * MIB,
        capacityBytes: 400 * MIB,
      })

      yield* guard
      yield* untilRead(1)
      yield* untilTold(1)

      expect(state.told[0]?.threadId).toBe("detached")
      yield* Effect.promise(() => vi.waitFor(() => expect(isAlive(agent.toolPid)).toBe(false), { timeout: 10_000 }))
      unregister()
    }).pipe(Effect.scoped),
  )

  it.effect("rests after stopping a thread until that stop settles and the hold passes", () =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([0, 1, 2].map(() => startAgent(100 * MIB))))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const stopSettles = yield* Deferred.make<void>()
      const { state, guard, untilRead, untilTold, untilAborted } = guarded(
        { stalledPercent: 0, freeBytes: 10 * MIB, capacityBytes: 150 * MIB },
        () => Deferred.await(stopSettles),
      )

      yield* guard
      yield* untilRead(1)
      yield* untilTold(1)
      yield* untilRead(RELIEF_CHECKS + 2)
      yield* untilAborted(1)
      const stopped = state.reads
      yield* untilRead(stopped + FADE_CHECKS + 2)
      expect(state.told).toHaveLength(1)

      Deferred.doneUnsafe(stopSettles, Effect.void)
      const settled = state.reads
      yield* untilRead(settled + FADE_CHECKS - 2)
      expect(state.told).toHaveLength(1)

      yield* untilRead(settled + FADE_CHECKS + 2)
      yield* untilTold(2)
      expect(state.aborted).toHaveLength(1)
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  it.effect("moves on to the next thread when a stop never settles", () =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([0, 1, 2].map(() => startAgent(100 * MIB))))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const { state, guard, untilRead, untilTold, untilAborted } = guarded(
        { stalledPercent: 0, freeBytes: 10 * MIB, capacityBytes: 150 * MIB },
        () => Effect.never,
      )

      yield* guard
      yield* untilRead(1)
      yield* untilTold(1)
      yield* untilRead(RELIEF_CHECKS + 2)
      yield* untilAborted(1)

      yield* untilRead(state.reads + STOP_SETTLE_LIMIT_MS / 1000 + 2)
      yield* untilTold(2)
      expect(state.told[1]?.threadId).not.toBe(state.aborted[0]?.threadId)
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  it.effect("stands down when the agents hold less than the reserve it wants back", () =>
    Effect.gen(function* () {
      const agent = yield* Effect.promise(() => startAgent(8 * MIB))
      const unregister = registerAgentPid("small", () => agent.process.pid)
      const { state, guard, untilRead } = guarded({ stalledPercent: 0, freeBytes: 100 * MIB, capacityBytes: 64 * GIB })

      yield* guard
      yield* untilRead(3)

      expect({ told: state.told, aborted: state.aborted }).toStrictEqual({ told: [], aborted: [] })
      expect(isAlive(agent.toolPid)).toBe(true)
      unregister()
    }).pipe(Effect.scoped),
  )
})

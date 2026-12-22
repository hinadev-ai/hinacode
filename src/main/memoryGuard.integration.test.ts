import { type ChildProcess, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterAll, afterEach, describe, expect, it } from "@effect/vitest"
import { Deferred, Effect } from "effect"
import { TestClock } from "effect/testing"
import { vi } from "vitest"
import {
  memoryGuard,
  type MemoryFiles,
  type MemoryReading,
  readMemory,
  readPhysicalMemory,
  readProcesses,
  STALL_HOLD_MS,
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
  const state = { reading, reads: 0, aborted: [] as Array<{ readonly threadId: string; readonly message: string }> }
  const guard = memoryGuard(
    {
      isBusy: () => Effect.succeed(true),
      abort: (threadId, message) =>
        Effect.andThen(
          Effect.sync(() => void state.aborted.push({ threadId, message })),
          abort(threadId),
        ),
    },
    Effect.sync(() => {
      state.reads++
      return state.reading
    }),
  )
  const untilRead = (count: number) =>
    TestClock.adjust("1 second").pipe(
      Effect.andThen(Effect.promise(readProcesses)),
      Effect.repeat({ until: () => state.reads >= count }),
    )
  return { state, guard, untilRead }
}

describe.runIf(process.platform === "linux")("memoryGuard", () => {
  it.effect("kills the tools of the thread that holds the most and aborts its turn with the reason", () =>
    Effect.gen(function* () {
      const [light, heavy] = yield* Effect.promise(() => Promise.all([startAgent(48 * MIB), startAgent(160 * MIB)]))
      const unregister = [
        registerAgentPid("light", () => light!.process.pid),
        registerAgentPid("heavy", () => heavy!.process.pid),
      ]
      const short = { stalledPercent: 0, freeBytes: 20 * MIB, capacityBytes: 512 * MIB }
      const heavyStopSettles = yield* Deferred.make<void>()
      const { state, guard, untilRead } = guarded(short, (threadId) =>
        threadId === "heavy" ? Deferred.await(heavyStopSettles) : Effect.void,
      )

      yield* guard
      yield* untilRead(1)
      yield* Effect.promise(() => vi.waitFor(() => expect(state.aborted).toHaveLength(1), { timeout: 10_000 }))

      expect(state.aborted[0]?.threadId).toBe("heavy")
      expect(state.aborted[0]?.message).toMatch(
        /^Stopped to free memory\. This machine was about to run out, and this thread's processes held the most: \d+ MB\. The largest was `node -e const held = Buffer\.alloc\(167772160, 1\); .+…` at \d+ MB\.$/,
      )
      expect(yield* Effect.promise(() => heavy!.toolExit)).toBe("SIGKILL")
      expect({ heavyAgent: isAlive(heavy!.process.pid), lightTool: isAlive(light!.toolPid) }).toStrictEqual({
        heavyAgent: true,
        lightTool: true,
      })

      Deferred.doneUnsafe(heavyStopSettles, Effect.void)
      state.reading = { stalledPercent: 0, freeBytes: 10 * MIB, capacityBytes: 160 * MIB }
      yield* untilRead(STALL_HOLD_MS / 1000 + 3)
      yield* Effect.promise(() => vi.waitFor(() => expect(state.aborted).toHaveLength(2), { timeout: 10_000 }))
      expect(state.aborted[1]?.threadId).toBe("light")
      expect(yield* Effect.promise(() => light!.toolExit)).toBe("SIGKILL")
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
      const { state, guard, untilRead } = guarded({
        stalledPercent: 0,
        freeBytes: 20 * MIB,
        capacityBytes: 400 * MIB,
      })

      yield* guard
      yield* untilRead(1)
      yield* Effect.promise(() => vi.waitFor(() => expect(state.aborted).toHaveLength(1), { timeout: 10_000 }))

      expect(state.aborted[0]?.threadId).toBe("detached")
      yield* Effect.promise(() => vi.waitFor(() => expect(isAlive(agent.toolPid)).toBe(false), { timeout: 10_000 }))
      unregister()
    }).pipe(Effect.scoped),
  )

  it.effect("stops one thread at a time and rests until that stop settles and the hold passes", () =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([0, 1, 2].map(() => startAgent(100 * MIB))))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const firstStopSettles = yield* Deferred.make<void>()
      const { state, guard, untilRead } = guarded(
        { stalledPercent: 0, freeBytes: 10 * MIB, capacityBytes: 500 * MIB },
        () => Deferred.await(firstStopSettles),
      )

      yield* guard
      yield* untilRead(5)
      expect(state.aborted).toHaveLength(1)

      Deferred.doneUnsafe(firstStopSettles, Effect.void)
      yield* untilRead(5 + STALL_HOLD_MS / 1000 - 2)
      expect(state.aborted).toHaveLength(1)

      yield* untilRead(5 + STALL_HOLD_MS / 1000 + 2)
      yield* Effect.promise(() => vi.waitFor(() => expect(state.aborted).toHaveLength(2), { timeout: 10_000 }))
      expect(new Set(state.aborted.map(({ threadId }) => threadId)).size).toBe(2)
      for (const release of unregister) release()
    }).pipe(Effect.scoped),
  )

  it.effect("stops the next thread when a stop never settles", () =>
    Effect.gen(function* () {
      const agents = yield* Effect.promise(() => Promise.all([0, 1, 2].map(() => startAgent(100 * MIB))))
      const unregister = agents.map((agent, index) => registerAgentPid(`t${index}`, () => agent.process.pid))
      const { state, guard, untilRead } = guarded(
        { stalledPercent: 0, freeBytes: 10 * MIB, capacityBytes: 500 * MIB },
        () => Effect.never,
      )

      yield* guard
      yield* untilRead(5)
      expect(state.aborted).toHaveLength(1)

      yield* untilRead(5 + STOP_SETTLE_LIMIT_MS / 1000 + 2)
      yield* Effect.promise(() => vi.waitFor(() => expect(state.aborted).toHaveLength(2), { timeout: 10_000 }))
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

      expect(state.aborted).toStrictEqual([])
      expect(isAlive(agent.toolPid)).toBe(true)
      unregister()
    }).pipe(Effect.scoped),
  )
})

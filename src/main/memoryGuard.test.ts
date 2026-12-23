import { describe, expect, it } from "vitest"
import {
  heaviestWorthShedding,
  judge,
  KILL_RELIEF_MS,
  memoryByThread,
  type ProcessUsage,
  shortageSince,
  STALL_HOLD_MS,
  STALL_LIMIT_PERCENT,
} from "./memoryGuard.ts"

const MIB = 1024 ** 2
const GIB = 1024 ** 3
const roomy = { stalledPercent: 0, freeBytes: 8 * GIB, capacityBytes: 16 * GIB }
const stalled = { ...roomy, stalledPercent: STALL_LIMIT_PERCENT }

describe("judge", () => {
  it("sheds at once when less than the reserve is free", () => {
    expect(judge(null, { ...roomy, freeBytes: GIB - 1 }, 0)).toStrictEqual({ stalledSince: null, shortage: "free" })
    expect(judge(null, { ...roomy, freeBytes: GIB }, 0)).toStrictEqual({ stalledSince: null, shortage: null })
  })

  it("keeps a tenth of a small machine in reserve", () => {
    const small = { stalledPercent: 0, capacityBytes: 4 * GIB }
    expect(judge(null, { ...small, freeBytes: 0.4 * GIB - 1 }, 0).shortage).toBe("free")
    expect(judge(null, { ...small, freeBytes: 0.4 * GIB }, 0).shortage).toBe(null)
  })

  it("sheds once memory has stalled for the whole hold", () => {
    const started = judge(null, stalled, 1_000)
    expect(started).toStrictEqual({ stalledSince: 1_000, shortage: null })
    expect(judge(started.stalledSince, stalled, 1_000 + STALL_HOLD_MS - 1).shortage).toBe(null)
    expect(judge(started.stalledSince, stalled, 1_000 + STALL_HOLD_MS)).toStrictEqual({
      stalledSince: 1_000 + STALL_HOLD_MS,
      shortage: "stall",
    })
  })

  it("forgets the stall when it eases below the limit", () => {
    const eased = { ...roomy, stalledPercent: STALL_LIMIT_PERCENT - 0.01 }
    expect(judge(1_000, eased, 1_000 + STALL_HOLD_MS)).toStrictEqual({ stalledSince: null, shortage: null })
  })
})

describe("shortageSince", () => {
  const kill = { at: 1_000, stalledPercent: 70 }
  const later = kill.at + KILL_RELIEF_MS

  it("lets a stall that ended with the kill fade out of the average", () => {
    expect(shortageSince(kill, { ...roomy, stalledPercent: 52 }, later)).toBe(null)
  })

  it("reports a stall that went on after the kill", () => {
    expect(shortageSince(kill, { ...roomy, stalledPercent: 70 }, later)).toBe("stall")
    expect(shortageSince({ ...kill, stalledPercent: 45 }, { ...roomy, stalledPercent: 60 }, later)).toBe("stall")
  })

  it("reports memory that is still under the reserve", () => {
    expect(shortageSince(kill, { ...roomy, stalledPercent: 0, freeBytes: GIB - 1 }, later)).toBe("free")
  })
})

const hinacode = 100
const processes: ReadonlyArray<ProcessUsage> = [
  { pid: hinacode, parent: 1, bytes: 200 * MIB },
  { pid: 200, parent: hinacode, bytes: 300 * MIB },
  { pid: 210, parent: 200, bytes: 1024 * MIB },
  { pid: 211, parent: 210, bytes: 2048 * MIB },
  { pid: 250, parent: hinacode, bytes: 250 * MIB },
  { pid: 251, parent: 250, bytes: 100 * MIB },
  { pid: 300, parent: hinacode, bytes: 300 * MIB },
  { pid: 310, parent: 300, bytes: 500 * MIB },
  { pid: 400, parent: hinacode, bytes: 10 * MIB },
  { pid: 410, parent: 400, bytes: 8192 * MIB },
]
const noTmp = new Map<number, string>()
const agents = new Map([
  ["light", new Set([300])],
  ["heavy", new Set([200, 250])],
])

describe("memoryByThread", () => {
  it("adds up each thread's agents and everything under them, heaviest thread and tool first", () => {
    expect(memoryByThread(processes, agents, noTmp)).toStrictEqual([
      {
        threadId: "heavy",
        bytes: (300 + 1024 + 2048 + 250 + 100) * MIB,
        tools: [
          { pid: 211, parent: 210, bytes: 2048 * MIB },
          { pid: 210, parent: 200, bytes: 1024 * MIB },
          { pid: 251, parent: 250, bytes: 100 * MIB },
        ],
      },
      { threadId: "light", bytes: 800 * MIB, tools: [{ pid: 310, parent: 300, bytes: 500 * MIB }] },
    ])
  })

  it("counts a process that left the agent's tree by the thread's temp folder, with everything under it", () => {
    const detached: ReadonlyArray<ProcessUsage> = [
      ...processes,
      { pid: 900, parent: 1, bytes: 1500 * MIB },
      { pid: 901, parent: 900, bytes: 200 * MIB },
      { pid: 910, parent: 1, bytes: 4096 * MIB },
    ]
    const threadTmp = new Map([
      [300, "/tmp/light"],
      [310, "/tmp/light"],
      [900, "/tmp/light"],
      [910, "/tmp/someone-else"],
    ])
    expect(memoryByThread(detached, new Map([["light", new Set([300])]]), threadTmp)).toStrictEqual([
      {
        threadId: "light",
        bytes: (300 + 500 + 1500 + 200) * MIB,
        tools: [
          { pid: 900, parent: 1, bytes: 1500 * MIB },
          { pid: 310, parent: 300, bytes: 500 * MIB },
          { pid: 901, parent: 900, bytes: 200 * MIB },
        ],
      },
    ])
  })

  it("counts an agent that has exited as nothing", () => {
    expect(memoryByThread(processes, new Map([["gone", new Set([999])]]), noTmp)).toStrictEqual([
      { threadId: "gone", bytes: 0, tools: [] },
    ])
  })
})

describe("heaviestWorthShedding", () => {
  const capacity = 16 * GIB
  const nearlyFull = GIB / 2
  const idleAgents: ReadonlyArray<ProcessUsage> = [
    { pid: 500, parent: hinacode, bytes: 400 * MIB },
    { pid: 600, parent: hinacode, bytes: 400 * MIB },
    { pid: 700, parent: hinacode, bytes: 400 * MIB },
  ]
  const idleThreads = new Map([
    ["a", new Set([500])],
    ["b", new Set([600])],
    ["c", new Set([700])],
  ])

  it("stops the heaviest thread when the agents hold most of the used memory", () => {
    const busy: ReadonlyArray<ProcessUsage> = [
      ...idleAgents,
      { pid: 510, parent: 500, bytes: 9 * GIB },
      { pid: 800, parent: 1, bytes: 5.7 * GIB },
    ]
    expect(heaviestWorthShedding(memoryByThread(busy, idleThreads, noTmp), capacity, nearlyFull)?.threadId).toBe("a")
  })

  it("leaves idle agent threads alone when something else holds most of the memory", () => {
    const outsidePressure: ReadonlyArray<ProcessUsage> = [...idleAgents, { pid: 800, parent: 1, bytes: 14.3 * GIB }]
    expect(heaviestWorthShedding(memoryByThread(outsidePressure, idleThreads, noTmp), capacity, nearlyFull)).toBe(
      undefined,
    )
  })

  it("stands down when the heaviest thread could not restore the reserve on its own", () => {
    const manySmall = Array.from({ length: 30 }, (_, index) => ({ threadId: `t${index}`, bytes: 500 * MIB, tools: [] }))
    expect(heaviestWorthShedding(manySmall, capacity, nearlyFull)).toBe(undefined)
    expect(heaviestWorthShedding([], capacity, nearlyFull)).toBe(undefined)
  })
})

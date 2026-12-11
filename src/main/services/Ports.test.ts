import { describe, expect, it } from "@effect/vitest"
import {
  agentPidsBySession,
  agentPidsOf,
  belongsToWorkspace,
  listeningSockets,
  parseNetstat,
  parseSs,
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

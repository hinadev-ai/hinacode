import { beforeEach, describe, expect, test, vi } from "vitest"
import type { TerminalSession } from "../../shared/domain.ts"

vi.hoisted(() => {
  const store = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  })
})

import { useTerminals } from "./terminals.ts"

const session = (id: string, threadId: string): TerminalSession => ({
  id,
  threadId,
  cwd: `/work/${threadId}`,
  cols: 80,
  rows: 24,
  status: "running",
  exitCode: null,
  title: null,
  command: null,
  lastExitCode: null,
})

describe("useTerminals", () => {
  beforeEach(() => {
    useTerminals.setState({ byThreadId: {}, error: null })
  })

  test("patchSession updates only the affected thread and preserves other threads' references", () => {
    const t1 = { sessions: [session("s1", "t1")], activeId: "s1", open: true }
    const t2 = { sessions: [session("s2", "t2")], activeId: "s2", open: false }
    useTerminals.setState({ byThreadId: { t1, t2 } })

    useTerminals.getState().markExited("s1", 0)

    const afterExit = useTerminals.getState().byThreadId
    expect(afterExit["t1"]?.sessions[0]?.status).toBe("exited")
    expect(afterExit["t1"]?.sessions[0]?.exitCode).toBe(0)
    expect(afterExit["t2"]).toBe(t2)
    expect(afterExit["t2"]?.sessions).toBe(t2.sessions)

    const beforeMissing = useTerminals.getState().byThreadId
    useTerminals.getState().markExited("missing", 1)
    expect(useTerminals.getState().byThreadId).toBe(beforeMissing)

    const updatedS2: TerminalSession = { ...session("s2", "t2"), title: "dev server" }
    const t1AfterExit = useTerminals.getState().byThreadId["t1"]
    useTerminals.getState().replaceSession(updatedS2)
    expect(useTerminals.getState().byThreadId["t2"]?.sessions[0]?.title).toBe("dev server")
    expect(useTerminals.getState().byThreadId["t1"]).toBe(t1AfterExit)
  })

  test("disposeThread removes only the disposed thread's sessions", () => {
    const t1 = { sessions: [session("s1", "t1")], activeId: "s1", open: true }
    const t2 = { sessions: [session("s2", "t2")], activeId: "s2", open: true }
    useTerminals.setState({ byThreadId: { t1, t2 } })

    useTerminals.getState().disposeThread("t1")

    const after = useTerminals.getState().byThreadId
    expect(after["t1"]).toBeUndefined()
    expect(after["t2"]).toBe(t2)
  })
})

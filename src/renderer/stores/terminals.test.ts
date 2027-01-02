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

  test("disposeThread removes only the disposed thread's sessions and ignores stale in-flight RPCs", async () => {
    const t1 = { sessions: [session("s1", "t1")], activeId: "s1", open: true }
    const t2 = { sessions: [session("s2", "t2")], activeId: "s2", open: true }
    useTerminals.setState({ byThreadId: { t1, t2 } })

    useTerminals.getState().disposeThread("t1")

    const after = useTerminals.getState().byThreadId
    expect(after["t1"]).toBeUndefined()
    expect(after["t2"]).toBe(t2)

    const listDeferred = Promise.withResolvers<unknown>()
    const openDeferred = Promise.withResolvers<unknown>()
    const closed: Array<string> = []
    vi.stubGlobal("window", {
      hinacode: {
        rpc: (method: string, payload: unknown) => {
          if (method === "terminal.list") return listDeferred.promise
          if (method === "terminal.open") return openDeferred.promise
          if (method === "terminal.close") {
            closed.push((payload as { id: string }).id)
            return Promise.resolve({ result: undefined })
          }
          return Promise.resolve({ error: { tag: "NotStubbed", message: method } })
        },
        onEvent: () => () => {},
      },
    })

    const loading = useTerminals.getState().load("t3")
    const opening = useTerminals.getState().openSession("t4")
    useTerminals.getState().disposeThread("t3")
    useTerminals.getState().disposeThread("t4")

    listDeferred.resolve({ result: [session("s3", "t3")] })
    openDeferred.resolve({ result: session("s4", "t4") })
    await Promise.all([loading, opening])

    expect(useTerminals.getState().byThreadId["t3"]).toBeUndefined()
    expect(useTerminals.getState().byThreadId["t4"]).toBeUndefined()
    expect(closed).toStrictEqual(["s4"])
    vi.unstubAllGlobals()
  })

  test("toggle does not open or report error when disposed mid-load, and stale list rejection does not evict a newer load", async () => {
    const firstList = Promise.withResolvers<unknown>()
    const secondList = Promise.withResolvers<unknown>()
    let listCalls = 0
    let openCalls = 0
    vi.stubGlobal("window", {
      hinacode: {
        rpc: (method: string) => {
          if (method === "terminal.list") {
            listCalls++
            return listCalls === 1 ? firstList.promise : secondList.promise
          }
          if (method === "terminal.open") {
            openCalls++
            return Promise.resolve({ result: session("s-open", "t5") })
          }
          return Promise.resolve({ error: { tag: "NotStubbed", message: method } })
        },
        onEvent: () => () => {},
      },
    })

    const toggling = useTerminals.getState().toggle("t5")
    useTerminals.getState().disposeThread("t5")
    firstList.resolve({ result: [] })
    await toggling
    expect(openCalls).toBe(0)
    expect(useTerminals.getState().byThreadId["t5"]).toBeUndefined()

    const failingList = Promise.withResolvers<unknown>()
    const freshList = Promise.withResolvers<unknown>()
    let t6ListCalls = 0
    vi.stubGlobal("window", {
      hinacode: {
        rpc: (method: string) => {
          if (method === "terminal.list") {
            t6ListCalls++
            return t6ListCalls === 1 ? failingList.promise : freshList.promise
          }
          return Promise.resolve({ error: { tag: "NotStubbed", message: method } })
        },
        onEvent: () => () => {},
      },
    })

    const oldToggle = useTerminals.getState().toggle("t6")
    useTerminals.getState().disposeThread("t6")
    const freshLoadA = useTerminals.getState().load("t6")
    failingList.resolve({ error: { tag: "Closed", message: "thread gone" } })
    await oldToggle
    expect(useTerminals.getState().error).toBeNull()
    expect(useTerminals.getState().byThreadId["t6"]).toBeUndefined()

    const freshLoadB = useTerminals.getState().load("t6")
    expect(freshLoadB).toBe(freshLoadA)
    expect(t6ListCalls).toBe(2)

    freshList.resolve({ result: [] })
    await freshLoadA
    vi.unstubAllGlobals()
  })
})

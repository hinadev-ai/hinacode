import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Message } from "@shared/domain.ts"
import { flush, message, type PendingCall } from "./testing"

const calls = vi.hoisted((): PendingCall[] => [])
vi.mock("@/lib/connection", async () => ({ call: (await import("./testing")).fakeCall(calls) }))

const { useMessages } = await import("./messages")

const snapshot = (seq: number, ids: readonly string[]) => ({
  seq,
  messages: ids.map((id) => message(id)),
  approvals: [],
  questions: [],
  secretRequests: [],
})
const created = (seq: number, id: string) => ({ type: "message.created" as const, seq, message: message(id) })
const history = () => useMessages.getState().byThread.t1
const ids = () => {
  const current = history()
  return current?.status === "ready" ? current.messages.map((existing) => existing.id) : current?.status
}

const assistant = (id: string): Message => ({ ...message(id), role: "assistant" })
const settled = (id: string): Message => ({ ...assistant(id), completedAt: "2026-10-16T00:01:00.000Z" })
const tool = (status: "running" | "done" | "error") =>
  ({ type: "tool_call", callId: "tool", name: "Bash", input: {}, status }) as const
const finished = (seq: number, output: string) => ({
  type: "thread.event" as const,
  threadId: "t1",
  seq,
  event: { type: "tool_call_finished" as const, callId: "tool", output, isError: false },
})
const toolStatus = (id: string) => {
  const current = history()
  const part = current?.status === "ready" ? current.messages.find((existing) => existing.id === id)?.parts[0] : undefined
  return part?.type === "tool_call" ? part.status : undefined
}

async function loadReadyPage(seq: number, messages: readonly Message[], hasEarlier: boolean) {
  const loading = useMessages.getState().load("t1")
  calls.shift()!.resolve({ ...snapshot(seq, []), messages, hasEarlier })
  await loading
}

async function loadReady(seq: number, messageIds: readonly string[]) {
  const loading = useMessages.getState().load("t1")
  calls.shift()!.resolve(snapshot(seq, messageIds))
  await loading
}

beforeEach(() => {
  calls.length = 0
  useMessages.getState().reset()
})

const watchThreadInEachTest = () => {
  let leave = () => {}
  beforeEach(() => (leave = useMessages.getState().watch("t1")))
  afterEach(() => leave())
}

describe("load", () => {
  it("applies pushes that arrive before the snapshot only when they are newer", async () => {
    const loading = useMessages.getState().load("t1")
    useMessages.getState().receive(created(4, "old"))
    useMessages.getState().receive(created(6, "new"))
    calls.shift()!.resolve(snapshot(5, ["old"]))
    await loading
    expect(ids()).toEqual(["old", "new"])
  })

  it("does not let a snapshot from before a reset settle a newer load", async () => {
    void useMessages.getState().load("t1")
    const previousDesktop = calls.shift()!
    useMessages.getState().reset()
    void useMessages.getState().load("t1")
    const current = calls.shift()!

    previousDesktop.resolve(snapshot(100, ["stale"]))
    await flush()
    expect(history()?.status).toBe("loading")

    current.resolve(snapshot(1, ["fresh"]))
    await flush()
    expect(ids()).toEqual(["fresh"])
  })

  it("does not let a failure from before a reset settle a newer load", async () => {
    void useMessages.getState().load("t1")
    const previousDesktop = calls.shift()!
    useMessages.getState().reset()
    void useMessages.getState().load("t1")

    previousDesktop.reject(new Error("closed"))
    await flush()
    expect(history()?.status).toBe("loading")
  })
})

describe("reload", () => {
  watchThreadInEachTest()

  it.each(["snapshot", "error"])("replaces an initial load after missed pushes and ignores its stale %s", async (outcome) => {
    void useMessages.getState().load("t1")
    const stale = calls.shift()!
    useMessages.getState().reload()
    expect(calls.map((pending) => pending.method)).toEqual(["threads.transcript"])
    const fresh = calls.shift()!
    useMessages.getState().receive(created(3, "included"))
    useMessages.getState().receive(created(4, "live"))
    fresh.resolve(snapshot(3, ["missed", "included"]))
    await flush()
    expect(ids()).toEqual(["missed", "included", "live"])
    if (outcome === "snapshot") stale.resolve(snapshot(0, []))
    else stale.reject(new Error("old request failed"))
    await flush()
    expect(ids()).toEqual(["missed", "included", "live"])
  })

  it("keeps the last known history on screen until the new snapshot swaps in", async () => {
    await loadReady(1, ["a"])
    const before = history()
    useMessages.getState().reload()
    expect(calls.map((pending) => pending.method)).toEqual(["threads.transcript"])
    expect(history()).toBe(before)

    calls.shift()!.resolve(snapshot(3, ["a", "b", "c"]))
    await flush()
    expect(ids()).toEqual(["a", "b", "c"])
  })

  it("shows pushes during the reload and replays only those newer than the snapshot", async () => {
    await loadReady(1, ["a"])
    useMessages.getState().reload()
    useMessages.getState().receive(created(2, "b"))
    useMessages.getState().receive(created(3, "c"))
    expect(ids()).toEqual(["a", "b", "c"])

    calls.shift()!.resolve(snapshot(2, ["a", "b"]))
    await flush()
    expect(ids()).toEqual(["a", "b", "c"])
  })

  it("keeps the history when the reload fails", async () => {
    await loadReady(1, ["a"])
    useMessages.getState().reload()
    calls.shift()!.reject(new Error("Timeout"))
    await flush()
    expect(ids()).toEqual(["a"])
  })

  it("ignores an older reload answered after a newer one started", async () => {
    await loadReady(1, ["a"])
    useMessages.getState().reload()
    const older = calls.shift()!
    useMessages.getState().reload()
    const newer = calls.shift()!

    newer.resolve(snapshot(5, ["a", "b"]))
    await flush()
    older.resolve(snapshot(2, ["a"]))
    await flush()
    expect(ids()).toEqual(["a", "b"])
  })

  it("does not let a reload from before a reset settle the next desktop's history", async () => {
    await loadReady(1, ["a"])
    useMessages.getState().reload()
    const previousDesktop = calls.shift()!
    useMessages.getState().reset()
    await loadReady(1, ["x"])

    previousDesktop.resolve(snapshot(9, ["stale"]))
    await flush()
    expect(ids()).toEqual(["x"])
  })

  it("loads again a history whose first load failed, and leaves one still loading to its own call", async () => {
    const failing = useMessages.getState().load("t1")
    calls.shift()!.reject(new Error("offline"))
    await failing
    void useMessages.getState().load("t2")
    calls.length = 0

    useMessages.getState().reload()
    expect(calls.map((pending) => pending.payload)).toEqual([{ threadId: "t1", compact: true, page: {} }])
  })
})

describe("threads on screen", () => {
  it.each(["snapshot", "error"])("replaces an initial load across a watch gap and ignores its stale %s", async (outcome) => {
    const leave = useMessages.getState().watch("t1")
    void useMessages.getState().load("t1")
    const stale = calls.shift()!
    leave()
    const leaveAgain = useMessages.getState().watch("t1")
    try {
      expect(calls.map((pending) => pending.method)).toEqual(["threads.transcript"])
      const fresh = calls.shift()!
      useMessages.getState().receive(created(3, "included"))
      useMessages.getState().receive(created(4, "live"))
      if (outcome === "snapshot") stale.resolve(snapshot(0, []))
      else stale.reject(new Error("old request failed"))
      await flush()
      expect(history()?.status).toBe("loading")
      fresh.resolve(snapshot(3, ["hidden", "included"]))
      await flush()
      expect(ids()).toEqual(["hidden", "included", "live"])
    } finally {
      leaveAgain()
    }
  })

  it("keeps an initial load current while another screen still watches it", async () => {
    const leaveFirst = useMessages.getState().watch("t1")
    const leaveSecond = useMessages.getState().watch("t1")
    const loading = useMessages.getState().load("t1")
    const initial = calls.shift()!
    leaveFirst()
    try {
      useMessages.getState().receive(created(2, "live"))
      initial.resolve(snapshot(1, ["initial"]))
      await loading
      expect(ids()).toEqual(["initial", "live"])
      expect(calls).toHaveLength(0)
    } finally {
      leaveSecond()
    }
  })

  it("reads a thread again when it is opened after being left, showing the old messages meanwhile", async () => {
    const leave = useMessages.getState().watch("t1")
    await loadReady(1, ["a"])
    leave()
    const leaveAgain = useMessages.getState().watch("t1")
    expect(calls.map((pending) => pending.method)).toEqual(["threads.transcript"])
    expect(ids()).toEqual(["a"])
    calls.shift()!.resolve(snapshot(3, ["a", "b"]))
    await flush()
    expect(ids()).toEqual(["a", "b"])
    leaveAgain()
  })

  it("reads only the threads on screen again after a reconnect", async () => {
    const leave = useMessages.getState().watch("t1")
    await loadReady(1, ["a"])
    leave()
    const leaveOther = useMessages.getState().watch("t2")
    const loading = useMessages.getState().load("t2")
    calls.shift()!.resolve(snapshot(1, []))
    await loading
    useMessages.getState().reload()
    expect(calls.map((pending) => pending.payload)).toEqual([{ threadId: "t2", compact: true, page: {} }])
    leaveOther()
  })

  it("lists a thread as watched until every screen showing it leaves", () => {
    const leaveFirst = useMessages.getState().watch("t1")
    const leaveSecond = useMessages.getState().watch("t1")
    leaveFirst()
    expect([...useMessages.getState().watched]).toEqual(["t1"])
    leaveSecond()
    expect([...useMessages.getState().watched]).toEqual([])
  })
})

describe("earlier pages", () => {
  watchThreadInEachTest()

  const page = (ids: readonly string[], hasEarlier: boolean) => ({ ...snapshot(1, ids), hasEarlier })

  it("asks for the newest page, then prepends the page before the oldest message", async () => {
    const loading = useMessages.getState().load("t1")
    const first = calls.shift()!
    expect(first.payload).toEqual({ threadId: "t1", compact: true, page: {} })
    first.resolve(page(["c", "d"], true))
    await loading

    const earlier = useMessages.getState().loadEarlier("t1")
    const call = calls.shift()!
    expect(call.payload).toEqual({ threadId: "t1", compact: true, page: { before: "c" } })
    void useMessages.getState().loadEarlier("t1")
    expect(calls).toHaveLength(0)
    call.resolve(page(["a", "b"], false))
    await earlier
    expect(ids()).toEqual(["a", "b", "c", "d"])

    void useMessages.getState().loadEarlier("t1")
    expect(calls).toHaveLength(0)
  })

  it("treats a server that sends every message as having nothing earlier", async () => {
    await loadReady(1, ["a", "b"])
    void useMessages.getState().loadEarlier("t1")
    expect(calls).toHaveLength(0)
  })

  it.each([
    { oldest: settled("a"), kept: ["a", "b", "c", "d", "e"], hasEarlier: false },
    { oldest: { ...settled("a"), parts: [tool("running")] }, kept: ["b", "c", "d", "e"], hasEarlier: true },
    {
      oldest: { ...settled("a"), parts: [{ type: "compaction", compaction: { status: "running" } } as const] },
      kept: ["b", "c", "d", "e"],
      hasEarlier: true,
    },
  ])("keeps the settled messages before the newest page a reload reads again: $kept", async ({ oldest, kept, hasEarlier }) => {
    await loadReadyPage(1, [settled("c"), settled("d")], true)
    const earlier = useMessages.getState().loadEarlier("t1")
    calls.shift()!.resolve({ ...snapshot(1, []), messages: [oldest, settled("b")], hasEarlier: false })
    await earlier

    useMessages.getState().reload()
    calls.shift()!.resolve(page(["d", "e"], true))
    await flush()
    expect(ids()).toEqual(kept)
    const current = history()
    expect(current?.status === "ready" && current.hasEarlier).toBe(hasEarlier)
  })

  it("recovers a tool that finished while offline in a message before the reloaded newest page", async () => {
    await loadReadyPage(1, [{ ...assistant("a"), parts: [tool("running")] }, message("b")], false)
    useMessages.getState().reload()
    calls.shift()!.resolve({ ...snapshot(5, ["b", "c"]), hasEarlier: true })
    await flush()
    expect(ids()).toEqual(["b", "c"])

    const earlier = useMessages.getState().loadEarlier("t1")
    calls.shift()!.resolve({ ...snapshot(5, []), messages: [{ ...assistant("a"), parts: [tool("done")] }], hasEarlier: false })
    await earlier
    expect(toolStatus("a")).toBe("done")
  })

  it("replays a tool result that arrives while an earlier page is read", async () => {
    await loadReadyPage(1, [message("b")], true)
    const earlier = useMessages.getState().loadEarlier("t1")
    const request = calls.shift()!
    useMessages.getState().receive(finished(3, "done"))
    request.resolve({ ...snapshot(2, []), messages: [{ ...assistant("a"), parts: [tool("running")] }], hasEarlier: false })
    await earlier
    expect(toolStatus("a")).toBe("done")
  })

  it("replays only the pushes newer than the earlier page, and none onto the newer messages", async () => {
    await loadReadyPage(1, [message("b")], true)
    const earlier = useMessages.getState().loadEarlier("t1")
    const request = calls.shift()!
    useMessages.getState().receive(finished(2, "failed"))
    useMessages.getState().receive(created(4, "c"))
    request.resolve({ ...snapshot(3, []), messages: [{ ...assistant("a"), parts: [tool("done")] }], hasEarlier: false })
    await earlier
    expect(ids()).toEqual(["a", "b", "c"])
    expect(toolStatus("a")).toBe("done")
  })

  it("ignores an earlier page asked for before a reset", async () => {
    await loadReadyPage(1, [message("b")], true)
    void useMessages.getState().loadEarlier("t1")
    const previousDesktop = calls.shift()!
    useMessages.getState().reset()
    await loadReadyPage(1, [message("b")], true)

    previousDesktop.resolve({ ...snapshot(1, ["stale"]), hasEarlier: false })
    await flush()
    expect(ids()).toEqual(["b"])
    void useMessages.getState().loadEarlier("t1")
    expect(calls).toHaveLength(1)
  })

  it.each([
    ["a newer message", "d"],
    ["the same message", "c"],
  ])("drops an earlier page that a reload starting at %s overtook, and can ask again", async (_name, first) => {
    await loadReadyPage(1, [message("c")], true)
    void useMessages.getState().loadEarlier("t1")
    const overtaken = calls.shift()!
    useMessages.getState().reload()
    calls.shift()!.resolve({ ...snapshot(5, [first]), hasEarlier: true })
    await flush()

    overtaken.resolve({ ...snapshot(2, ["a", "b"]), hasEarlier: false })
    await flush()
    expect(ids()).toEqual([first])
    void useMessages.getState().loadEarlier("t1")
    expect(calls.map((pending) => pending.payload)).toEqual([{ threadId: "t1", compact: true, page: { before: first } }])
  })

  it.each(["resolve", "reject"] as const)("marks a thread refreshing until its reload settles (%s)", async (outcome) => {
    await loadReady(1, ["a"])
    expect(useMessages.getState().refreshing.has("t1")).toBe(false)
    useMessages.getState().reload()
    expect(useMessages.getState().refreshing.has("t1")).toBe(true)
    const pending = calls.shift()!
    if (outcome === "resolve") pending.resolve(snapshot(2, ["a", "b"]))
    else pending.reject(new Error("offline"))
    await flush()
    expect(useMessages.getState().refreshing.has("t1")).toBe(false)
  })

  it("can ask again after an earlier page fails", async () => {
    await loadReadyPage(1, [message("b")], true)
    const failing = useMessages.getState().loadEarlier("t1")
    calls.shift()!.reject(new Error("Timeout"))
    await failing
    void useMessages.getState().loadEarlier("t1")
    expect(calls).toHaveLength(1)
  })
})

describe("streaming isolation and todo tracking", () => {
  watchThreadInEachTest()

  it("keeps messageIds reference stable on in-place updates and batches continuation text deltas on the 100 ms window", async () => {
    vi.useFakeTimers()
    try {
      await loadReadyPage(1, [{ ...assistant("a"), completedAt: null, parts: [] }], false)
      const initial = history()
      expect(initial?.status).toBe("ready")
      if (initial?.status !== "ready") return
      const initialIds = initial.messageIds
      const initialTodoVersion = initial.todoVersion

      useMessages.getState().receive({
        type: "thread.event",
        threadId: "t1",
        seq: 2,
        event: { type: "text_delta", text: "Hello" },
      })
      vi.advanceTimersByTime(100)

      const afterFirst = history()
      if (afterFirst?.status !== "ready") throw new Error("expected ready")
      expect(afterFirst.messageIds).toBe(initialIds)
      expect(afterFirst.todoVersion).toBe(initialTodoVersion)
      expect(afterFirst.byId.a?.parts).toEqual([{ type: "text", text: "Hello" }])

      useMessages.getState().receive({
        type: "thread.event",
        threadId: "t1",
        seq: 3,
        event: { type: "text_delta", text: " world" },
      })
      vi.advanceTimersByTime(50)

      const whileBuffered = history()
      if (whileBuffered?.status !== "ready") throw new Error("expected ready")
      expect(whileBuffered.byId.a?.parts).toEqual([{ type: "text", text: "Hello" }])

      vi.advanceTimersByTime(50)
      const afterSecondWindow = history()
      if (afterSecondWindow?.status !== "ready") throw new Error("expected ready")
      expect(afterSecondWindow.messageIds).toBe(initialIds)
      expect(afterSecondWindow.todoVersion).toBe(initialTodoVersion)
      expect(afterSecondWindow.byId.a?.parts).toEqual([{ type: "text", text: "Hello world" }])

      useMessages.getState().receive({
        type: "thread.event",
        threadId: "t1",
        seq: 4,
        event: { type: "text_delta", text: " again" },
      })
      useMessages.getState().flush("t1")
      const afterFlush = history()
      if (afterFlush?.status !== "ready") throw new Error("expected ready")
      expect(afterFlush.messageIds).toBe(initialIds)
      expect(afterFlush.byId.a?.parts).toEqual([{ type: "text", text: "Hello world again" }])

      useMessages.getState().receive({
        type: "thread.event",
        threadId: "t1",
        seq: 5,
        event: { type: "text_delta", text: "!" },
      })
      useMessages.getState().receive({
        type: "thread.event",
        threadId: "t1",
        seq: 6,
        event: { type: "turn_completed" },
      })

      const completed = history()
      if (completed?.status !== "ready") throw new Error("expected ready")
      expect(completed.messageIds).toBe(initialIds)
      expect(completed.byId.a?.parts).toEqual([{ type: "text", text: "Hello world again!" }])
      expect(completed.byId.a?.completedAt).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it("increments todoVersion only for todo tools and user messages, not ordinary tool calls", async () => {
    await loadReadyPage(1, [{ ...assistant("a"), completedAt: null, parts: [] }], false)
    const version = () => {
      const current = history()
      return current?.status === "ready" ? current.todoVersion : -1
    }
    const base = version()

    useMessages.getState().receive({
      type: "thread.event",
      threadId: "t1",
      seq: 2,
      event: { type: "tool_call_started", callId: "c1", name: "Bash", input: { command: "ls" } },
    })
    useMessages.getState().receive({
      type: "thread.event",
      threadId: "t1",
      seq: 3,
      event: { type: "tool_call_finished", callId: "c1", output: "ok", isError: false },
    })
    expect(version()).toBe(base)

    useMessages.getState().receive({
      type: "thread.event",
      threadId: "t1",
      seq: 4,
      event: { type: "tool_call_started", callId: "c2", name: "TodoWrite", input: { todos: [] } },
    })
    expect(version()).toBe(base + 1)

    useMessages.getState().receive({
      type: "thread.event",
      threadId: "t1",
      seq: 5,
      event: { type: "tool_call_finished", callId: "c2", output: "ok", isError: false },
    })
    expect(version()).toBe(base + 2)
  })
})

describe("reset thread", () => {
  watchThreadInEachTest()
  const emptied = (beforeMessageId: string) => ({
    type: "transcript.truncated" as const,
    threadId: "t1",
    seq: 2,
    beforeMessageId,
  })

  it("empties a loaded thread in place", async () => {
    await loadReady(1, ["a", "b"])
    useMessages.getState().receive(emptied("a"))
    expect(ids()).toEqual([])
  })

  it("reads the thread again when the first message is not on the loaded page", async () => {
    await loadReadyPage(1, [message("y"), message("z")], true)
    useMessages.getState().receive(emptied("a"))
    calls.shift()!.resolve(snapshot(2, []))
    await flush()
    expect(ids()).toEqual([])
  })

  it("reads the thread again when the reset lands while the page is loading", async () => {
    const loading = useMessages.getState().load("t1")
    useMessages.getState().receive(emptied("a"))
    calls.shift()!.resolve({ ...snapshot(1, ["y", "z"]), hasEarlier: true })
    await loading
    calls.shift()!.resolve(snapshot(2, []))
    await flush()
    expect(ids()).toEqual([])
  })
})

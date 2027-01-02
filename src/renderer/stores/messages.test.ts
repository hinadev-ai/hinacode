import { afterEach, beforeEach, expect, test, vi } from "@effect/vitest"
import type { AgentEvent, ApprovalRequest, SecretRequest } from "../../shared/agent.ts"
import type { TranscriptPush } from "../../shared/contract.ts"
import type { Message } from "../../shared/domain.ts"

const threadId = "t1"
const assistant = (text: string): Message => ({
  id: "m1",
  threadId,
  role: "assistant",
  parts: [{ type: "text", text }],
  createdAt: "2026-10-12T00:00:00.000Z",
  completedAt: null,
  usage: null,
  forkPoint: null,
})
const approval: ApprovalRequest = {
  id: "a1",
  threadId,
  provider: "claude",
  kind: "command",
  title: "Run ls",
  detail: "ls",
}

const secretRequest: SecretRequest = { id: "s1", threadId, name: "demo.token", description: "Demo token" }

let transcriptResponse = Promise.withResolvers<unknown>()
let transcriptRequests: string[] = []
const rpc = (_method: string, payload: { threadId: string }) => {
  transcriptRequests.push(payload.threadId)
  return transcriptResponse.promise
}
Object.assign(globalThis, { window: { hinacode: { rpc } } })
const { useMessages } = await import("./messages.ts")
const store = () => useMessages.getState()

beforeEach(() => {
  transcriptResponse = Promise.withResolvers()
  transcriptRequests = []
  useMessages.setState({ byThread: {} })
})

afterEach(() => {
  for (const id of Object.keys(store().byThread)) store().unload(id)
  vi.useRealTimers()
})

const event = (seq: number, agentEvent: AgentEvent, id = threadId): TranscriptPush => ({
  type: "thread.event",
  seq,
  threadId: id,
  event: agentEvent,
})

const ready = (id = threadId) => {
  const history = store().byThread[id]
  if (history?.status !== "ready") throw new Error(`history is ${history?.status ?? "missing"}`)
  return history
}

const loadReady = async (
  id = threadId,
  messages = [{ ...assistant(""), threadId: id }],
  approvals: ApprovalRequest[] = [],
  seq = 0,
) => {
  transcriptResponse = Promise.withResolvers()
  const loading = store().load(id)
  transcriptResponse.resolve({
    result: { messages, approvals, questions: [], secretRequests: [], seq, sequenceScope: "thread" },
  })
  await loading
  vi.useFakeTimers()
}

test("keeps pushes from before, during and after the snapshot exactly once", async () => {
  const loading = store().load(threadId)
  store().receive(event(1, { type: "text_delta", text: "persisted prefix " }))
  store().receive(event(2, { type: "approval_requested", request: approval }))
  store().receive(event(3, { type: "text_delta", text: "while loading " }))
  transcriptResponse.resolve({
    result: {
      messages: [assistant("persisted prefix ")],
      approvals: [approval],
      questions: [],
      secretRequests: [],
      seq: 2,
    },
  })
  await loading
  store().receive(event(4, { type: "text_delta", text: "after load" }))
  store().receive(event(5, { type: "turn_completed" }))

  const history = ready()
  expect(history.messages[0]?.parts).toStrictEqual([
    { type: "text", text: "persisted prefix while loading after load" },
  ])
  expect(history.messages[0]?.completedAt).not.toBe(null)
  expect(history.approvals).toStrictEqual([])
})

test("replays message pushes buffered after the snapshot", async () => {
  const loading = store().load(threadId)
  store().receive({ type: "message.created", seq: 7, message: { ...assistant(""), id: "m2" } })
  store().receive({
    type: "message.updated",
    seq: 8,
    message: { ...assistant("closed"), completedAt: "2026-10-12T00:00:01.000Z" },
  })
  transcriptResponse.resolve({
    result: { messages: [assistant("open")], approvals: [], questions: [], secretRequests: [], seq: 6 },
  })
  await loading

  expect(ready().messages.map((message) => [message.id, message.parts])).toStrictEqual([
    ["m1", [{ type: "text", text: "closed" }]],
    ["m2", [{ type: "text", text: "" }]],
  ])
})

test("drops pushes the snapshot already holds when the reply overtakes them", async () => {
  const loading = store().load(threadId)
  transcriptResponse.resolve({
    result: { messages: [assistant("ab")], approvals: [], questions: [], secretRequests: [], seq: 2 },
  })
  await loading
  vi.useFakeTimers()
  store().receive(event(1, { type: "text_delta", text: "a" }))
  store().receive(event(2, { type: "text_delta", text: "b" }))
  store().receive(event(3, { type: "text_delta", text: "c" }))
  vi.runAllTimers()

  expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "abc" }])
})

test("ignores pushes for threads that were never opened", () => {
  store().receive(event(1, { type: "text_delta", text: "unseen" }))
  expect(store().byThread).toStrictEqual({})
})

test("keeps a secret request until it is resolved or the turn ends", async () => {
  const loading = store().load(threadId)
  transcriptResponse.resolve({
    result: { messages: [assistant("")], approvals: [], questions: [], secretRequests: [], seq: 0 },
  })
  await loading
  store().receive(event(1, { type: "secret_requested", request: secretRequest }))
  expect(ready().secretRequests).toStrictEqual([secretRequest])
  store().receive(event(2, { type: "secret_resolved", requestId: "s1" }))
  expect(ready().secretRequests).toStrictEqual([])

  store().receive(event(3, { type: "secret_requested", request: { ...secretRequest, id: "s2" } }))
  store().receive(event(4, { type: "turn_failed", message: "boom" }))
  expect(ready().secretRequests).toStrictEqual([])
})

test("throttles sustained text deltas to one publication per window and publishes the complete turn immediately", async () => {
  const loading = store().load(threadId)
  transcriptResponse.resolve({
    result: { messages: [assistant("")], approvals: [approval], questions: [], secretRequests: [], seq: 0 },
  })
  await loading

  vi.useFakeTimers()
  let publications = 0
  const unsubscribe = useMessages.subscribe(() => publications++)
  try {
    store().receive(event(1, { type: "text_delta", text: "0" }))
    expect(publications).toBe(1)
    expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "0" }])

    let expected = "0"
    for (let seq = 2; seq <= 26; seq++) {
      vi.advanceTimersByTime(20)
      store().receive(event(seq, { type: "text_delta", text: ` ${seq}` }))
      expected += ` ${seq}`
    }
    expect(publications).toBeLessThanOrEqual(1 + 500 / 100)

    const beforeCompletionPublications = publications
    store().receive(event(27, { type: "turn_completed" }))

    expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: expected }])
    expect(ready().messages[0]?.completedAt).toEqual(expect.any(String))
    expect(ready().approvals).toStrictEqual([])
    expect(publications).toBe(beforeCompletionPublications + 1)
    expect(vi.getTimerCount()).toBe(0)
    vi.runAllTimers()
    expect(publications).toBe(beforeCompletionPublications + 1)
  } finally {
    unsubscribe()
    store().unload(threadId)
    vi.clearAllTimers()
    vi.useRealTimers()
  }
})

test.each(["text_delta", "reasoning_delta"] satisfies AgentEvent["type"][])(
  "%s publishes the first delta at once and the rest at the window end",
  async (type) => {
    await loadReady()
    const published: unknown[] = []
    const unsubscribe = useMessages.subscribe(() => published.push(ready().messages[0]?.parts))
    const parts = (text: string) =>
      type === "text_delta"
        ? [{ type: "text", text }]
        : [
            { type: "text", text: "" },
            { type: "reasoning", text },
          ]
    try {
      store().receive(event(1, { type, text: "a" }))
      expect(published).toStrictEqual([parts("a")])
      expect(vi.getTimerCount()).toBe(1)

      vi.advanceTimersByTime(30)
      store().receive(event(2, { type, text: "b" }))
      vi.advanceTimersByTime(69)
      store().receive(event(3, { type, text: "c" }))
      expect(published).toStrictEqual([parts("a")])
      vi.advanceTimersByTime(1)
      expect(published).toStrictEqual([parts("a"), parts("abc")])
      expect(vi.getTimerCount()).toBe(1)

      vi.advanceTimersByTime(100)
      expect(published).toHaveLength(2)
      expect(vi.getTimerCount()).toBe(0)

      vi.advanceTimersByTime(500)
      store().receive(event(4, { type, text: "d" }))
      expect(published).toStrictEqual([parts("a"), parts("abc"), parts("abcd")])
      vi.advanceTimersByTime(100)
      expect(published).toHaveLength(3)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      unsubscribe()
    }
  },
)

test("approval request and resolution publish held text with the approval state in one update", async () => {
  await loadReady()
  const published: unknown[] = []
  const unsubscribe = useMessages.subscribe(() =>
    published.push({
      parts: ready().messages[0]?.parts,
      approvals: ready().approvals,
    }),
  )
  try {
    store().receive(event(1, { type: "text_delta", text: "before" }))
    store().receive(event(2, { type: "text_delta", text: " request" }))
    store().receive(event(3, { type: "approval_requested", request: approval }))
    expect(published).toStrictEqual([
      { parts: [{ type: "text", text: "before" }], approvals: [] },
      { parts: [{ type: "text", text: "before request" }], approvals: [approval] },
    ])
    expect(vi.getTimerCount()).toBe(0)

    store().receive(event(4, { type: "text_delta", text: " and" }))
    store().receive(event(5, { type: "text_delta", text: " resolution" }))
    store().receive(event(6, { type: "approval_resolved", requestId: approval.id }))
    expect(published.slice(2)).toStrictEqual([
      { parts: [{ type: "text", text: "before request and" }], approvals: [approval] },
      { parts: [{ type: "text", text: "before request and resolution" }], approvals: [] },
    ])
    vi.runAllTimers()
    expect(published).toHaveLength(4)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    unsubscribe()
  }
})

test.each([
  { type: "turn_completed", usage: { inputTokens: 10, outputTokens: 20 } },
  { type: "turn_failed", message: "provider stopped" },
] satisfies AgentEvent[])(
  "$type flushes held reasoning, clears approvals and closes running tools synchronously",
  async (terminal) => {
    await loadReady(
      threadId,
      [
        {
          ...assistant(""),
          parts: [{ type: "tool_call", callId: "c1", name: "shell", input: "ls", status: "running" }],
        },
      ],
      [approval],
    )
    const published: unknown[] = []
    const unsubscribe = useMessages.subscribe(() => published.push(ready()))
    try {
      store().receive(event(1, { type: "reasoning_delta", text: "last" }))
      expect(published).toHaveLength(1)
      store().receive(event(2, { type: "reasoning_delta", text: " thought" }))
      store().receive(event(3, terminal))
      expect(published).toHaveLength(2)
      expect(ready().messages[0]?.parts).toStrictEqual([
        { type: "tool_call", callId: "c1", name: "shell", input: "ls", status: "error" },
        { type: "reasoning", text: "last thought" },
        ...(terminal.type === "turn_failed" ? [{ type: "text", text: "**Error:** provider stopped" }] : []),
      ])
      expect(ready().messages[0]?.completedAt).toEqual(expect.any(String))
      expect(ready().messages[0]?.usage).toStrictEqual(terminal.type === "turn_completed" ? terminal.usage : null)
      expect(ready().approvals).toStrictEqual([])
      expect(vi.getTimerCount()).toBe(0)
      vi.runAllTimers()
      expect(published).toHaveLength(2)
    } finally {
      unsubscribe()
    }
  },
)

test("tool, reasoning, file and session boundaries retain part order and publish held deltas with them", async () => {
  await loadReady()
  const published: unknown[] = []
  const unsubscribe = useMessages.subscribe(() => published.push(ready().messages[0]?.parts))
  try {
    store().receive(event(1, { type: "text_delta", text: "in" }))
    store().receive(event(2, { type: "text_delta", text: "tro" }))
    store().receive(event(3, { type: "tool_call_started", callId: "c1", name: "shell", input: "ls" }))
    expect(published).toHaveLength(2)
    expect(ready().messages[0]?.parts).toStrictEqual([
      { type: "text", text: "intro" },
      { type: "tool_call", callId: "c1", name: "shell", input: "ls", status: "running", startedAt: expect.any(String) },
    ])
    store().receive(event(4, { type: "text_delta", text: "after" }))
    store().receive(event(5, { type: "text_delta", text: " tool" }))
    store().receive(event(6, { type: "reasoning_delta", text: "think" }))
    expect(published).toHaveLength(4)
    expect(ready().messages[0]?.parts.slice(-2)).toStrictEqual([
      { type: "text", text: "after tool" },
      { type: "reasoning", text: "think" },
    ])
    store().receive(event(7, { type: "reasoning_delta", text: " more" }))
    vi.advanceTimersByTime(100)
    expect(published).toHaveLength(5)
    store().receive(event(8, { type: "text_delta", text: "answer" }))
    store().receive(event(9, { type: "file_changed", path: "src/a.ts", diff: "+answer" }))
    expect(published).toHaveLength(7)
    store().receive(event(10, { type: "text_delta", text: "tail" }))
    store().receive(event(11, { type: "tool_call_finished", callId: "c1", output: "files", isError: false }))
    expect(published).toHaveLength(9)
    store().receive(event(12, { type: "text_delta", text: " end" }))
    expect(published).toHaveLength(10)
    expect(ready().messages[0]?.parts.at(-1)).toStrictEqual({ type: "text", text: "tail end" })
    store().receive(event(13, { type: "text_delta", text: " now" }))
    store().receive(event(14, { type: "session_bound", providerSessionId: "s1" }))
    expect(published).toHaveLength(11)
    expect(ready().messages[0]?.parts).toStrictEqual([
      { type: "text", text: "intro" },
      {
        type: "tool_call",
        callId: "c1",
        name: "shell",
        input: "ls",
        status: "done",
        output: "files",
        startedAt: expect.any(String),
      },
      { type: "text", text: "after tool" },
      { type: "reasoning", text: "think more" },
      { type: "text", text: "answer" },
      { type: "file_change", path: "src/a.ts", diff: "+answer" },
      { type: "text", text: "tail end now" },
    ])
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    unsubscribe()
  }
})

test("reasoning followed by text creates a synchronous boundary", async () => {
  await loadReady()
  store().receive(event(1, { type: "reasoning_delta", text: "think" }))
  store().receive(event(2, { type: "reasoning_delta", text: " first" }))
  store().receive(event(3, { type: "text_delta", text: "answer" }))
  expect(ready().messages[0]?.parts).toStrictEqual([
    { type: "text", text: "" },
    { type: "reasoning", text: "think first" },
    { type: "text", text: "answer" },
  ])
  expect(vi.getTimerCount()).toBe(1)
  vi.advanceTimersByTime(100)
  expect(vi.getTimerCount()).toBe(0)
})

test("message replacement wins over held deltas before steering opens another assistant message", async () => {
  await loadReady()
  const published: unknown[] = []
  const unsubscribe = useMessages.subscribe(() => published.push(ready().messages))
  try {
    store().receive(event(1, { type: "text_delta", text: "stale" }))
    store().receive(event(2, { type: "text_delta", text: " draft" }))
    const replaced = { ...assistant("authoritative"), completedAt: "2026-10-12T00:00:01.000Z" }
    store().receive({ type: "message.updated", seq: 3, message: replaced })
    expect(published).toHaveLength(2)
    expect(published.at(-1)).toStrictEqual([replaced])
    expect(vi.getTimerCount()).toBe(0)
    store().receive(event(4, { type: "text_delta", text: " before" }))
    store().receive(event(5, { type: "text_delta", text: " steer" }))
    const user: Message = { ...assistant("steer"), id: "u1", role: "user" }
    store().receive({ type: "message.created", seq: 6, message: user })
    expect(published).toHaveLength(4)
    expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "authoritative before steer" }])
    const next = { ...assistant(""), id: "m2" }
    store().receive({ type: "message.created", seq: 7, message: next })
    store().receive(event(8, { type: "text_delta", text: "new" }))
    store().receive(event(9, { type: "text_delta", text: " response" }))
    store().receive(event(10, { type: "turn_completed" }))
    expect(published).toHaveLength(7)
    expect(ready().messages.map((message) => [message.id, message.parts])).toStrictEqual([
      ["m1", [{ type: "text", text: "authoritative before steer" }]],
      ["u1", [{ type: "text", text: "steer" }]],
      ["m2", [{ type: "text", text: "new response" }]],
    ])
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    unsubscribe()
  }
})

test("interleaved threads keep independent windows and synchronous boundaries", async () => {
  await loadReady()
  await loadReady("t2")
  store().receive(event(1, { type: "text_delta", text: "one" }))
  expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "one" }])
  vi.advanceTimersByTime(20)
  store().receive(event(1, { type: "text_delta", text: "two" }, "t2"))
  expect(ready("t2").messages[0]?.parts).toStrictEqual([{ type: "text", text: "two" }])
  vi.advanceTimersByTime(20)
  store().receive(event(2, { type: "text_delta", text: " more" }))
  store().receive(event(2, { type: "text_delta", text: " too" }, "t2"))
  vi.advanceTimersByTime(60)
  expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "one more" }])
  expect(ready("t2").messages[0]?.parts).toStrictEqual([{ type: "text", text: "two" }])
  store().receive(event(3, { type: "text_delta", text: " final" }))
  store().receive(event(4, { type: "approval_requested", request: approval }))
  expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "one more final" }])
  expect(vi.getTimerCount()).toBe(1)
  vi.advanceTimersByTime(19)
  expect(ready("t2").messages[0]?.parts).toStrictEqual([{ type: "text", text: "two" }])
  vi.advanceTimersByTime(1)
  expect(ready("t2").messages[0]?.parts).toStrictEqual([{ type: "text", text: "two too" }])
  vi.advanceTimersByTime(100)
  expect(vi.getTimerCount()).toBe(0)
})

test("loading keeps raw text and reasoning pushes until snapshot sequence filtering", async () => {
  vi.useFakeTimers()
  const loading = store().load(threadId)
  const pushes = [
    event(1, { type: "text_delta", text: "prefix" }),
    event(2, { type: "reasoning_delta", text: "captured thought" }),
    event(3, { type: "reasoning_delta", text: " later thought" }),
    event(4, { type: "text_delta", text: "after snapshot" }),
  ]
  for (const push of pushes) store().receive(push)
  vi.advanceTimersByTime(500)
  expect(store().byThread[threadId]).toStrictEqual({ status: "loading", loadId: expect.any(Symbol), pending: pushes })
  expect(vi.getTimerCount()).toBe(0)
  transcriptResponse.resolve({
    result: {
      messages: [
        {
          ...assistant("prefix"),
          parts: [
            { type: "text", text: "prefix" },
            { type: "reasoning", text: "captured thought" },
          ],
        },
      ],
      approvals: [],
      questions: [],
      secretRequests: [],
      seq: 2,
    },
  })
  await loading
  expect(ready().messages[0]?.parts).toStrictEqual([
    { type: "text", text: "prefix" },
    { type: "reasoning", text: "captured thought later thought" },
    { type: "text", text: "after snapshot" },
  ])
  store().receive(event(5, { type: "text_delta", text: " live" }))
  vi.advanceTimersByTime(100)
  expect(ready().messages[0]?.parts.at(-1)).toStrictEqual({ type: "text", text: "after snapshot live" })
})

test("unload cancels held deltas and reload uses the authoritative snapshot", async () => {
  await loadReady()
  store().receive(event(1, { type: "text_delta", text: "shown" }))
  store().receive(event(2, { type: "text_delta", text: " held" }))
  vi.advanceTimersByTime(30)
  store().unload(threadId)
  expect(vi.getTimerCount()).toBe(0)
  expect(store().byThread[threadId]).toBeUndefined()
  store().receive(event(3, { type: "text_delta", text: "unloaded" }))
  await loadReady(threadId, [assistant("snapshot")], [], 3)
  store().receive(event(4, { type: "text_delta", text: " fresh" }))
  expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "snapshot fresh" }])
  store().receive(event(5, { type: "reasoning_delta", text: "thought" }))
  store().receive(event(6, { type: "reasoning_delta", text: " discarded" }))
  store().unload(threadId)
  vi.runAllTimers()
  expect(store().byThread[threadId]).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})

test("reconciles pending questions across snapshot, resolution, and turn failure", async () => {
  const request = { id: "q1", threadId, provider: "codex" as const, questions: [] }
  const loading = store().load(threadId)
  transcriptResponse.resolve({
    result: { messages: [assistant("")], approvals: [], questions: [request], secretRequests: [], seq: 1 },
  })
  await loading
  expect(ready().questions).toStrictEqual([request])
  store().receive(event(2, { type: "question_resolved", requestId: request.id }))
  expect(ready().questions).toStrictEqual([])
  store().receive(event(3, { type: "question_requested", request }))
  expect(ready().questions).toStrictEqual([request])
  store().receive(event(4, { type: "turn_failed", message: "Interrupted" }))
  expect(ready().questions).toStrictEqual([])
})

test("clears pending questions immediately when a turn reaches a usage limit", async () => {
  await loadReady()
  const request = { id: "q-limit", threadId, provider: "codex" as const, questions: [] }
  store().receive(event(1, { type: "question_requested", request }))
  expect(ready().questions).toStrictEqual([request])
  store().receive(
    event(2, { type: "turn_limited", limit: { kind: "org_spend", message: "Usage exhausted", reset: null } }),
  )
  expect(ready().questions).toStrictEqual([])
})

const transcript = (text: string, seq: number) => ({
  result: {
    messages: [assistant(text)],
    approvals: [],
    questions: [],
    secretRequests: [],
    seq,
    sequenceScope: "thread",
  },
})

const reloadAfterUnload = () => {
  const first = transcriptResponse
  const firstLoad = store().load(threadId)
  store().unload(threadId)
  store().receive(event(1, { type: "text_delta", text: "while unloaded" }))
  expect(store().byThread[threadId]).toBeUndefined()
  transcriptResponse = Promise.withResolvers()
  const second = transcriptResponse
  const secondLoad = store().load(threadId)
  store().receive(event(2, { type: "text_delta", text: " and after reload" }))
  return { first, firstLoad, second, secondLoad }
}

test.each(["older first", "newer first"])(
  "a reload keeps its own snapshot when the request before unload resolves %s",
  async (order) => {
    const { first, firstLoad, second, secondLoad } = reloadAfterUnload()
    if (order === "older first") {
      first.resolve(transcript("stale", 0))
      await firstLoad
      second.resolve(transcript("while unloaded", 1))
    } else {
      second.resolve(transcript("while unloaded", 1))
      await secondLoad
      first.resolve(transcript("stale", 0))
    }
    await Promise.all([firstLoad, secondLoad])

    expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "while unloaded and after reload" }])
  },
)

test("a failed request from before unload cannot fail the reload", async () => {
  const { first, firstLoad, second, secondLoad } = reloadAfterUnload()
  first.resolve({ error: { tag: "ThreadNotFound", message: "stale failure" } })
  await firstLoad
  expect(store().byThread[threadId]?.status).toBe("loading")
  second.resolve(transcript("while unloaded", 1))
  await secondLoad

  expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "while unloaded and after reload" }])
})

const view = async (...ids: string[]) => {
  for (const id of ids) await loadReady(id)
}
const cached = () => Object.keys(store().byThread).toSorted()
const threadIds = (count: number) => Array.from({ length: count }, (_, index) => `t${index}`)

test("viewing a ninth thread evicts the least recently viewed one", async () => {
  await view(...threadIds(8))
  await store().load("t0")
  await view("t8")

  expect(cached()).toStrictEqual(["t0", "t2", "t3", "t4", "t5", "t6", "t7", "t8"])
})

test("reconnect reloads keep view order so the open thread is never evicted", async () => {
  await view(...threadIds(8))
  const open = "t0"
  await store().load(open)
  for (const id of cached()) {
    transcriptResponse = Promise.withResolvers()
    const reloading = store().reload(id)
    transcriptResponse.resolve(transcript("reloaded", 0))
    await reloading
  }
  await store().reload("never viewed")

  expect(cached()).toStrictEqual(threadIds(8))
  await view("t8")
  expect(cached()).toContain(open)
  expect(cached()).not.toContain("t1")
})

test("a cached thread keeps applying pushes while another thread is open", async () => {
  await view("a", "b")
  store().receive(event(1, { type: "text_delta", text: "streamed " }, "a"))
  store().receive(event(2, { type: "text_delta", text: "in background" }, "a"))
  store().receive(event(3, { type: "turn_completed" }, "a"))
  await store().load("a")

  expect(transcriptRequests).toStrictEqual(["a", "b"])
  expect(ready("a").messages[0]?.parts).toStrictEqual([{ type: "text", text: "streamed in background" }])
  expect(ready("a").messages[0]?.completedAt).toEqual(expect.any(String))
})

test("a failed history retries on the next view", async () => {
  const failing = store().load(threadId)
  transcriptResponse.resolve({ error: { tag: "ThreadNotFound", message: "offline" } })
  await failing
  expect(store().byThread[threadId]?.status).toBe("error")

  await loadReady()
  expect(transcriptRequests).toStrictEqual([threadId, threadId])
  expect(ready().messages).toHaveLength(1)
})

test("a push after a lost one reloads the snapshot instead of applying it", async () => {
  await loadReady()
  store().receive(event(1, { type: "text_delta", text: "kept " }))
  transcriptResponse = Promise.withResolvers()
  store().receive(event(3, { type: "text_delta", text: "after the lost push" }))
  expect(transcriptRequests).toStrictEqual([threadId, threadId])

  vi.useRealTimers()
  transcriptResponse.resolve(transcript("kept lost after the lost push", 3))
  await vi.waitFor(() =>
    expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "kept lost after the lost push" }]),
  )
  store().receive(event(4, { type: "turn_completed" }))
  expect(ready().messages[0]?.completedAt).toEqual(expect.any(String))
  expect(transcriptRequests).toHaveLength(2)
})

test("deltas waiting for the 100 ms flush count as received", async () => {
  await loadReady()
  store().receive(event(1, { type: "text_delta", text: "a" }))
  store().receive(event(2, { type: "text_delta", text: "b" }))
  store().receive(event(3, { type: "tool_call_started", callId: "c1", name: "shell", input: "ls" }))

  expect(transcriptRequests).toStrictEqual([threadId])
  expect(ready().messages[0]?.parts[0]).toStrictEqual({ type: "text", text: "ab" })
})

test("a gap among pushes buffered while loading reloads once the snapshot lands", async () => {
  const loading = store().load(threadId)
  store().receive(event(3, { type: "text_delta", text: "after snapshot" }))
  store().receive(event(5, { type: "text_delta", text: "after the lost push" }))
  transcriptResponse.resolve(transcript("snapshot", 2))
  await loading

  expect(transcriptRequests).toStrictEqual([threadId, threadId])
})

test("a snapshot without a sequence scope accepts globally numbered pushes interleaved with other threads", async () => {
  const loading = store().load(threadId)
  store().receive(event(11, { type: "text_delta", text: " during" }))
  store().receive(event(12, { type: "text_delta", text: "elsewhere" }, "other"))
  store().receive(event(13, { type: "text_delta", text: " load" }))
  transcriptResponse.resolve({
    result: { messages: [assistant("snapshot")], approvals: [], questions: [], secretRequests: [], seq: 10 },
  })
  await loading
  expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "snapshot during load" }])

  store().receive(event(15, { type: "tool_call_started", callId: "c1", name: "shell", input: "ls" }))
  store().receive(event(16, { type: "text_delta", text: "elsewhere" }, "other"))
  store().receive(event(18, { type: "turn_completed" }))
  store().receive(event(18, { type: "text_delta", text: "duplicate" }))

  expect(transcriptRequests).toStrictEqual([threadId])
  expect(ready().messages[0]?.parts).toStrictEqual([
    { type: "text", text: "snapshot during load" },
    expect.objectContaining({ type: "tool_call", callId: "c1" }),
  ])
  expect(ready().messages[0]?.completedAt).toEqual(expect.any(String))
})

test("a duplicate is dropped and a gap behind a held delta reloads", async () => {
  await loadReady()
  store().receive(event(1, { type: "text_delta", text: "a" }))
  store().receive(event(2, { type: "text_delta", text: "b" }))
  store().receive(event(2, { type: "text_delta", text: "b" }))
  vi.advanceTimersByTime(100)
  expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "ab" }])
  store().receive(event(3, { type: "text_delta", text: "c" }))
  transcriptResponse = Promise.withResolvers()
  store().receive(event(5, { type: "text_delta", text: "e" }))
  expect(transcriptRequests).toStrictEqual([threadId, threadId])
  expect(vi.getTimerCount()).toBe(0)

  vi.useRealTimers()
  transcriptResponse.resolve(transcript("abcde", 5))
  await vi.waitFor(() => expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "abcde" }]))
  store().receive(event(6, { type: "text_delta", text: "f" }))
  expect(ready().messages[0]?.parts).toStrictEqual([{ type: "text", text: "abcdef" }])
})

test("each loaded snapshot gets a new id that pushes keep", async () => {
  await loadReady()
  const first = ready().snapshotId
  store().receive(event(1, { type: "text_delta", text: "a" }))
  vi.runAllTimers()
  expect(ready().snapshotId).toBe(first)

  vi.useRealTimers()
  transcriptResponse = Promise.withResolvers()
  const reloading = store().reload(threadId)
  transcriptResponse.resolve({
    result: {
      messages: [assistant("")],
      approvals: [],
      questions: [],
      secretRequests: [],
      seq: 1,
      sequenceScope: "thread",
    },
  })
  await reloading
  expect(ready().snapshotId).not.toBe(first)
})

test("a finish for a call the history does not hold is counted, not folded", async () => {
  await loadReady()
  const before = ready()
  store().receive(event(1, { type: "tool_call_finished", callId: "omitted", output: "late", isError: false }))
  expect(ready().messages).toBe(before.messages)
  expect(ready().missedFinishes).toBe(before.missedFinishes + 1)
})

test("transcript.truncated removes the target turn and later messages and clears pending requests", async () => {
  await loadReady(threadId, [
    { ...assistant("first prompt"), id: "u1", role: "user" },
    { ...assistant("first reply"), id: "a1", completedAt: "2026-10-12T00:00:01.000Z" },
    { ...assistant("second prompt"), id: "u2", role: "user" },
    { ...assistant("second reply"), id: "a2", completedAt: "2026-10-12T00:00:02.000Z" },
  ])
  store().receive(event(1, { type: "approval_requested", request: approval }))
  expect(ready().approvals).toHaveLength(1)

  store().receive({ type: "transcript.truncated", seq: 2, threadId, beforeMessageId: "u2" })

  expect(ready().messages.map((message) => message.id)).toStrictEqual(["u1", "a1"])
  expect(ready().approvals).toStrictEqual([])
  expect(ready().questions).toStrictEqual([])
  expect(ready().secretRequests).toStrictEqual([])
})

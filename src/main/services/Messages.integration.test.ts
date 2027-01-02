import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { SqlClient } from "effect/sql"
import type { Message, MessagePart, ThreadStatus } from "../../shared/domain.ts"
import * as Db from "../db/client.ts"
import { seedThread } from "../db/testing.ts"
import * as Messages from "./Messages.ts"

const withMessages = Effect.provide(Messages.layer.pipe(Layer.provideMerge(Db.layer(":memory:"))))

const runningCall: MessagePart = { type: "tool_call", callId: "c1", name: "Bash", input: {}, status: "running" }

const threadWithTurn = (status: ThreadStatus, completedAt: string | null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const { threadId } = yield* seedThread({ rootPath: `/repo/${crypto.randomUUID()}` })
    yield* sql`UPDATE thread SET status = ${status} WHERE id = ${threadId}`
    yield* sql`INSERT INTO message ${sql.insert({
      id: `${threadId}-turn`,
      threadId,
      role: "assistant",
      parts: JSON.stringify([runningCall]),
      createdAt: "2026-10-31T00:00:00.000Z",
      completedAt,
    })}`
    return threadId
  })

describe("Messages.closeInterrupted", () => {
  it.effect("closes the turns of threads a quit or crash left running", () =>
    withMessages(
      Effect.gen(function* () {
        const open = yield* threadWithTurn("running", null)
        const steered = yield* threadWithTurn("awaiting_approval", "2026-10-31T00:00:01.000Z")
        const quit = yield* threadWithTurn("interrupted", "2026-10-31T00:00:02.000Z")
        const messages = yield* Messages.Messages

        yield* messages.closeInterrupted

        const [closed] = yield* messages.list(open)
        expect(closed?.completedAt).not.toBeNull()
        expect(closed?.parts).toStrictEqual([{ ...runningCall, status: "error" }])
        const [settled] = yield* messages.list(steered)
        expect(settled?.completedAt).toBe("2026-10-31T00:00:01.000Z")
        expect(settled?.parts).toStrictEqual([{ ...runningCall, status: "error" }])
        const [cut] = yield* messages.list(quit)
        expect(cut?.parts).toStrictEqual([{ ...runningCall, status: "error" }])
      }),
    ),
  )

  it.effect("closes the open turn of a thread that crashed outside a running status", () =>
    withMessages(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const unstarted = yield* threadWithTurn("idle", null)
        const finishing = yield* threadWithTurn("idle", null)
        yield* sql`INSERT INTO message ${sql.insert({
          id: `${finishing}-steered`,
          threadId: finishing,
          role: "assistant",
          parts: JSON.stringify([runningCall]),
          createdAt: "2026-10-30T23:59:59.000Z",
          completedAt: "2026-10-31T00:00:00.000Z",
        })}`
        const messages = yield* Messages.Messages

        yield* messages.closeInterrupted

        const [closed] = yield* messages.list(unstarted)
        expect(closed?.completedAt).not.toBeNull()
        expect(closed?.parts).toStrictEqual([{ ...runningCall, status: "error" }])
        const [steered, open] = yield* messages.list(finishing)
        expect(steered?.parts).toStrictEqual([{ ...runningCall, status: "error" }])
        expect(open?.completedAt).not.toBeNull()
      }),
    ),
  )
})

const text = (value: string): MessagePart => ({ type: "text", text: value })

const openTurn = (parts: ReadonlyArray<MessagePart>) =>
  Effect.gen(function* () {
    const { threadId } = yield* seedThread({ rootPath: `/repo/${crypto.randomUUID()}` })
    const message: Message = {
      id: `${threadId}-turn`,
      threadId,
      role: "assistant",
      parts,
      createdAt: "2026-11-03T00:00:00.000Z",
      completedAt: null,
      usage: null,
      forkPoint: null,
    }
    yield* (yield* Messages.Messages).insert(message)
    return message
  })

const partRows = (messageId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    return yield* sql<{ idx: number; part: string }>`
      SELECT idx, part FROM message_part WHERE message_id = ${messageId} ORDER BY idx
    `
  })

describe("Messages.list", () => {
  it.effect("returns a long history in order and lets other work run while it reads", () =>
    withMessages(
      Effect.gen(function* () {
        const messages = yield* Messages.Messages
        const { threadId } = yield* seedThread({ rootPath: "/repo" })
        const history = [5, 4, 3, 2, 1, 0].map((id): Message => ({
          id: `message-${id}`,
          threadId,
          role: "assistant",
          parts: [text(`${id} ${"x".repeat(600 * 1024)}`)],
          createdAt: "2026-11-03T00:00:00.000Z",
          completedAt: id === 0 ? null : "2026-11-03T00:00:01.000Z",
          usage: null,
          forkPoint: null,
        }))
        yield* Effect.forEach(history, messages.insert, { discard: true })
        let turns = 0
        const otherWork = Effect.forever(Effect.sync(() => turns++))

        const listed = yield* Effect.raceFirst(messages.list(threadId), otherWork)

        expect(listed).toStrictEqual(history)
        expect(turns).toBeGreaterThanOrEqual(history.length)
      }),
    ),
  )
})

describe("Messages.update", () => {
  it.effect("saves only the parts of an open message that changed", () =>
    withMessages(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const messages = yield* Messages.Messages
        const previous = yield* openTurn([text("a"), runningCall, text("b")])
        const next: Message = {
          ...previous,
          parts: [previous.parts[0]!, previous.parts[1]!, text("b, longer"), text("c")],
        }
        const tampered = JSON.stringify(text("untouched"))
        yield* sql`UPDATE message_part SET part = ${tampered} WHERE message_id = ${previous.id} AND idx = 0`

        yield* messages.update(next, previous)

        expect(yield* partRows(previous.id)).toStrictEqual([
          { idx: 0, part: tampered },
          { idx: 1, part: JSON.stringify(runningCall) },
          { idx: 2, part: JSON.stringify(text("b, longer")) },
          { idx: 3, part: JSON.stringify(text("c")) },
        ])
        const [saved] = yield* messages.list(previous.threadId)
        expect(saved?.parts).toStrictEqual([text("untouched"), ...next.parts.slice(1)])
        expect(yield* sql`SELECT parts FROM message WHERE id = ${previous.id}`).toStrictEqual([{ parts: "[]" }])
      }),
    ),
  )

  it.effect("moves the parts of a message back into its row when it closes", () =>
    withMessages(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const messages = yield* Messages.Messages
        const previous = yield* openTurn([text("searchable words")])
        const closed: Message = { ...previous, completedAt: "2026-11-03T00:00:01.000Z" }
        yield* sql`DELETE FROM message_cjk_stale`

        yield* messages.update(closed, previous)

        expect(yield* partRows(previous.id)).toStrictEqual([])
        const [row] = yield* sql<{ parts: string }>`SELECT parts FROM message WHERE id = ${previous.id}`
        expect(JSON.parse(row?.parts ?? "null")).toStrictEqual(closed.parts)
        expect(yield* messages.list(previous.threadId)).toStrictEqual([closed])
        const [fts] = yield* sql<{ body: string }>`
          SELECT body FROM message_fts WHERE rowid = (SELECT rowid FROM message WHERE id = ${previous.id})
        `
        expect(fts?.body).toContain("searchable words")
        expect(
          yield* sql`SELECT 1 AS stale FROM message_cjk_stale WHERE rowid = (SELECT rowid FROM message WHERE id = ${previous.id})`,
        ).toStrictEqual([{ stale: 1 }])
      }),
    ),
  )
})

const toolOutputOf = (messages: typeof Messages.Messages.Service, call: Messages.ToolCallRef) =>
  Effect.map(
    messages.toolCall(call),
    Option.map(({ output }) => output),
  )

describe("Messages.toolCall with a repeated call id", () => {
  const callWith = (output: string): MessagePart => ({ ...runningCall, status: "done", output })

  it.effect("reads only the requested message, open or closed", () =>
    withMessages(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const messages = yield* Messages.Messages
        const first = yield* openTurn([callWith("first")])
        const second: Message = { ...first, id: `${first.threadId}-second`, parts: [callWith("second")] }
        yield* messages.insert(second)
        const toolOutput = (messageId: string) =>
          toolOutputOf(messages, { threadId: first.threadId, messageId, callId: "c1" })

        expect(yield* toolOutput(first.id)).toStrictEqual(Option.some("first"))
        expect(yield* toolOutput(second.id)).toStrictEqual(Option.some("second"))
        expect(yield* toolOutput(`${first.threadId}-missing`)).toStrictEqual(Option.none())
        expect(
          yield* toolOutputOf(messages, { threadId: first.threadId, messageId: first.id, callId: "missing" }),
        ).toStrictEqual(Option.none())

        yield* messages.update({ ...first, completedAt: "2026-11-03T00:00:01.000Z" }, first)
        expect(yield* toolOutput(first.id)).toStrictEqual(Option.some("first"))
        expect(yield* toolOutput(second.id)).toStrictEqual(Option.some("second"))
        expect(yield* toolOutput(`${first.threadId}-missing`)).toStrictEqual(Option.none())
        expect(yield* sql`SELECT 1 FROM message_part WHERE message_id = ${first.id}`).toStrictEqual([])
      }),
    ),
  )

  it.effect("never reads another thread's message", () =>
    withMessages(
      Effect.gen(function* () {
        const messages = yield* Messages.Messages
        const open = yield* openTurn([callWith("open")])
        const closed = yield* threadWithTurn("idle", "2026-10-31T00:00:00.000Z")
        const { threadId: other } = yield* seedThread({ rootPath: `/repo/${crypto.randomUUID()}` })

        expect(yield* toolOutputOf(messages, { threadId: other, messageId: open.id, callId: "c1" })).toStrictEqual(
          Option.none(),
        )
        expect(yield* toolOutputOf(messages, { threadId: other, callId: "c1" })).toStrictEqual(Option.none())
        expect(
          yield* toolOutputOf(messages, { threadId: closed, messageId: `${closed}-turn`, callId: "c1" }),
        ).toStrictEqual(Option.none())
      }),
    ),
  )

  it.effect("searches the whole thread when a client sends no message id", () =>
    withMessages(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const messages = yield* Messages.Messages
        const open = yield* openTurn([callWith("open")])
        yield* sql`INSERT INTO message ${sql.insert({
          id: `${open.threadId}-closed`,
          threadId: open.threadId,
          role: "assistant",
          parts: JSON.stringify([{ ...runningCall, callId: "c2", status: "done", output: "closed" }]),
          createdAt: "2026-11-02T00:00:00.000Z",
          completedAt: "2026-11-02T00:00:01.000Z",
        })}`

        expect(yield* toolOutputOf(messages, { threadId: open.threadId, callId: "c1" })).toStrictEqual(
          Option.some("open"),
        )
        expect(yield* toolOutputOf(messages, { threadId: open.threadId, callId: "c2" })).toStrictEqual(
          Option.some("closed"),
        )
        expect(yield* toolOutputOf(messages, { threadId: open.threadId, callId: "c3" })).toStrictEqual(Option.none())
      }),
    ),
  )
})

describe("message_part", () => {
  it.effect("goes away with its thread", () =>
    withMessages(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const message = yield* openTurn([text("a"), text("b")])

        yield* sql`DELETE FROM thread WHERE id = ${message.threadId}`

        expect(yield* partRows(message.id)).toStrictEqual([])
      }),
    ),
  )
})

describe("Messages.closeInterrupted with open parts", () => {
  it.effect("closes an open message whose parts live in message_part", () =>
    withMessages(
      Effect.gen(function* () {
        const messages = yield* Messages.Messages
        const message = yield* openTurn([text("a"), runningCall])

        yield* messages.closeInterrupted

        const [closed] = yield* messages.list(message.threadId)
        expect(closed?.completedAt).not.toBeNull()
        expect(closed?.parts).toStrictEqual([text("a"), { ...runningCall, status: "error" }])
        expect(yield* partRows(message.id)).toStrictEqual([])
      }),
    ),
  )
})

describe("Messages.closeInterrupted end time", () => {
  it.effect("ends an open turn at its last tool call, not at the restart", () =>
    withMessages(
      Effect.gen(function* () {
        const message = yield* openTurn([
          text("working"),
          { ...runningCall, startedAt: "2026-11-03T00:00:05.000Z" },
          { ...runningCall, callId: "c2", startedAt: "2026-11-03T00:00:09.000Z" },
        ])
        const messages = yield* Messages.Messages

        yield* messages.closeInterrupted

        const [closed] = yield* messages.list(message.threadId)
        expect(closed?.completedAt).toBe("2026-11-03T00:00:09.000Z")
      }),
    ),
  )

  it.effect("ends an open turn without tool calls at its start", () =>
    withMessages(
      Effect.gen(function* () {
        const message = yield* openTurn([text("thinking")])
        const messages = yield* Messages.Messages

        yield* messages.closeInterrupted

        const [closed] = yield* messages.list(message.threadId)
        expect(closed?.completedAt).toBe(message.createdAt)
      }),
    ),
  )
})

const todoWrite = (callId: string, todos: ReadonlyArray<{ content: string; status: string }>): MessagePart => ({
  type: "tool_call",
  callId,
  name: "TodoWrite",
  input: { todos },
  status: "done",
})

describe("Messages.currentTodos", () => {
  it.effect("stops at the newest replace-all todo call without decoding older messages", () =>
    withMessages(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const messages = yield* Messages.Messages
        const { threadId } = yield* seedThread({ rootPath: `/repo/${crypto.randomUUID()}` })
        yield* sql`INSERT INTO message ${sql.insert({
          id: "m-old-broken",
          threadId,
          role: "assistant",
          parts: JSON.stringify([{ type: "tool_call", callId: 12345, name: "TodoWrite", input: {}, status: "done" }]),
          createdAt: "2026-11-03T00:00:00.000Z",
          completedAt: "2026-11-03T00:00:01.000Z",
        })}`
        yield* messages.insert({
          id: "m-user",
          threadId,
          role: "user",
          parts: [text("plan")],
          createdAt: "2026-11-03T00:00:02.000Z",
          completedAt: "2026-11-03T00:00:02.000Z",
          usage: null,
          forkPoint: null,
        })
        yield* messages.insert({
          id: "m-latest",
          threadId,
          role: "assistant",
          parts: [
            text("working"),
            todoWrite("c1", [
              { content: "Step 1", status: "completed" },
              { content: "Step 2", status: "in_progress" },
            ]),
            {
              type: "tool_call",
              callId: "sub",
              parentCallId: "agent-1",
              name: "TodoWrite",
              input: { todos: [{ content: "Subagent step", status: "pending" }] },
              status: "done",
            },
          ],
          createdAt: "2026-11-03T00:00:03.000Z",
          completedAt: "2026-11-03T00:00:04.000Z",
          usage: null,
          forkPoint: null,
        })

        expect(yield* messages.currentTodos(threadId)).toStrictEqual([
          { text: "Step 1", status: "completed" },
          { text: "Step 2", status: "in_progress" },
        ])
      }),
    ),
  )

  it.effect("returns empty immediately when a newer user message follows the last todo call", () =>
    withMessages(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const messages = yield* Messages.Messages
        const { threadId } = yield* seedThread({ rootPath: `/repo/${crypto.randomUUID()}` })
        yield* sql`INSERT INTO message ${sql.insert({
          id: "m-old-broken",
          threadId,
          role: "assistant",
          parts: JSON.stringify([{ type: "tool_call", callId: 12345, name: "TodoWrite", input: {}, status: "done" }]),
          createdAt: "2026-11-03T00:00:00.000Z",
          completedAt: "2026-11-03T00:00:01.000Z",
        })}`
        yield* messages.insert({
          id: "m-user-new",
          threadId,
          role: "user",
          parts: [text("next turn")],
          createdAt: "2026-11-03T00:00:02.000Z",
          completedAt: "2026-11-03T00:00:02.000Z",
          usage: null,
          forkPoint: null,
        })
        yield* messages.insert({
          id: "m-reply",
          threadId,
          role: "assistant",
          parts: [text("no todos here")],
          createdAt: "2026-11-03T00:00:03.000Z",
          completedAt: "2026-11-03T00:00:04.000Z",
          usage: null,
          forkPoint: null,
        })

        expect(yield* messages.currentTodos(threadId)).toStrictEqual([])
      }),
    ),
  )

  it.effect("replays incremental TaskCreate and TaskUpdate calls across turns and live overlays", () =>
    withMessages(
      Effect.gen(function* () {
        const messages = yield* Messages.Messages
        const { threadId } = yield* seedThread({ rootPath: `/repo/${crypto.randomUUID()}` })
        yield* messages.insert({
          id: "m-create",
          threadId,
          role: "assistant",
          parts: [
            {
              type: "tool_call",
              callId: "tc1",
              name: "TaskCreate",
              input: { subject: "Ship perf fixes" },
              output: "Task #1 created",
              status: "done",
            },
          ],
          createdAt: "2026-11-03T00:00:01.000Z",
          completedAt: "2026-11-03T00:00:02.000Z",
          usage: null,
          forkPoint: null,
        })
        yield* messages.insert({
          id: "m-user",
          threadId,
          role: "user",
          parts: [text("continue")],
          createdAt: "2026-11-03T00:00:03.000Z",
          completedAt: "2026-11-03T00:00:03.000Z",
          usage: null,
          forkPoint: null,
        })
        const open: Message = {
          id: "m-open",
          threadId,
          role: "assistant",
          parts: [],
          createdAt: "2026-11-03T00:00:04.000Z",
          completedAt: null,
          usage: null,
          forkPoint: null,
        }
        yield* messages.insert(open)

        const liveUpdate: Message = {
          ...open,
          parts: [
            {
              type: "tool_call",
              callId: "tu1",
              name: "TaskUpdate",
              input: { taskId: "1", status: "completed" },
              status: "done",
            },
          ],
        }

        expect(yield* messages.currentTodos(threadId, () => new Map([[open.id, liveUpdate]]))).toStrictEqual([
          { text: "Ship perf fixes", status: "completed" },
        ])
      }),
    ),
  )

  it.effect("reads unicode-escaped todo tool names and batches long incremental histories", () =>
    withMessages(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const messages = yield* Messages.Messages
        const { threadId: escapedThread } = yield* seedThread({ rootPath: `/repo/${crypto.randomUUID()}` })
        yield* sql`INSERT INTO message ${sql.insert({
          id: "m-escaped",
          threadId: escapedThread,
          role: "assistant",
          parts:
            '[{"type":"tool_call","callId":"c1","name":"\\u0054odoWrite","input":{"todos":[{"content":"Escaped task","status":"in_progress"}]},"status":"done"}]',
          createdAt: "2026-11-03T00:00:01.000Z",
          completedAt: "2026-11-03T00:00:02.000Z",
        })}`
        expect(yield* messages.currentTodos(escapedThread)).toStrictEqual([
          { text: "Escaped task", status: "in_progress" },
        ])

        const { threadId: longThread } = yield* seedThread({ rootPath: `/repo/${crypto.randomUUID()}` })
        yield* messages.insert({
          id: "m-long-create",
          threadId: longThread,
          role: "assistant",
          parts: [
            {
              type: "tool_call",
              callId: "tc1",
              name: "TaskCreate",
              input: { subject: "Batched task" },
              output: "Task #1 created",
              status: "done",
            },
          ],
          createdAt: "2026-11-03T00:00:00.000Z",
          completedAt: "2026-11-03T00:00:00.000Z",
          usage: null,
          forkPoint: null,
        })
        for (let i = 1; i <= 20; i++) {
          const at = new Date(Date.UTC(2026, 10, 3, 0, 0, i)).toISOString()
          yield* messages.insert({
            id: `m-long-mid-${i}`,
            threadId: longThread,
            role: "assistant",
            parts: [text(`step ${i}`)],
            createdAt: at,
            completedAt: at,
            usage: null,
            forkPoint: null,
          })
        }
        yield* messages.insert({
          id: "m-long-update",
          threadId: longThread,
          role: "assistant",
          parts: [
            {
              type: "tool_call",
              callId: "tu1",
              name: "TaskUpdate",
              input: { taskId: "1", status: "completed" },
              status: "done",
            },
          ],
          createdAt: "2026-11-03T00:01:00.000Z",
          completedAt: "2026-11-03T00:01:01.000Z",
          usage: null,
          forkPoint: null,
        })

        expect(yield* messages.currentTodos(longThread)).toStrictEqual([{ text: "Batched task", status: "completed" }])
      }),
    ),
  )

  it.effect("stops at a valid newest replace-all call before decoding an older broken message in the same batch", () =>
    withMessages(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const messages = yield* Messages.Messages
        const { threadId } = yield* seedThread({ rootPath: `/repo/${crypto.randomUUID()}` })
        yield* sql`INSERT INTO message ${sql.insert({
          id: "m-same-batch-broken",
          threadId,
          role: "assistant",
          parts: JSON.stringify([{ type: "tool_call", callId: 12345, name: "TodoWrite", input: {}, status: "done" }]),
          createdAt: "2026-11-03T00:00:01.000Z",
          completedAt: "2026-11-03T00:00:01.000Z",
        })}`
        yield* messages.insert({
          id: "m-same-batch-valid",
          threadId,
          role: "assistant",
          parts: [todoWrite("c1", [{ content: "Fresh plan", status: "pending" }])],
          createdAt: "2026-11-03T00:00:02.000Z",
          completedAt: "2026-11-03T00:00:02.000Z",
          usage: null,
          forkPoint: null,
        })

        expect(yield* messages.currentTodos(threadId)).toStrictEqual([{ text: "Fresh plan", status: "pending" }])
      }),
    ),
  )
})

describe("Messages.lastReply", () => {
  it.effect("is the newest reply with words, not a change of agent or a turn without text", () =>
    withMessages(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const { threadId } = yield* seedThread({ rootPath: `/repo/${crypto.randomUUID()}` })
        const messages = yield* Messages.Messages
        expect(Option.isNone(yield* messages.lastReply(threadId))).toBe(true)
        const store = (id: string, minute: number, parts: ReadonlyArray<object>) =>
          sql`INSERT INTO message ${sql.insert({
            id,
            threadId,
            role: "assistant",
            parts: JSON.stringify(parts),
            createdAt: `2026-10-31T00:0${minute}:00.000Z`,
            completedAt: `2026-10-31T00:0${minute}:30.000Z`,
          })}`
        yield* store("older", 1, [{ type: "text", text: "Not yet." }])
        yield* store("question", 2, [{ type: "text", text: "Shall I merge it?" }])
        yield* store("blank", 3, [
          { ...runningCall, status: "done" },
          { type: "text", text: "\n\n" },
        ])
        expect(Option.getOrThrow(yield* messages.lastReply(threadId)).id).toBe("question")
      }),
    ),
  )
})

import { Context, Effect, Layer, Option, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import { ForkPoint, TokenUsage } from "../../shared/agent.ts"
import { Message, MessagePart } from "../../shared/domain.ts"
import { failRunningParts } from "../../shared/foldEvent.ts"
import {
  currentTodos as extractCurrentTodos,
  isLeadTodoCall,
  isTodoTool,
  type Todo,
  todosInCall,
} from "../../shared/todos.ts"
import { nowIso } from "./clock.ts"
import { type PersistenceError, persistence } from "./errors.ts"

const MessageWriteRow = Schema.Struct({
  id: Message.fields.id,
  threadId: Message.fields.threadId,
  role: Message.fields.role,
  createdAt: Message.fields.createdAt,
  completedAt: Message.fields.completedAt,
  parts: Schema.fromJsonString(Schema.Array(MessagePart)),
  usage: Schema.NullOr(Schema.fromJsonString(TokenUsage)),
  forkPoint: Schema.NullOr(Schema.fromJsonString(ForkPoint)),
})

const MessageReadRow = Schema.Struct({
  ...MessageWriteRow.fields,
  hasCheckpoint: Schema.BooleanFromBit,
})

const toMessage = ({ hasCheckpoint, ...rest }: typeof MessageReadRow.Type): Message =>
  hasCheckpoint ? { ...rest, hasCheckpoint: true } : rest

const BYTES_PER_TURN = 1024 * 1024

interface MessagePosition {
  readonly createdAt: string
  readonly rowid: number
}

const rangesPerTurn = (sizes: ReadonlyArray<MessagePosition & { readonly bytes: number }>) => {
  const ranges: Array<{ readonly first: MessagePosition; last: MessagePosition; bytes: number }> = []
  for (const { bytes, ...position } of sizes) {
    const range = ranges.at(-1)
    if (range === undefined || range.bytes + bytes > BYTES_PER_TURN) {
      ranges.push({ first: position, last: position, bytes })
    } else {
      range.last = position
      range.bytes += bytes
    }
  }
  return ranges
}

export interface ToolCallRef {
  readonly threadId: string
  readonly messageId?: string | undefined
  readonly callId: string
}

export const REPLACE_ALL_TODO_TOOLS = new Set(["write_todos", "TodoWrite", "update_plan", "update_steps"])

export const isValidReplaceAllTodoCall = (part: MessagePart): boolean =>
  isLeadTodoCall(part) && REPLACE_ALL_TODO_TOOLS.has(part.name) && todosInCall(part) !== null

const isRawLeadTodoCall = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  value.type === "tool_call" &&
  (!("parentCallId" in value) || value.parentCallId === undefined) &&
  "name" in value &&
  typeof value.name === "string" &&
  isTodoTool(value.name)

export class Messages extends Context.Service<
  Messages,
  {
    readonly list: (threadId: string) => Effect.Effect<ReadonlyArray<Message>, PersistenceError>
    readonly currentTodos: (
      threadId: string,
      liveMessages?: () => ReadonlyMap<string, Message>,
    ) => Effect.Effect<ReadonlyArray<Todo>, PersistenceError>
    readonly has: (id: string) => Effect.Effect<boolean, PersistenceError>
    readonly toolOutput: (call: ToolCallRef) => Effect.Effect<Option.Option<unknown>, PersistenceError>
    readonly insert: (message: Message) => Effect.Effect<void, PersistenceError>
    readonly update: (
      message: Message,
      previous: Message,
    ) => Effect.Effect<{ readonly bytes: number }, PersistenceError>
    readonly closeInterrupted: Effect.Effect<void, PersistenceError>
  }
>()("hinacode/Messages") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const encodeRow = Schema.encodeEffect(MessageWriteRow)
  const encodePart = Schema.encodeEffect(Schema.fromJsonString(MessagePart))
  const decodePart = Schema.decodeUnknownEffect(MessagePart)

  const messageColumns = sql.literal(`
    message.id, message.thread_id, message.role, message.created_at, message.completed_at, message.usage, message.fork_point,
    EXISTS(SELECT 1 FROM turn_checkpoint WHERE turn_checkpoint.message_id = message.id) AS has_checkpoint,
    coalesce(
      (SELECT '[' || group_concat(part, ',' ORDER BY idx) || ']' FROM message_part WHERE message_id = message.id),
      message.parts
    ) AS parts
  `)

  const messageSizes = (threadId: string) => sql<MessagePosition & { readonly bytes: number }>`
    SELECT created_at, rowid, octet_length(parts) + coalesce(
      (SELECT sum(octet_length(part)) FROM message_part WHERE message_id = message.id), 0
    ) AS bytes
    FROM message WHERE thread_id = ${threadId} ORDER BY created_at, rowid
  `

  const Position = Schema.Struct({ createdAt: Schema.String, rowid: Schema.Number })
  const findInRange = SqlSchema.findAll({
    Request: Schema.Struct({ threadId: Schema.String, first: Position, last: Position }),
    Result: MessageReadRow,
    execute: ({ threadId, first, last }) =>
      sql`
        SELECT ${messageColumns} FROM message
        WHERE thread_id = ${threadId}
          AND (created_at, rowid) BETWEEN (${first.createdAt}, ${first.rowid}) AND (${last.createdAt}, ${last.rowid})
        ORDER BY created_at, rowid
      `.pipe(Effect.tap(Effect.yieldNow)),
  })

  const findToolOutput = SqlSchema.findOneOption({
    Request: Schema.Struct({
      threadId: Schema.String,
      messageId: Schema.optional(Schema.String),
      callId: Schema.String,
    }),
    Result: Schema.Struct({ output: Schema.fromJsonString(Schema.Unknown) }),
    execute: ({ threadId, messageId, callId }) => {
      const inMessage = messageId === undefined ? sql.literal("") : sql`AND message.id = ${messageId}`
      return sql`
      SELECT part.value -> '$.output' AS output
      FROM message, json_each(message.parts) AS part
      WHERE message.thread_id = ${threadId}
        ${inMessage}
        AND json_extract(part.value, '$.type') = 'tool_call'
        AND json_extract(part.value, '$.callId') = ${callId}
        AND part.value -> '$.output' IS NOT NULL
      UNION ALL
      SELECT message_part.part -> '$.output' AS output
      FROM message JOIN message_part ON message_part.message_id = message.id
      WHERE message.thread_id = ${threadId}
        ${inMessage}
        AND json_extract(message_part.part, '$.type') = 'tool_call'
        AND json_extract(message_part.part, '$.callId') = ${callId}
        AND message_part.part -> '$.output' IS NOT NULL
    `
    },
  })

  const findInterrupted = SqlSchema.findAll({
    Request: Schema.Void,
    Result: MessageReadRow,
    execute: () => sql`
      SELECT ${messageColumns} FROM message
      WHERE role = 'assistant'
      AND thread_id IN (
        SELECT id FROM thread WHERE status IN ('running', 'awaiting_approval', 'interrupted', 'limited')
        UNION SELECT thread_id FROM message WHERE completed_at IS NULL
      )
      AND (
        completed_at IS NULL OR EXISTS (
          SELECT 1 FROM json_each(message.parts)
          WHERE json_extract(value, '$.type') = 'tool_call' AND json_extract(value, '$.status') = 'running'
        )
      )
    `,
  })

  const saveOpenParts = (message: Message, previous: Message) =>
    Effect.gen(function* () {
      const rows = yield* Effect.forEach(
        message.parts.flatMap((part, idx) => (part === previous.parts[idx] ? [] : [{ part, idx }])),
        ({ part, idx }) => encodePart(part).pipe(Effect.map((json) => ({ messageId: message.id, idx, part: json }))),
      )
      if (rows.length > 0) yield* sql`INSERT OR REPLACE INTO message_part ${sql.insert(rows)}`
      if (message.parts.length < previous.parts.length) {
        yield* sql`DELETE FROM message_part WHERE message_id = ${message.id} AND idx >= ${message.parts.length}`
      }
      return { bytes: rows.reduce((total, row) => total + row.part.length, 0) }
    })

  const saveClosed = (message: Message) =>
    encodeRow(message).pipe(
      Effect.flatMap((row) =>
        sql`
          UPDATE message
          SET parts = ${row.parts}, completed_at = ${row.completedAt}, usage = ${row.usage}, fork_point = ${row.forkPoint}
          WHERE id = ${row.id}
        `.pipe(
          Effect.andThen(sql`DELETE FROM message_part WHERE message_id = ${row.id}`),
          sql.withTransaction,
          Effect.as({ bytes: row.parts.length }),
        ),
      ),
    )

  const update = (message: Message, previous: Message) =>
    (message.completedAt === null ? saveOpenParts(message, previous) : saveClosed(message)).pipe(
      Effect.mapError(persistence("messages.update")),
    )

  const insertOpen = (message: Message) => {
    const empty = { ...message, parts: [] }
    return encodeRow(empty).pipe(
      Effect.flatMap((row) => sql`INSERT INTO message ${sql.insert(row)}`),
      Effect.andThen(saveOpenParts(message, empty)),
      sql.withTransaction,
      Effect.asVoid,
    )
  }

  const insertClosed = (message: Message) =>
    encodeRow(message).pipe(
      Effect.flatMap((row) => sql`INSERT INTO message ${sql.insert(row)}`),
      Effect.asVoid,
    )

  const closeInterrupted = Effect.gen(function* () {
    const now = yield* nowIso
    const interrupted = (yield* findInterrupted(undefined).pipe(
      Effect.mapError(persistence("messages.closeInterrupted")),
    )).map(toMessage)
    yield* Effect.forEach(
      interrupted,
      (message) =>
        update(
          { ...message, parts: failRunningParts(message.parts), completedAt: message.completedAt ?? now },
          message,
        ),
      { discard: true },
    )
  })

  const findMessageRolesReverse = (threadId: string) =>
    sql<{ readonly id: string; readonly role: "user" | "assistant" }>`
      SELECT id, role FROM message WHERE thread_id = ${threadId} ORDER BY created_at DESC, rowid DESC
    `

  const findRawTodoParts = (messageId: string) =>
    sql<{ readonly parts: string | null }>`
      SELECT
        CASE
          WHEN EXISTS (SELECT 1 FROM message_part WHERE message_id = message.id) THEN
            CASE
              WHEN EXISTS (
                SELECT 1 FROM message_part
                WHERE message_id = message.id
                  AND (
                    instr(part, '"write_todos"') > 0
                    OR instr(part, '"TodoWrite"') > 0
                    OR instr(part, '"update_plan"') > 0
                    OR instr(part, '"update_steps"') > 0
                    OR instr(part, '"TaskCreate"') > 0
                    OR instr(part, '"TaskUpdate"') > 0
                  )
              ) THEN (SELECT '[' || group_concat(part, ',' ORDER BY idx) || ']' FROM message_part WHERE message_id = message.id)
              ELSE NULL
            END
          ELSE
            CASE
              WHEN (
                instr(parts, '"write_todos"') > 0
                OR instr(parts, '"TodoWrite"') > 0
                OR instr(parts, '"update_plan"') > 0
                OR instr(parts, '"update_steps"') > 0
                OR instr(parts, '"TaskCreate"') > 0
                OR instr(parts, '"TaskUpdate"') > 0
              ) THEN parts
              ELSE NULL
            END
        END AS parts
      FROM message
      WHERE id = ${messageId}
    `

  const leadTodoPartsOf = (messageId: string) =>
    Effect.gen(function* () {
      const [row] = yield* findRawTodoParts(messageId)
      if (row?.parts == null) return [] as ReadonlyArray<MessagePart>
      const parsed: unknown = yield* Effect.try(() => JSON.parse(row.parts!) as unknown)
      if (!Array.isArray(parsed)) return [] as ReadonlyArray<MessagePart>
      const candidates = parsed.filter(isRawLeadTodoCall)
      if (candidates.length === 0) return [] as ReadonlyArray<MessagePart>
      return yield* Effect.forEach(candidates, (candidate) => decodePart(candidate))
    })

  const currentTodos = (threadId: string, liveMessages?: () => ReadonlyMap<string, Message>) =>
    Effect.gen(function* () {
      const rows = yield* findMessageRolesReverse(threadId)
      const live = liveMessages?.()
      const partBatches: Array<ReadonlyArray<MessagePart>> = []
      let seenTodo = false

      for (const row of rows) {
        const liveMessage = live?.get(row.id)
        if (liveMessage !== undefined) {
          const leadParts = liveMessage.parts.filter(isLeadTodoCall)
          if (leadParts.length > 0) {
            seenTodo = true
            partBatches.push(leadParts)
            if (leadParts.some(isValidReplaceAllTodoCall)) break
          }
          continue
        }
        if (row.role === "user") {
          if (!seenTodo) return [] as ReadonlyArray<Todo>
          continue
        }
        const leadParts = yield* leadTodoPartsOf(row.id)
        if (leadParts.length > 0) {
          seenTodo = true
          partBatches.push(leadParts)
          if (leadParts.some(isValidReplaceAllTodoCall)) break
        }
      }

      if (partBatches.length === 0) return [] as ReadonlyArray<Todo>
      const orderedParts = partBatches.toReversed().flat()
      const synthetic: Message = {
        id: "",
        threadId,
        role: "assistant",
        parts: orderedParts,
        createdAt: "",
        completedAt: null,
        usage: null,
        forkPoint: null,
      }
      return extractCurrentTodos([synthetic])
    }).pipe(Effect.mapError(persistence("messages.currentTodos")))

  return Messages.of({
    list: (threadId) =>
      messageSizes(threadId).pipe(
        Effect.flatMap((sizes) =>
          Effect.forEach(rangesPerTurn(sizes), ({ first, last }) => findInRange({ threadId, first, last })),
        ),
        Effect.map((ranges) => ranges.flat().map(toMessage)),
        Effect.mapError(persistence("messages.list")),
      ),
    currentTodos,
    has: (id) =>
      sql`SELECT 1 FROM message WHERE id = ${id}`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(persistence("messages.has")),
      ),
    toolOutput: (call) =>
      findToolOutput(call).pipe(
        Effect.map(Option.map((row) => row.output)),
        Effect.mapError(persistence("messages.toolOutput")),
      ),
    insert: (message) =>
      (message.completedAt === null ? insertOpen(message) : insertClosed(message)).pipe(
        Effect.mapError(persistence("messages.insert")),
      ),
    update,
    closeInterrupted,
  })
})

export const layer = Layer.effect(Messages, make)

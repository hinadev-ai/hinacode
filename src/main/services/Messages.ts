import { randomUUID } from "node:crypto"
import { Clock, Context, Effect, Layer, Option, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import { ForkPoint, TokenUsage } from "../../shared/agent.ts"
import { Message, MessagePart } from "../../shared/domain.ts"
import { failRunningParts } from "../../shared/foldEvent.ts"
import { currentTodos as extractCurrentTodos, isLeadTodoCall, type Todo, todosInCall } from "../../shared/todos.ts"
import { projectMessageId } from "../../shared/projectMessage.ts"
import { userMessageIdAt } from "../../shared/userMessageId.ts"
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

const USER_MESSAGE = `user-${"[0-9]".repeat(13)}-*`

export const messageIdFromProject = (fromProject: boolean) =>
  Effect.sync(() => (fromProject ? projectMessageId(randomUUID()) : undefined))

export const userMessageId = Effect.map(Clock.currentTimeMillis, (now) => userMessageIdAt(now, randomUUID()))

const lastActivityAt = (message: Message) =>
  message.parts.reduce(
    (latest, part) =>
      part.type === "tool_call" && part.startedAt !== undefined && part.startedAt > latest ? part.startedAt : latest,
    message.createdAt,
  )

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

const TODO_TOOL_NAMES = ["write_todos", "TodoWrite", "update_plan", "update_steps", "TaskCreate", "TaskUpdate"] as const
const TODO_QUERY_BATCH_SIZE = 16

export class Messages extends Context.Service<
  Messages,
  {
    readonly list: (threadId: string) => Effect.Effect<ReadonlyArray<Message>, PersistenceError>
    readonly currentTodos: (
      threadId: string,
      liveMessages?: () => ReadonlyMap<string, Message>,
    ) => Effect.Effect<ReadonlyArray<Todo>, PersistenceError>
    readonly lastReply: (threadId: string) => Effect.Effect<Option.Option<Message>, PersistenceError>
    readonly userWroteAt: (threadId: string) => Effect.Effect<number | null, PersistenceError>
    readonly userAnswered: (threadId: string) => Effect.Effect<void>
    readonly has: (id: string) => Effect.Effect<boolean, PersistenceError>
    readonly hasUpTo: (threadId: string, at: string) => Effect.Effect<boolean, PersistenceError>
    readonly findInProject: (projectId: string, id: string) => Effect.Effect<Option.Option<Message>, PersistenceError>
    readonly toolCall: (
      call: ToolCallRef,
    ) => Effect.Effect<Option.Option<{ readonly name: string; readonly output: unknown }>, PersistenceError>
    readonly insert: (message: Message) => Effect.Effect<void, PersistenceError>
    readonly update: (
      message: Message,
      previous: Message,
    ) => Effect.Effect<{ readonly bytes: number }, PersistenceError>
    readonly remove: (id: string) => Effect.Effect<void, PersistenceError>
    readonly closeInterrupted: Effect.Effect<void, PersistenceError>
  }
>()("hinacode/Messages") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const answeredAt = new Map<string, string>()
  const encodeRow = Schema.encodeEffect(MessageWriteRow)
  const encodePart = Schema.encodeEffect(Schema.fromJsonString(MessagePart))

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

  const findInProject = SqlSchema.findOneOption({
    Request: Schema.Struct({ projectId: Schema.String, id: Schema.String }),
    Result: MessageReadRow,
    execute: ({ projectId, id }) => sql`
      SELECT ${messageColumns} FROM message JOIN thread ON thread.id = message.thread_id
      WHERE message.id = ${id} AND thread.project_id = ${projectId}
    `,
  })

  const findLastReply = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: MessageReadRow,
    execute: (threadId) => sql`
      SELECT ${messageColumns} FROM message
      WHERE thread_id = ${threadId} AND role = 'assistant' AND EXISTS (
        SELECT 1 FROM json_each(message.parts) AS part
        WHERE part.value ->> '$.type' = 'text' AND trim(part.value ->> '$.text', char(9, 10, 13, 32)) <> ''
      )
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `,
  })

  const findToolCall = SqlSchema.findOneOption({
    Request: Schema.Struct({
      threadId: Schema.String,
      messageId: Schema.optional(Schema.String),
      callId: Schema.String,
    }),
    Result: Schema.Struct({ name: Schema.String, output: Schema.fromJsonString(Schema.Unknown) }),
    execute: ({ threadId, messageId, callId }) => {
      const inMessage = messageId === undefined ? sql.literal("") : sql`AND message.id = ${messageId}`
      return sql`
      SELECT json_extract(part.value, '$.name') AS name, part.value -> '$.output' AS output
      FROM message, json_each(message.parts) AS part
      WHERE message.thread_id = ${threadId}
        ${inMessage}
        AND json_extract(part.value, '$.type') = 'tool_call'
        AND json_extract(part.value, '$.callId') = ${callId}
        AND part.value -> '$.output' IS NOT NULL
      UNION ALL
      SELECT json_extract(message_part.part, '$.name') AS name, message_part.part -> '$.output' AS output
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
    const interrupted = (yield* findInterrupted(undefined).pipe(
      Effect.mapError(persistence("messages.closeInterrupted")),
    )).map(toMessage)
    yield* Effect.forEach(
      interrupted,
      (message) =>
        update(
          {
            ...message,
            parts: failRunningParts(message.parts),
            completedAt: message.completedAt ?? lastActivityAt(message),
          },
          message,
        ),
      { discard: true },
    )
  })

  const hasUpTo = (threadId: string, at: string) =>
    sql`SELECT 1 FROM message WHERE thread_id = ${threadId} AND created_at <= ${at} LIMIT 1`.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError(persistence("messages.hasUpTo")),
    )

  const findMessageRolesReverse = (threadId: string) =>
    sql<{ readonly id: string; readonly role: "user" | "assistant" }>`
      SELECT id, role FROM message WHERE thread_id = ${threadId} ORDER BY created_at DESC, rowid DESC
    `

  const decodePartJson = Schema.decodeUnknownEffect(Schema.fromJsonString(MessagePart))

  const findTodoPartsForBatch = (messageIds: ReadonlyArray<string>) =>
    sql<{ readonly messageId: string; readonly idx: number; readonly part: string }>`
      SELECT message.id AS message_id, CAST(part.key AS INTEGER) AS idx, part.value AS part
      FROM message, json_each(message.parts) AS part
      WHERE ${sql.in("message.id", messageIds)}
        AND NOT EXISTS (SELECT 1 FROM message_part WHERE message_part.message_id = message.id)
        AND json_extract(part.value, '$.type') = 'tool_call'
        AND json_extract(part.value, '$.parentCallId') IS NULL
        AND json_extract(part.value, '$.name') IN ${sql.in(TODO_TOOL_NAMES)}
      UNION ALL
      SELECT message_part.message_id AS message_id, message_part.idx AS idx, message_part.part AS part
      FROM message_part
      WHERE ${sql.in("message_part.message_id", messageIds)}
        AND json_extract(message_part.part, '$.type') = 'tool_call'
        AND json_extract(message_part.part, '$.parentCallId') IS NULL
        AND json_extract(message_part.part, '$.name') IN ${sql.in(TODO_TOOL_NAMES)}
      ORDER BY idx
    `

  const rawTodoPartsByMessage = (messageIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const grouped = new Map<string, Array<string>>()
      if (messageIds.length === 0) return grouped
      const rows = yield* findTodoPartsForBatch(messageIds)
      for (const row of rows) {
        let list = grouped.get(row.messageId)
        if (list === undefined) {
          list = []
          grouped.set(row.messageId, list)
        }
        list.push(row.part)
      }
      return grouped
    })

  const currentTodos = (threadId: string, liveMessages?: () => ReadonlyMap<string, Message>) =>
    Effect.gen(function* () {
      const rows = yield* findMessageRolesReverse(threadId)
      const live = liveMessages?.()
      const partBatches: Array<ReadonlyArray<MessagePart>> = []
      let seenTodo = false
      let stop = false

      const recordLeadParts = (leadParts: ReadonlyArray<MessagePart>) => {
        if (leadParts.length === 0) return
        seenTodo = true
        partBatches.push(leadParts)
        if (leadParts.some(isValidReplaceAllTodoCall)) stop = true
      }

      const firstUserIndex = rows.findIndex((row) => row.role === "user" && live?.get(row.id) === undefined)
      const trailingRows = firstUserIndex === -1 ? rows : rows.slice(0, firstUserIndex)
      const olderRows = firstUserIndex === -1 ? [] : rows.slice(firstUserIndex + 1)

      const processWindow = (window: ReadonlyArray<{ readonly id: string; readonly role: "user" | "assistant" }>) =>
        Effect.gen(function* () {
          const persistedIds = window
            .filter((row) => row.role === "assistant" && live?.get(row.id) === undefined)
            .map((row) => row.id)
          const fetched = yield* rawTodoPartsByMessage(persistedIds)
          for (const row of window) {
            const liveMessage = live?.get(row.id)
            if (liveMessage !== undefined) {
              recordLeadParts(liveMessage.parts.filter(isLeadTodoCall))
            } else if (row.role === "assistant") {
              const rawParts = fetched.get(row.id)
              if (rawParts !== undefined) {
                const decoded = yield* Effect.forEach(rawParts, (raw) => decodePartJson(raw))
                recordLeadParts(decoded.filter(isLeadTodoCall))
              }
            }
            if (stop) break
          }
        })

      for (let offset = 0; offset < trailingRows.length && !stop; offset += TODO_QUERY_BATCH_SIZE) {
        yield* processWindow(trailingRows.slice(offset, offset + TODO_QUERY_BATCH_SIZE))
        if (offset + TODO_QUERY_BATCH_SIZE < trailingRows.length && !stop) yield* Effect.yieldNow
      }

      if (!seenTodo) return [] as ReadonlyArray<Todo>

      if (!stop) {
        const olderAssistants = olderRows.filter((row) => row.role === "assistant" || live?.get(row.id) !== undefined)
        for (let offset = 0; offset < olderAssistants.length && !stop; offset += TODO_QUERY_BATCH_SIZE) {
          yield* processWindow(olderAssistants.slice(offset, offset + TODO_QUERY_BATCH_SIZE))
          if (offset + TODO_QUERY_BATCH_SIZE < olderAssistants.length && !stop) yield* Effect.yieldNow
        }
      }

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
    lastReply: (threadId) =>
      findLastReply(threadId).pipe(
        Effect.map(Option.map(toMessage)),
        Effect.mapError(persistence("messages.lastReply")),
      ),
    userWroteAt: (threadId) =>
      sql<{ readonly at: number | null }>`
        SELECT max(min(CAST(substr(id, 6, 13) AS INTEGER), CAST(unixepoch(created_at, 'subsec') * 1000 AS INTEGER))) AS at
        FROM message WHERE thread_id = ${threadId} AND id GLOB ${USER_MESSAGE}
      `.pipe(
        Effect.mapError(persistence("messages.userWroteAt")),
        Effect.flatMap(([row]) => {
          const wrote = row?.at ?? null
          const answered = answeredAt.get(threadId)
          if (answered === undefined) return Effect.succeed(wrote)
          return Effect.map(hasUpTo(threadId, answered), (isHere) =>
            isHere ? Math.max(wrote ?? 0, Date.parse(answered)) : wrote,
          )
        }),
      ),
    userAnswered: (threadId) => Effect.map(nowIso, (now) => void answeredAt.set(threadId, now)),
    has: (id) =>
      sql`SELECT 1 FROM message WHERE id = ${id}`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(persistence("messages.has")),
      ),
    hasUpTo,
    findInProject: (projectId, id) =>
      findInProject({ projectId, id }).pipe(
        Effect.map(Option.map(toMessage)),
        Effect.mapError(persistence("messages.findInProject")),
      ),
    toolCall: (call) => findToolCall(call).pipe(Effect.mapError(persistence("messages.toolCall"))),
    insert: (message) =>
      (message.completedAt === null ? insertOpen(message) : insertClosed(message)).pipe(
        Effect.mapError(persistence("messages.insert")),
      ),
    update,
    remove: (id) =>
      sql`DELETE FROM message WHERE id = ${id}`.pipe(Effect.asVoid, Effect.mapError(persistence("messages.remove"))),
    closeInterrupted,
  })
})

export const layer = Layer.effect(Messages, make)

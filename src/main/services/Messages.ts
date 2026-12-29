import { randomUUID } from "node:crypto"
import { Clock, Context, Effect, Layer, Option, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import { ForkPoint, TokenUsage } from "../../shared/agent.ts"
import { Message, MessagePart } from "../../shared/domain.ts"
import { failRunningParts } from "../../shared/foldEvent.ts"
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

export class Messages extends Context.Service<
  Messages,
  {
    readonly list: (threadId: string) => Effect.Effect<ReadonlyArray<Message>, PersistenceError>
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

  return Messages.of({
    list: (threadId) =>
      messageSizes(threadId).pipe(
        Effect.flatMap((sizes) =>
          Effect.forEach(rangesPerTurn(sizes), ({ first, last }) => findInRange({ threadId, first, last })),
        ),
        Effect.map((ranges) => ranges.flat().map(toMessage)),
        Effect.mapError(persistence("messages.list")),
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

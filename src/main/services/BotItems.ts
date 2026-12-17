import { randomUUID } from "node:crypto"
import { Context, Effect, Layer, Option, Schema, Semaphore } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import { BotItem, BotItemStatus, isBotItemOpen } from "../../shared/domain.ts"
import { AgentRunner, type SendError } from "./AgentRunner.ts"
import { nowIso } from "./clock.ts"
import { type CommandError } from "./Git.ts"
import { Events } from "./Events.ts"
import { Messages } from "./Messages.ts"
import { type NotFoundError, type PersistenceError, persistence } from "./errors.ts"
import { newThreadOptions, newThreadProvider } from "./newThread.ts"
import { Settings } from "./Settings.ts"
import { Threads } from "./Threads.ts"

export class BotItemError extends Schema.TaggedError<BotItemError>()("BotItemError", {
  message: Schema.String,
}) {}

export interface SaveBotItem {
  readonly projectId: string
  readonly threadId: string
  readonly number?: number | undefined
  readonly title?: string | undefined
  readonly status?: BotItemStatus | undefined
  readonly note?: string | null | undefined
  readonly question?: string | undefined
  readonly options?: ReadonlyArray<string> | undefined
  readonly workers?: ReadonlyArray<string> | undefined
}

export interface BotAnswer {
  readonly projectId: string
  readonly number: number
  readonly question: string
  readonly text: string
}

export class BotItems extends Context.Service<
  BotItems,
  {
    readonly list: (
      projectId: string,
      options?: { readonly all?: boolean },
    ) => Effect.Effect<ReadonlyArray<BotItem>, PersistenceError>
    readonly save: (input: SaveBotItem) => Effect.Effect<BotItem, PersistenceError | BotItemError>
    readonly answer: (
      input: BotAnswer,
    ) => Effect.Effect<BotItem, PersistenceError | NotFoundError | CommandError | BotItemError | SendError>
  }
>()("hinacode/BotItems") {}

const { ask: _ask, ...itemFields } = BotItem.fields

const BotItemRow = Schema.Struct({
  ...itemFields,
  question: Schema.NullOr(Schema.String),
  options: Schema.fromJsonString(Schema.Array(Schema.String)),
  workers: Schema.fromJsonString(Schema.Array(Schema.String)),
})

const fromRow = ({ question, options, ...row }: typeof BotItemRow.Type): BotItem => ({
  ...row,
  ask: question === null ? null : { question, options },
})

const STATUS_ORDER: Record<BotItemStatus, number> = {
  needs_you: 0,
  in_progress: 1,
  waiting: 2,
  done: 3,
  cancelled: 4,
}

export const answerMessage = (item: BotItem, question: string, answer: string) =>
  `[HinaCode] Your owner answered item #${item.number} "${item.title}".\nQuestion: ${question}\nAnswer: ${answer}`

export const asksOwner = (sql: SqlClient.SqlClient, threadId: string) =>
  sql`SELECT 1 FROM bot_item WHERE thread_id = ${threadId} AND status = 'needs_you' LIMIT 1`.pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.mapError(persistence("botItems.asksOwner")),
  )

const selectItems = (sql: SqlClient.SqlClient) =>
  sql`SELECT bot_item.*, (
    SELECT json_group_array(thread_id ORDER BY created_at, rowid) FROM bot_item_worker WHERE item_id = bot_item.id
  ) AS workers FROM bot_item`

const blankToNull = (text: string | null | undefined) => (text?.trim() ? text.trim() : null)

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const events = yield* Events
  const threads = yield* Threads
  const runner = yield* AgentRunner
  const messages = yield* Messages
  const answering = Semaphore.makeUnsafe(1)
  const settingsContext = yield* Effect.context<Settings>()

  const findAll = SqlSchema.findAll({
    Request: Schema.String,
    Result: BotItemRow,
    execute: (projectId) => sql`${selectItems(sql)} WHERE project_id = ${projectId} ORDER BY number`,
  })
  const findOne = SqlSchema.findOneOption({
    Request: Schema.Struct({ projectId: Schema.String, number: Schema.Number }),
    Result: BotItemRow,
    execute: ({ projectId, number }) => sql`${selectItems(sql)} WHERE project_id = ${projectId} AND number = ${number}`,
  })
  const nextNumber = SqlSchema.findOne({
    Request: Schema.String,
    Result: Schema.Struct({ next: Schema.Number }),
    execute: (projectId) =>
      sql`SELECT COALESCE(MAX(number), 0) + 1 AS next FROM bot_item WHERE project_id = ${projectId}`,
  })

  const startedByBot = SqlSchema.findAll({
    Request: Schema.Struct({ projectId: Schema.String, threadIds: Schema.Array(Schema.String) }),
    Result: Schema.Struct({ id: Schema.String }),
    execute: ({ projectId, threadIds }) =>
      sql`SELECT worker.id FROM thread worker JOIN thread chat ON worker.created_by = 'thread:' || chat.id
        WHERE chat.project_id = ${projectId} AND ${sql.in("worker.id", threadIds)}`,
  })

  const checkWorkers = (projectId: string, threadIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (threadIds.length === 0) return
      const started = yield* startedByBot({ projectId, threadIds }).pipe(
        Effect.mapError(persistence("botItems.checkWorkers")),
      )
      const stranger = threadIds.find((id) => !started.some((thread) => thread.id === id))
      if (stranger !== undefined) {
        return yield* new BotItemError({
          message: `Thread ${stranger} is not a worker you started. Pass the thread id that create_thread returned when you started the worker.`,
        })
      }
    })

  const changed = (projectId: string) => events.publish({ type: "bot.items.changed", projectId })

  const find = (projectId: string, number: number) =>
    findOne({ projectId, number }).pipe(
      Effect.mapError(persistence("botItems.find")),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new BotItemError({ message: `This bot has no item #${number}.` })),
          onSome: (row) => Effect.succeed(fromRow(row)),
        }),
      ),
    )

  const write = (item: BotItem) =>
    sql`UPDATE bot_item SET ${sql.update({
      threadId: item.threadId,
      title: item.title,
      status: item.status,
      note: item.note,
      question: item.ask?.question ?? null,
      options: JSON.stringify(item.ask?.options ?? []),
      updatedAt: item.updatedAt,
    })} WHERE id = ${item.id}`

  const insert = (item: BotItem) =>
    Effect.gen(function* () {
      const { next } = yield* nextNumber(item.projectId)
      const inserted = { ...item, number: next }
      const { ask, workers: _workers, ...row } = inserted
      yield* sql`INSERT INTO bot_item ${sql.insert({
        ...row,
        question: ask?.question ?? null,
        options: JSON.stringify(ask?.options ?? []),
      })}`
      return inserted
    })

  const link = (itemId: string, threadIds: ReadonlyArray<string>, createdAt: string) =>
    threadIds.length === 0
      ? Effect.void
      : sql`INSERT OR IGNORE INTO bot_item_worker ${sql.insert(
          threadIds.map((threadId) => ({ itemId, threadId, createdAt })),
        )}`.pipe(Effect.asVoid)

  const list = (projectId: string, { all = false }: { readonly all?: boolean } = {}) =>
    findAll(projectId).pipe(
      Effect.mapError(persistence("botItems.list")),
      Effect.map((rows) =>
        rows
          .map(fromRow)
          .filter((item) => all || isBotItemOpen(item))
          .toSorted((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]),
      ),
    )

  const save = (input: SaveBotItem) =>
    Effect.gen(function* () {
      const current = input.number === undefined ? undefined : yield* find(input.projectId, input.number)
      const title = blankToNull(input.title) ?? current?.title
      if (title === undefined) return yield* new BotItemError({ message: "A new item needs a title." })
      const question = blankToNull(input.question)
      if (question !== null && input.status !== undefined && input.status !== "needs_you") {
        return yield* new BotItemError({ message: "Pass a question only with status needs_you, or leave status out." })
      }
      const status = question === null ? (input.status ?? current?.status ?? "in_progress") : "needs_you"
      const asked = status === "needs_you" ? (question ?? current?.ask?.question) : undefined
      if (status === "needs_you" && asked === undefined) {
        return yield* new BotItemError({ message: "Needs you needs a question for your owner." })
      }
      const workers = [...new Set(input.workers ?? [])].filter((id) => !current?.workers.includes(id))
      yield* checkWorkers(input.projectId, workers)
      const options =
        input.options?.flatMap((option) => blankToNull(option) ?? []) ??
        (question === null ? (current?.ask?.options ?? []) : [])
      const now = yield* nowIso
      const item: BotItem = {
        id: current?.id ?? randomUUID(),
        projectId: input.projectId,
        number: current?.number ?? 0,
        threadId: current === undefined || question !== null ? input.threadId : current.threadId,
        title,
        status,
        note: input.note === undefined ? (current?.note ?? null) : blankToNull(input.note),
        ask: asked === undefined ? null : { question: asked, options },
        workers: [...new Set([...(current?.workers ?? []), ...workers])],
        createdAt: current?.createdAt ?? now,
        updatedAt: now,
      }
      const saved = yield* (current === undefined ? insert(item) : Effect.as(write(item), item)).pipe(
        Effect.tap(({ id }) => link(id, workers, now)),
        sql.withTransaction,
        Effect.mapError(persistence("botItems.save")),
      )
      yield* changed(input.projectId)
      return saved
    })

  const stillThere = (threadId: string) =>
    threads.get(threadId).pipe(
      Effect.map((thread) => thread.status !== "archived"),
      Effect.catchTag("NotFoundError", () => Effect.succeed(false)),
    )

  const handedOver = (threadId: string, messageId: string) =>
    threads.get(threadId).pipe(
      Effect.flatMap(({ queue }) =>
        queue.some((queued) => queued.id === messageId) ? Effect.succeed(true) : messages.has(messageId),
      ),
      Effect.catchTag("NotFoundError", () => Effect.succeed(false)),
    )

  const deliver = (item: BotItem, text: string, messageId: string) =>
    Effect.gen(function* () {
      if (
        item.threadId !== null &&
        ((yield* handedOver(item.threadId, messageId)) ||
          (yield* runner.steerWhen({
            threadId: item.threadId,
            text,
            attachments: [],
            messageId,
            when: stillThere(item.threadId),
          })))
      ) {
        return item.threadId
      }
      const provider = yield* Effect.provide(newThreadProvider, settingsContext)
      const defaults = yield* newThreadOptions(provider).pipe(
        Effect.provide(settingsContext),
        Effect.provideService(AgentRunner, runner),
      )
      const thread = yield* threads.create({ projectId: item.projectId, title: item.title, provider, ...defaults })
      yield* events.publish({ type: "thread.updated", thread })
      yield* runner.send(thread.id, text, [])
      return thread.id
    })

  const answer = ({ projectId, number, question, text }: BotAnswer) =>
    Effect.gen(function* () {
      const item = yield* find(projectId, number)
      if (item.ask === null) {
        return yield* new BotItemError({ message: `Item #${number} is not waiting on you.` })
      }
      if (item.ask.question !== question) {
        return yield* new BotItemError({ message: `Item #${number} asks something else now.` })
      }
      const messageId = `bot-answer-${item.id}-${item.updatedAt}`
      const threadId = yield* deliver(item, answerMessage(item, question, text.trim()), messageId)
      yield* sql`UPDATE bot_item SET ${sql.update({
        threadId,
        status: "in_progress",
        question: null,
        options: "[]",
        updatedAt: yield* nowIso,
      })} WHERE id = ${item.id} AND status = 'needs_you' AND question = ${question}`.pipe(
        Effect.mapError(persistence("botItems.answer")),
      )
      yield* changed(projectId)
      return yield* find(projectId, number)
    }).pipe(Semaphore.withPermit(answering))

  return BotItems.of({ list, save, answer })
})

export const layer = Layer.effect(BotItems, make)

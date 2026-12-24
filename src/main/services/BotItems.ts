import { randomUUID } from "node:crypto"
import { Context, Effect, FiberMap, Layer, Option, Schema, Semaphore, Stream } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import {
  BotItem,
  BotItemStatus,
  BotItemStep,
  isBotItemOpen,
  type Thread,
  type ThreadStatus,
} from "../../shared/domain.ts"
import { Peers } from "../remote/peers.ts"
import { AgentRunner, type SendError } from "./AgentRunner.ts"
import { botChat } from "./botChat.ts"
import { nowIso } from "./clock.ts"
import { type CommandError } from "./Git.ts"
import { Events } from "./Events.ts"
import { Messages } from "./Messages.ts"
import { type NotFoundError, type PersistenceError, persistence } from "./errors.ts"
import { Projects } from "./Projects.ts"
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
  readonly targetThreadId?: string | null | undefined
  readonly steps?: ReadonlyArray<BotItemStep> | undefined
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

const { ask: _ask, steps: _steps, ...itemFields } = BotItem.fields

const BotItemRow = Schema.Struct({
  ...itemFields,
  question: Schema.NullOr(Schema.String),
  options: Schema.fromJsonString(Schema.Array(Schema.String)),
  steps: Schema.fromJsonString(Schema.Array(BotItemStep)),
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
  `[HinaCode] The user answered task #${item.number} "${item.title}".\nQuestion: ${question}\nAnswer: ${answer}`

const workerStops: Partial<Record<ThreadStatus, string>> = {
  idle: "ended its turn",
  awaiting_approval: "waits for an approval or an answer",
  limited: "hit its usage limit",
}

export const workerStoppedMessage = (item: Pick<BotItem, "number" | "title">, worker: Thread) =>
  `[HinaCode] @thread:${worker.id}, linked to task #${item.number} "${item.title}", ${workerStops[worker.status]}. Read it, then update the task.`

export const asksOwner = (sql: SqlClient.SqlClient, threadId: string) =>
  sql`SELECT 1 FROM bot_item
    WHERE project_id = (SELECT project_id FROM thread WHERE id = ${threadId}) AND status = 'needs_you'
    LIMIT 1`.pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.mapError(persistence("botItems.asksOwner")),
  )

const blankToNull = (text: string | null | undefined) => (text?.trim() ? text.trim() : null)

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const events = yield* Events
  const projects = yield* Projects
  const runner = yield* AgentRunner
  const threads = yield* Threads
  const messages = yield* Messages
  const peers = yield* Peers
  const answering = Semaphore.makeUnsafe(1)
  const chatContext = yield* Effect.context<AgentRunner | Events | Settings | Threads>()

  const findAll = SqlSchema.findAll({
    Request: Schema.String,
    Result: BotItemRow,
    execute: (projectId) => sql`SELECT * FROM bot_item WHERE project_id = ${projectId} ORDER BY number`,
  })
  const findOne = SqlSchema.findOneOption({
    Request: Schema.Struct({ projectId: Schema.String, number: Schema.Number }),
    Result: BotItemRow,
    execute: ({ projectId, number }) =>
      sql`SELECT * FROM bot_item WHERE project_id = ${projectId} AND number = ${number}`,
  })
  const findTracking = SqlSchema.findAll({
    Request: Schema.String,
    Result: BotItemRow,
    execute: (workerId) =>
      sql`SELECT * FROM bot_item WHERE target_thread_id = ${workerId} AND status IN ('in_progress', 'waiting')`,
  })
  const nextNumber = SqlSchema.findOne({
    Request: Schema.String,
    Result: Schema.Struct({ next: Schema.Number }),
    execute: (projectId) =>
      sql`SELECT COALESCE(MAX(number), 0) + 1 AS next FROM bot_item WHERE project_id = ${projectId}`,
  })

  const changed = (projectId: string) => events.publish({ type: "bot.items.changed", projectId })

  const find = (projectId: string, number: number) =>
    findOne({ projectId, number }).pipe(
      Effect.mapError(persistence("botItems.find")),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new BotItemError({ message: `This project has no task #${number}.` })),
          onSome: (row) => Effect.succeed(fromRow(row)),
        }),
      ),
    )

  const write = (item: BotItem) =>
    sql`UPDATE bot_item SET ${sql.update({
      threadId: item.threadId,
      targetThreadId: item.targetThreadId,
      title: item.title,
      status: item.status,
      note: item.note,
      question: item.ask?.question ?? null,
      options: JSON.stringify(item.ask?.options ?? []),
      steps: JSON.stringify(item.steps),
      updatedAt: item.updatedAt,
    })} WHERE id = ${item.id}`.pipe(Effect.mapError(persistence("botItems.write")))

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

  const isElsewhere = (threadId: string) =>
    peers.ask("threads.list", undefined).pipe(
      Effect.map((all) => all.some(({ id }) => id === threadId)),
      Effect.orElseSucceed(() => false),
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
      const options =
        input.options?.flatMap((option) => blankToNull(option) ?? []) ??
        (question === null ? (current?.ask?.options ?? []) : [])
      const targetThreadId =
        input.targetThreadId === undefined ? (current?.targetThreadId ?? null) : blankToNull(input.targetThreadId)
      if (targetThreadId !== null && input.targetThreadId !== undefined) {
        const exists = yield* threads.get(targetThreadId).pipe(
          Effect.as(true),
          Effect.catchTag("NotFoundError", () => isElsewhere(targetThreadId)),
        )
        if (!exists) {
          return yield* new BotItemError({ message: `Thread ${targetThreadId} does not exist.` })
        }
      }
      const steps =
        input.steps === undefined
          ? (current?.steps ?? [])
          : input.steps.flatMap((step) => {
              const text = blankToNull(step.text)
              return text === null ? [] : [{ text, status: step.status }]
            })
      const now = yield* nowIso
      const item: BotItem = {
        id: current?.id ?? randomUUID(),
        projectId: input.projectId,
        number: current?.number ?? 0,
        threadId: current === undefined || question !== null ? input.threadId : current.threadId,
        targetThreadId,
        title,
        status,
        note: input.note === undefined ? (current?.note ?? null) : blankToNull(input.note),
        ask: asked === undefined ? null : { question: asked, options },
        steps,
        createdAt: current?.createdAt ?? now,
        updatedAt: now,
      }
      const saved =
        current === undefined
          ? yield* Effect.gen(function* () {
              const { next } = yield* nextNumber(input.projectId)
              const inserted = { ...item, number: next }
              const { ask, steps: itemSteps, ...row } = inserted
              yield* sql`INSERT INTO bot_item ${sql.insert({
                ...row,
                question: ask?.question ?? null,
                options: JSON.stringify(ask?.options ?? []),
                steps: JSON.stringify(itemSteps),
              })}`
              return inserted
            }).pipe(sql.withTransaction, Effect.mapError(persistence("botItems.create")))
          : yield* Effect.as(write(item), item)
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
      const chat = yield* projects.get(item.projectId).pipe(Effect.flatMap(botChat), Effect.provide(chatContext))
      yield* runner.steerWhen({ threadId: chat.id, text, attachments: [], messageId, when: Effect.succeed(true) })
      return chat.id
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

  const reportStop = (stopped: Thread) =>
    Effect.gen(function* () {
      if (yield* runner.wasInterrupted(stopped.id)) return
      const tracking = (yield* findTracking(stopped.id)).filter(({ threadId }) => threadId !== stopped.id)
      yield* Effect.forEach(
        tracking,
        (tracked) =>
          Effect.gen(function* () {
            if (tracked.threadId !== null) yield* runner.turnEnded(tracked.threadId)
            const worker = yield* threads.get(stopped.id)
            const item = (yield* findTracking(stopped.id)).find(({ id }) => id === tracked.id)
            if (item === undefined || item.updatedAt > stopped.updatedAt || worker.status !== stopped.status) return
            const messageId = `bot-worker-${item.id}-${stopped.updatedAt}`
            yield* deliver(fromRow(item), workerStoppedMessage(item, worker), messageId)
          }),
        { concurrency: "unbounded", discard: true },
      )
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("could not tell a bot its worker stopped", cause)))

  const statuses = new Map<string, ThreadStatus>()
  const reports = yield* FiberMap.make<string>()
  yield* (yield* threads.writes).pipe(
    Stream.runForEach((thread) => {
      const previous = statuses.get(thread.id)
      statuses.set(thread.id, thread.status)
      return previous === "running" && thread.status in workerStops
        ? FiberMap.run(reports, thread.id, reportStop(thread))
        : Effect.void
    }),
    Effect.forkScoped,
  )

  return BotItems.of({ list, save, answer })
})

export const layer = Layer.effect(BotItems, make)

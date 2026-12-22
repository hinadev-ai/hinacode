import { Effect, Schema } from "effect"
import { Toolkit } from "effect/ai"
import { type BotItem, BotItemStatus, BotItemStep } from "../../../shared/domain.ts"
import { BotItems } from "../../services/BotItems.ts"
import { Projects } from "../../services/Projects.ts"
import { Threads } from "../../services/Threads.ts"
import * as McpTool from "./tool.ts"

export const BotItemTools = Toolkit.make(
  McpTool.make("list_bot_items", {
    description:
      "List this bot's items: each piece of work, plan checklist, or decision it tracks for its owner, with number, title, status, note, linked targetThreadId, plan steps, and the open question with its suggested answers. Call it at the start of a chat to see what is in flight before you create an item. Returns open items, or every item with `all`.",
    parameters: Schema.Struct({
      all: Schema.optionalKey(Schema.Boolean.annotate({ description: "Include done and cancelled items." })),
    }),
  }),
  McpTool.make("save_bot_item", {
    description:
      "Create or update one of this bot's items, which the owner sees in the Bot tab. Leave out `number` to create an item for a new deliverable, multi-step plan, or decision. Pass `number` to update it: change its status as work moves, link it to a worker or project thread with `targetThreadId`, attach or update a checklist with `steps`, set `question` when only the owner can decide (sets Needs you and sends the owner's answer to this chat), and set status done or cancelled when it ends. Changing status away from needs_you clears the question.",
    parameters: Schema.Struct({
      number: Schema.optionalKey(Schema.Number.annotate({ description: "The item to update. Leave out to create." })),
      title: Schema.optionalKey(Schema.String.annotate({ description: "Short name of the work. Needed to create." })),
      status: Schema.optionalKey(
        BotItemStatus.annotate({
          description:
            "in_progress while you or a worker works on it, waiting while it waits on something else, needs_you while it waits on the owner, done or cancelled when it ends. Defaults to in_progress for a new item.",
        }),
      ),
      note: Schema.optionalKey(
        Schema.String.annotate({
          description: "What it waits on, or context the owner needs for the question. Pass an empty string to clear.",
        }),
      ),
      targetThreadId: Schema.optionalKey(
        Schema.NullOr(Schema.String).annotate({
          description:
            "Optional id of the project or worker thread this item or question is about, so the owner can jump straight to it from the Bot tab. Pass null or empty string to clear.",
        }),
      ),
      steps: Schema.optionalKey(
        Schema.Array(BotItemStep).annotate({
          description:
            "Optional ordered checklist of plan todos for this item. Each step has `text` and `status` (`pending`, `in_progress`, `completed`, `cancelled`). Replaces the item's checklist when passed.",
        }),
      ),
      question: Schema.optionalKey(
        Schema.String.annotate({
          description: "One question only the owner can answer. Sets status needs_you. End your turn after asking.",
        }),
      ),
      options: Schema.optionalKey(
        Schema.Array(Schema.String).annotate({
          description: "A few short suggested answers to the question. The owner can also answer in their own words.",
        }),
      ),
    }),
  }),
)

const listed = ({ number, title, status, note, ask, threadId, targetThreadId, steps }: BotItem) => ({
  number,
  title,
  status,
  ...(note === null ? {} : { note }),
  ...(targetThreadId === null ? {} : { targetThreadId }),
  ...(steps.length === 0 ? {} : { steps }),
  ...(ask === null ? {} : { question: ask.question, options: ask.options }),
  threadId,
})

export const botItemToolsLayer = BotItemTools.toLayer(
  Effect.gen(function* () {
    const items = yield* BotItems
    const threads = yield* Threads
    const projects = yield* Projects

    const botThread = Effect.gen(function* () {
      const thread = yield* threads.get(yield* McpTool.CallingThread)
      if ((yield* projects.get(thread.projectId)).kind !== "bot") {
        return yield* Effect.fail({
          message: "Bot items work only in a bot thread. Track this work in your reply instead.",
        })
      }
      return thread
    })

    return BotItemTools.of({
      list_bot_items: ({ all = false }) =>
        Effect.gen(function* () {
          const { projectId } = yield* botThread
          return JSON.stringify((yield* items.list(projectId, { all })).map(listed))
        }),
      save_bot_item: (input) =>
        Effect.gen(function* () {
          const { id, projectId } = yield* botThread
          const item = yield* items.save({ ...input, projectId, threadId: id })
          const verb = input.number === undefined ? "Created" : "Updated"
          return `${verb} item #${item.number} "${item.title}", now ${item.status}.${item.ask === null ? "" : " The owner sees your question in the Bot tab, and their answer comes to this chat."}`
        }),
    })
  }),
)

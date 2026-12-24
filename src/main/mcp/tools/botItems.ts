import { Effect, Schema } from "effect"
import { Toolkit } from "effect/ai"
import { type BotItem, BotItemStatus, BotItemStep } from "../../../shared/domain.ts"
import { BotItems } from "../../services/BotItems.ts"
import { Projects } from "../../services/Projects.ts"
import { Threads } from "../../services/Threads.ts"
import * as McpTool from "./tool.ts"

export const BotItemTools = Toolkit.make(
  McpTool.make("list_project_tasks", {
    description:
      "List this project's tasks: each piece of work, plan checklist, or decision it tracks for the user, with number, title, status, note, linked targetThreadId, plan steps, and the open question with its suggested answers. Call it at the start of a conversation to see what is in flight before you create a task. Returns open tasks, or every task with `all`.",
    parameters: Schema.Struct({
      all: Schema.optionalKey(Schema.Boolean.annotate({ description: "Include done and cancelled tasks." })),
    }),
  }),
  McpTool.make("save_project_task", {
    description:
      "Create or update one of this project's tasks, which the user sees in the Tasks tab. Leave out `number` to create a task for a new deliverable, multi-step plan, or decision. Pass `number` to update it: change its status as work moves, link it to the thread doing it with `targetThreadId`, attach or update a checklist with `steps`, set `question` when only the user can decide (sets needs_you and sends the user's answer to this conversation), and set status done or cancelled when it ends. Changing status away from needs_you clears the question.",
    parameters: Schema.Struct({
      number: Schema.optionalKey(Schema.Number.annotate({ description: "The task to update. Leave out to create." })),
      title: Schema.optionalKey(Schema.String.annotate({ description: "Short name of the work. Needed to create." })),
      status: Schema.optionalKey(
        BotItemStatus.annotate({
          description:
            "in_progress while you or a thread works on it, waiting while it waits on something else, needs_you while it waits on the user, done or cancelled when it ends. Defaults to in_progress for a new task.",
        }),
      ),
      note: Schema.optionalKey(
        Schema.String.annotate({
          description: "What it waits on, or context the user needs for the question. Pass an empty string to clear.",
        }),
      ),
      targetThreadId: Schema.optionalKey(
        Schema.NullOr(Schema.String).annotate({
          description:
            "Optional id of the thread this task or question is about, so the user can jump straight to it from the Tasks tab. Pass null or empty string to clear.",
        }),
      ),
      steps: Schema.optionalKey(
        Schema.Array(BotItemStep).annotate({
          description:
            "Optional ordered checklist of plan todos for this task. Each step has `text` and `status` (`pending`, `in_progress`, `completed`, `cancelled`). Replaces the task's checklist when passed.",
        }),
      ),
      question: Schema.optionalKey(
        Schema.String.annotate({
          description: "One question only the user can answer. Sets status needs_you. End your turn after asking.",
        }),
      ),
      options: Schema.optionalKey(
        Schema.Array(Schema.String).annotate({
          description: "A few short suggested answers to the question. The user can also answer in their own words.",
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
          message: "Tasks work only in a project's conversation. Track this work in your reply instead.",
        })
      }
      return thread
    })

    return BotItemTools.of({
      list_project_tasks: ({ all = false }) =>
        Effect.gen(function* () {
          const { projectId } = yield* botThread
          return JSON.stringify((yield* items.list(projectId, { all })).map(listed))
        }),
      save_project_task: (input) =>
        Effect.gen(function* () {
          const { id, projectId } = yield* botThread
          const item = yield* items.save({ ...input, projectId, threadId: id })
          const verb = input.number === undefined ? "Created" : "Updated"
          return `${verb} task #${item.number} "${item.title}", now ${item.status}.${item.ask === null ? "" : " The user sees your question in the Tasks tab, and their answer comes to this conversation."}`
        }),
    })
  }),
)

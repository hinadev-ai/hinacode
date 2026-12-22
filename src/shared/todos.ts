import { isThreadBusy, type Message, type MessagePart, type Thread } from "./domain.ts"

export type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled"

export interface Todo {
  readonly text: string
  readonly status: TodoStatus
}

type ToolPart = Extract<MessagePart, { type: "tool_call" }>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const asStatus = (value: unknown): TodoStatus => {
  switch (value) {
    case "in_progress":
    case "inProgress":
    case "in-progress":
      return "in_progress"
    case "completed":
    case "complete":
    case "done":
      return "completed"
    case "cancelled":
    case "canceled":
    case "skipped":
    case "failed":
      return "cancelled"
    default:
      return "pending"
  }
}

const readList = (value: unknown, textKey: string): Array<Todo> | null => {
  if (!Array.isArray(value)) return null
  const todos: Array<Todo> = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry[textKey] !== "string") return null
    todos.push({ text: entry[textKey], status: asStatus(entry["status"]) })
  }
  return todos
}

const replaceAllLists = new Map<string, (input: Record<string, unknown>) => Array<Todo> | null>([
  ["write_todos", (input) => readList(input["todos"], "text")],
  ["TodoWrite", (input) => readList(input["todos"], "content")],
  ["update_plan", (input) => readList(input["plan"], "step")],
  ["update_steps", (input) => readList(input["steps"], "title")],
])

const TODO_TOOLS = new Set([...replaceAllLists.keys(), "TaskCreate", "TaskUpdate"])

export const isTodoTool = (name: string) => TODO_TOOLS.has(name)

export const createdTaskId = (output: unknown): string | null => {
  if (typeof output === "string") return /^Task #(\S+) created/.exec(output)?.[1] ?? null
  if (isRecord(output) && isRecord(output["task"]) && typeof output["task"]["id"] === "string")
    return output["task"]["id"]
  return null
}

export function todosInCall(part: { readonly name: string; readonly input: unknown }): ReadonlyArray<Todo> | null {
  if (!isRecord(part.input)) return null
  const readReplaceAll = replaceAllLists.get(part.name)
  if (readReplaceAll !== undefined) return readReplaceAll(part.input)
  switch (part.name) {
    case "TaskCreate":
      return typeof part.input["subject"] === "string" ? [{ text: part.input["subject"], status: "pending" }] : null
    case "TaskUpdate": {
      const subject = part.input["subject"]
      const text = typeof subject === "string" && subject !== "" ? subject : `#${String(part.input["taskId"])}`
      const status = part.input["status"] === "deleted" ? "cancelled" : asStatus(part.input["status"])
      return [{ text, status }]
    }
    default:
      return null
  }
}

export const isSettled = (todo: Todo) => todo.status === "completed" || todo.status === "cancelled"

export const isLeadTodoCall = (part: MessagePart): part is ToolPart =>
  part.type === "tool_call" && part.parentCallId === undefined && isTodoTool(part.name)

const newerTurnStarted = (messages: ReadonlyArray<Message>) => {
  const lastTodoCall = messages.findLastIndex(
    (message) => message.role === "assistant" && message.parts.some(isLeadTodoCall),
  )
  return messages.slice(lastTodoCall + 1).some((message) => message.role === "user")
}

export function visibleTodos(
  messages: ReadonlyArray<Message>,
  thread: Pick<Thread, "status" | "settledAt">,
): ReadonlyArray<Todo> {
  if (thread.status === "archived" || thread.settledAt !== null) return []
  const todos = latestTodos(messages)
  return todos.every(isSettled) && (!isThreadBusy(thread.status) || newerTurnStarted(messages)) ? [] : todos
}

export function visibleTodosFromParts(
  parts: ReadonlyArray<ToolPart>,
  hasNewerUser: boolean,
  thread: Pick<Thread, "status" | "settledAt">,
): ReadonlyArray<Todo> {
  if (parts.length === 0 || thread.status === "archived" || thread.settledAt !== null) return []
  const todos = latestTodosFromParts(parts)
  return todos.every(isSettled) && (!isThreadBusy(thread.status) || hasNewerUser) ? [] : todos
}

export const currentTodos = (messages: ReadonlyArray<Message>) =>
  newerTurnStarted(messages) ? [] : latestTodos(messages)

export function latestTodos(messages: ReadonlyArray<Message>): ReadonlyArray<Todo> {
  const parts: Array<ToolPart> = []
  for (const message of messages) {
    if (message.role !== "assistant") continue
    for (const part of message.parts) {
      if (isLeadTodoCall(part)) parts.push(part)
    }
  }
  return latestTodosFromParts(parts)
}

function latestTodosFromParts(parts: ReadonlyArray<ToolPart>): ReadonlyArray<Todo> {
  let todos: Array<Todo> = []
  let taskIds: Array<string> = []
  let nextTaskId = 1

  const replaceAll = (next: Array<Todo> | null) => {
    if (next === null) return
    todos = next
    taskIds = next.map(() => "")
    nextTaskId = next.length + 1
  }

  const apply = (part: ToolPart) => {
    if (!isRecord(part.input)) return
    const readReplaceAll = replaceAllLists.get(part.name)
    if (readReplaceAll !== undefined) {
      replaceAll(readReplaceAll(part.input))
      return
    }
    switch (part.name) {
      case "TaskCreate": {
        const subject = part.input["subject"]
        if (typeof subject !== "string" || subject === "") return
        const id = createdTaskId(part.output) ?? String(nextTaskId)
        nextTaskId = Math.max(nextTaskId, Number(id) + 1 || nextTaskId + 1)
        taskIds.push(id)
        todos.push({ text: subject, status: "pending" })
        return
      }
      case "TaskUpdate": {
        const taskId = part.input["taskId"]
        if (typeof taskId !== "string") return
        const index = taskIds.indexOf(taskId)
        const current = index === -1 ? undefined : todos[index]
        if (current === undefined) return
        if (part.input["status"] === "deleted") {
          taskIds.splice(index, 1)
          todos.splice(index, 1)
          return
        }
        const subject = part.input["subject"]
        todos[index] = {
          text: typeof subject === "string" && subject !== "" ? subject : current.text,
          status: "status" in part.input ? asStatus(part.input["status"]) : current.status,
        }
        return
      }
      default:
        return
    }
  }

  for (const part of parts) {
    apply(part)
  }
  return todos
}

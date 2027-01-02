import { describe, expect, it } from "vitest"
import type { Message, MessagePart } from "./domain.ts"
import { latestTodos, todosInCall, visibleTodos } from "./todos.ts"

const tool = (name: string, input: unknown, output?: unknown, parentCallId?: string): MessagePart => ({
  type: "tool_call",
  callId: `${name}-${Math.random()}`,
  name,
  input,
  ...(output === undefined ? {} : { output }),
  status: "done",
  ...(parentCallId === undefined ? {} : { parentCallId }),
})

const message = (...parts: Array<MessagePart>): Message => ({
  id: `m-${Math.random()}`,
  threadId: "t1",
  role: "assistant",
  parts,
  createdAt: "2026-10-13T00:00:00.000Z",
  completedAt: null,
  usage: null,
  forkPoint: null,
})

describe("latestTodos", () => {
  it("reads a Muse write_todos call, whose result is only an acknowledgement", () => {
    const messages = [
      message(
        tool(
          "write_todos",
          {
            todos: [
              { text: "Reproduce skills failure in isolated app (commands.list over CDP)", status: "in_progress" },
              { text: "Fix skills root cause + surface load errors in composer", status: "pending" },
              { text: "Fix model picker: open above composer, show all models", status: "pending" },
            ],
          },
          '{"ok":true,"revision":1,"items":3}',
        ),
      ),
    ]
    expect(latestTodos(messages)).toEqual([
      { text: "Reproduce skills failure in isolated app (commands.list over CDP)", status: "in_progress" },
      { text: "Fix skills root cause + surface load errors in composer", status: "pending" },
      { text: "Fix model picker: open above composer, show all models", status: "pending" },
    ])
  })

  it("keeps only the newest replace-all list", () => {
    const messages = [
      message(tool("write_todos", { todos: [{ text: "old", status: "pending" }] })),
      message(tool("Bash", { command: "ls" })),
      message(
        tool("write_todos", {
          todos: [
            { text: "old", status: "completed" },
            { text: "new", status: "cancelled" },
          ],
        }),
      ),
    ]
    expect(latestTodos(messages)).toEqual([
      { text: "old", status: "completed" },
      { text: "new", status: "cancelled" },
    ])
  })

  it("reads a legacy Claude TodoWrite call", () => {
    const messages = [
      message(
        tool("TodoWrite", {
          todos: [
            { content: "Read the code", activeForm: "Reading the code", status: "completed" },
            { content: "Write the fix", activeForm: "Writing the fix", status: "in_progress" },
          ],
        }),
      ),
    ]
    expect(latestTodos(messages)).toEqual([
      { text: "Read the code", status: "completed" },
      { text: "Write the fix", status: "in_progress" },
    ])
  })

  it("folds Claude TaskCreate and TaskUpdate calls by task id", () => {
    const messages = [
      message(
        tool(
          "TaskCreate",
          { subject: "Read README.md", description: "Read README.md", activeForm: "Reading README.md" },
          "Task #1 created successfully: Read README.md",
        ),
        tool(
          "TaskCreate",
          { subject: "Read math.js", description: "Read math.js", activeForm: "Reading math.js" },
          "Task #2 created successfully: Read math.js",
        ),
        tool("TaskUpdate", { taskId: "1", status: "in_progress" }, "Updated task #1 status"),
      ),
      message(tool("TaskUpdate", { taskId: "1", status: "completed" }, "Updated task #1 status")),
    ]
    expect(latestTodos(messages)).toEqual([
      { text: "Read README.md", status: "completed" },
      { text: "Read math.js", status: "pending" },
    ])
  })

  it("drops a task the agent deleted", () => {
    const messages = [
      message(
        tool("TaskCreate", { subject: "Keep" }, "Task #1 created successfully: Keep"),
        tool("TaskCreate", { subject: "Drop" }, "Task #2 created successfully: Drop"),
        tool("TaskUpdate", { taskId: "2", status: "deleted" }),
      ),
    ]
    expect(latestTodos(messages)).toEqual([{ text: "Keep", status: "pending" }])
  })

  it("reads an Antigravity update_steps call, settling skipped and failed steps", () => {
    const messages = [
      message(
        tool("update_steps", {
          steps: [
            { status: "done", title: "Prepare validator" },
            { status: "skipped", title: "Curate clips" },
            { status: "failed", title: "Update Studio UI" },
            { status: "in_progress", title: "Batch render" },
            { status: "pending", title: "Verify outputs" },
          ],
        }),
      ),
    ]
    expect(latestTodos(messages)).toEqual([
      { text: "Prepare validator", status: "completed" },
      { text: "Curate clips", status: "cancelled" },
      { text: "Update Studio UI", status: "cancelled" },
      { text: "Batch render", status: "in_progress" },
      { text: "Verify outputs", status: "pending" },
    ])
  })

  it("reads a Codex update_plan call", () => {
    const messages = [
      message(
        tool("update_plan", {
          explanation: "Two steps left",
          plan: [
            { step: "Verify each PR independently", status: "completed" },
            { step: "Merge only the contiguous run", status: "inProgress" },
            { step: "Report back", status: "pending" },
          ],
        }),
      ),
    ]
    expect(latestTodos(messages)).toEqual([
      { text: "Verify each PR independently", status: "completed" },
      { text: "Merge only the contiguous run", status: "in_progress" },
      { text: "Report back", status: "pending" },
    ])
  })

  it("ignores a sub-agent's own list", () => {
    const messages = [
      message(
        tool("write_todos", { todos: [{ text: "main", status: "in_progress" }] }),
        tool("write_todos", { todos: [{ text: "child", status: "pending" }] }, undefined, "call-parent"),
      ),
    ]
    expect(latestTodos(messages)).toEqual([{ text: "main", status: "in_progress" }])
  })

  it("returns nothing for malformed calls instead of throwing", () => {
    const messages = [
      message(
        tool("write_todos", { todos: "nope" }),
        tool("TodoWrite", null),
        tool("TaskCreate", { subject: 42 }),
        tool("update_plan", { plan: [{ status: "pending" }] }),
      ),
    ]
    expect(latestTodos(messages)).toEqual([])
    expect(latestTodos([])).toEqual([])
  })
})

describe("visibleTodos", () => {
  const todoCall = (status: string): Message =>
    ({
      id: `assistant-${status}`,
      threadId: "t",
      role: "assistant",
      parts: [
        {
          type: "tool_call",
          callId: status,
          name: "TodoWrite",
          input: { todos: [{ content: "Ship it", status, activeForm: "Shipping it" }] },
          status: "done",
        },
      ],
    }) as unknown as Message
  const prompt = {
    id: "user",
    threadId: "t",
    role: "user",
    parts: [{ type: "text", text: "Next" }],
  } as unknown as Message
  const running = { status: "running", settledAt: null } as const
  const idle = { status: "idle", settledAt: null } as const

  it("shows a finished list until the turn that finished it ends", () => {
    expect(visibleTodos([todoCall("completed")], running)).toHaveLength(1)
    expect(visibleTodos([todoCall("completed")], idle)).toEqual([])
  })

  it("drops a finished list once the next turn starts", () => {
    expect(visibleTodos([todoCall("completed"), prompt], running)).toEqual([])
  })

  it("keeps an unfinished list across turns", () => {
    expect(visibleTodos([todoCall("in_progress"), prompt], running)).toHaveLength(1)
    expect(visibleTodos([todoCall("in_progress")], idle)).toHaveLength(1)
  })

  it("drops an unfinished list once the thread is settled or archived", () => {
    const settled = { status: "idle", settledAt: "2026-12-07T00:00:00.000Z" } as const
    const archived = { status: "archived", settledAt: null } as const
    expect(visibleTodos([todoCall("in_progress")], settled)).toEqual([])
    expect(visibleTodos([todoCall("in_progress")], archived)).toEqual([])
  })

  it("shows the list a new turn writes", () => {
    expect(visibleTodos([todoCall("completed"), prompt, todoCall("pending")], running)).toHaveLength(1)
  })

  it("drops a finished list when only a subagent writes todos in the next turn", () => {
    const subagentTodos = message(
      tool("TodoWrite", { todos: [{ content: "Search", status: "pending" }] }, "ok", "task"),
    )
    expect(visibleTodos([todoCall("completed"), prompt, subagentTodos], running)).toEqual([])
  })
})

describe("todosInCall", () => {
  it("reads the checklist from a TodoWrite call", () => {
    const input = { todos: [{ content: "Open a pull request", status: "in_progress", activeForm: "Opening" }] }
    expect(todosInCall({ name: "TodoWrite", input })).toEqual([{ text: "Open a pull request", status: "in_progress" }])
  })

  it("reads one task from TaskCreate and TaskUpdate", () => {
    expect(todosInCall({ name: "TaskCreate", input: { subject: "Add it" } })).toEqual([
      { text: "Add it", status: "pending" },
    ])
    expect(todosInCall({ name: "TaskUpdate", input: { taskId: "3", status: "deleted" } })).toEqual([
      { text: "#3", status: "cancelled" },
    ])
  })

  it("leaves other tools alone", () => {
    expect(todosInCall({ name: "Bash", input: { command: "ls" } })).toBeNull()
  })
})

import { describe, expect, test } from "@effect/vitest"
import { makeUpdateMapper } from "../acp/updates.ts"
import { clientRequest, grokDialect, toolFields } from "./dialect.ts"

const toolMeta = (name: string) => ({ "x.ai/tool": { version: 1, name, namespace: "grok_build" } })

const eventsOf = (updates: ReadonlyArray<unknown>) => {
  const mapper = makeUpdateMapper("turn", grokDialect)
  return updates.flatMap((update) => mapper.apply(update))
}

describe("Grok tool calls", () => {
  test("starts an MCP call before it finishes, under the server's tool name and input", () => {
    const rawInput = { variant: "UseTool", tool_name: "hinacode__list_threads", tool_input: { limit: 2 } }
    expect(
      eventsOf([
        { sessionUpdate: "tool_call", toolCallId: "c1", title: "use_tool", rawInput, _meta: toolMeta("use_tool") },
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "c1",
          kind: "other",
          title: "hinacode__list_threads",
          locations: [],
          rawInput,
          _meta: toolMeta("use_tool"),
        },
      ]),
    ).toStrictEqual([
      { type: "tool_call_started", callId: "c1", name: "mcp__hinacode__list_threads", input: { limit: 2 } },
    ])
  })

  test("shows a todo_write call once, as the plan that follows it", () => {
    const events = eventsOf([
      {
        sessionUpdate: "tool_call",
        toolCallId: "c1",
        title: "todo_write",
        rawInput: { todos: [{ id: "1", content: "Write it", status: "in_progress" }], merge: false },
        _meta: toolMeta("todo_write"),
      },
      { sessionUpdate: "tool_call_update", toolCallId: "c1", kind: "think", _meta: toolMeta("todo_write") },
      { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", rawOutput: { type: "Todo" } },
      { sessionUpdate: "plan", entries: [{ content: "Write it", priority: "medium", status: "in_progress" }] },
    ])
    expect(events.map((event) => ("name" in event ? event.name : event.type))).toStrictEqual([
      "update_plan",
      "tool_call_finished",
    ])
  })

  test("shows a directory listing by its path", () => {
    const rawInput = { variant: "ListDir", target_directory: "/repo/src" }
    expect(
      eventsOf([
        { sessionUpdate: "tool_call", toolCallId: "c1", kind: "other", rawInput, _meta: toolMeta("list_dir") },
      ]),
    ).toStrictEqual([{ type: "tool_call_started", callId: "c1", name: "Glob", input: { path: "/repo/src" } }])
  })

  test("tells a web search from a file search", () => {
    const search = { toolCallId: "c1", kind: "search", status: "in_progress" }
    expect(toolFields({ ...search, rawInput: { variant: "WebSearch", backend: true } }).name).toBe("WebSearch")
    expect(eventsOf([{ sessionUpdate: "tool_call", ...search, rawInput: { pattern: "needle" } }])).toStrictEqual([
      { type: "tool_call_started", callId: "c1", name: "Grep", input: { pattern: "needle" } },
    ])
  })
})

describe("Grok questions", () => {
  const params = {
    sessionId: "s1",
    toolCallId: "c1",
    questions: [
      {
        question: "Which colour?",
        options: [{ label: "Red", description: "Choose red" }, { label: "Blue" }],
        multiSelect: null,
      },
      { question: "Which sizes?", options: [{ label: "S" }, { label: "M" }], multiSelect: true },
    ],
    mode: "default",
  }
  const request = clientRequest("_x.ai/ask_user_question", params)
  if (request?.kind !== "questions") throw new Error("not read as questions")

  test("keeps the options and whether several can be picked", () => {
    expect(request.questions.map(({ options, multiSelect }) => ({ options, multiSelect }))).toStrictEqual([
      {
        options: [
          { label: "Red", description: "Choose red" },
          { label: "Blue", description: "" },
        ],
        multiSelect: false,
      },
      {
        options: [
          { label: "S", description: "" },
          { label: "M", description: "" },
        ],
        multiSelect: true,
      },
    ])
  })

  test("sends picked labels as answers and typed text as a note", () => {
    expect(request.reply({ "Which colour?": ["a nice teal"], "Which sizes?": ["S", "M"] })).toStrictEqual({
      outcome: "accepted",
      answers: { "Which colour?": ["Other"], "Which sizes?": ["S", "M"] },
      annotations: { "Which colour?": { notes: "a nice teal" } },
    })
  })

  test("cancels when every question was skipped", () => {
    expect(request.reply({ "Which colour?": [] })).toStrictEqual({ outcome: "cancelled" })
  })
})

describe("Grok plans", () => {
  const request = clientRequest("_x.ai/exit_plan_mode", { sessionId: "s1", toolCallId: "c1", planContent: "Add it" })
  if (request?.kind !== "plan") throw new Error("not read as a plan")

  test("approves, asks for changes with a note, or abandons", () => {
    expect(request.plan).toBe("Add it")
    expect(request.reply(true)).toStrictEqual({ outcome: "approved" })
    expect(request.reply(false, "Smaller")).toStrictEqual({ outcome: "request_changes", feedback: "Smaller" })
    expect(request.reply(false)).toStrictEqual({ outcome: "abandoned" })
  })
})

test("leaves requests it does not know to the provider", () => {
  expect(clientRequest("_x.ai/unknown", {})).toBeNull()
  expect(clientRequest("_x.ai/ask_user_question", { questions: "?" })).toBeNull()
})

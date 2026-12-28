import { expect, test } from "@effect/vitest"
import { Effect } from "effect"
import type { AgentEvent } from "../../../shared/agent.ts"
import { makeUpdateMapper } from "../acp/updates.ts"
import { keepResultImages, sessionToolFields } from "./toolCalls.ts"

const BRAIN = "/home/dev/.gemini/antigravity-cli/brain"
const CONVERSATION = "5f0c1a52-0000-4000-8000-000000000001"
const OTHER_CONVERSATION = "5f0c1a52-0000-4000-8000-000000000002"
const pointer = (step: number, conversation = CONVERSATION) =>
  `[Resource offloaded to file://${BRAIN}/${conversation}/.system_generated/steps/${step}/media_0.png]`

const mcpCall = (toolCallId: string, tool: string, args: object, server = "hinacode") => {
  const rawInput = { Arguments: args, ServerName: server, ToolName: tool }
  const fields = {
    toolCallId,
    name: "call_mcp_tool",
    args: rawInput,
    kind: "execute",
    title: `MCP Tool ${tool}`,
    rawInput,
  }
  return {
    started: { sessionUpdate: "tool_call", ...fields, status: "in_progress" },
    waiting: { sessionUpdate: "tool_call_update", ...fields, status: "pending" },
    approved: { sessionUpdate: "tool_call_update", ...fields, status: "in_progress" },
    finished: (text: string, status = "completed") => ({
      sessionUpdate: "tool_call_update",
      ...fields,
      status,
      rawOutput: text,
      content: [{ type: "content", content: { type: "text", text } }],
    }),
  }
}

const following = <A>(
  conversation: string,
  use: (eventsOf: (updates: ReadonlyArray<unknown>) => Array<AgentEvent>) => A,
) =>
  Effect.runSync(
    Effect.scoped(
      Effect.map(sessionToolFields(conversation), (toolFields) => {
        const mapper = makeUpdateMapper("turn", { toolFields })
        return use((updates) => updates.flatMap((update) => mapper.apply(update)))
      }),
    ),
  )

const eventsOf = (updates: ReadonlyArray<unknown>) => following(CONVERSATION, (events) => events(updates))

const answered = (step: number, data: string, tool: string, input: object, conversation = CONVERSATION) =>
  keepResultImages(
    {
      "antigravity.google/artifacts_dir": `${BRAIN}/${conversation}`,
      "antigravity.google/conversation_id": conversation,
      progressToken: `client:${step}`,
    },
    { tool, input },
    [
      { type: "text", text: "Screen." },
      { type: "image", data: Buffer.from(data), mimeType: "image/png" },
    ],
  )

const outputOf = (events: ReadonlyArray<AgentEvent>) =>
  events.flatMap((event) => (event.type === "tool_call_finished" ? [event.output] : []))

const image = (data: string) => ({ type: "image", data: Buffer.from(data).toString("base64"), mimeType: "image/png" })

test("a running hand over already carries its tool name and request", () => {
  const call = mcpCall("c1", "vm_hand_over", { request: "Sign in to Example" })
  expect(eventsOf([call.started, call.waiting, call.approved])).toStrictEqual([
    {
      type: "tool_call_started",
      callId: "c1",
      name: "mcp__hinacode__vm_hand_over",
      input: { request: "Sign in to Example" },
    },
  ])
})

test("a failed call keeps its error", () => {
  const call = mcpCall("c1", "vm_exec", { command: "false" })
  expect(eventsOf([call.started, call.finished("exit code 1", "failed")])).toStrictEqual([
    { type: "tool_call_started", callId: "c1", name: "mcp__hinacode__vm_exec", input: { command: "false" } },
    { type: "tool_call_finished", callId: "c1", output: "exit code 1", isError: true },
  ])
})

test("overlapping calls to one tool each get their own image back", () => {
  const first = mcpCall("c1", "vm_click", { x: 10, y: 20 })
  const second = mcpCall("c2", "vm_click", { x: 30, y: 40 })
  const outputs = following(CONVERSATION, (events) => {
    answered(11, "second", "vm_click", { x: 30, y: 40 })
    answered(10, "first", "vm_click", { x: 10, y: 20 })
    return outputOf(
      events([
        first.started,
        second.started,
        second.finished(`Screen.\n${pointer(11)}`),
        first.finished(`Screen.\n${pointer(10)}`),
      ]),
    )
  })
  const screen = { type: "text", text: "Screen." }
  expect(outputs).toStrictEqual([
    [screen, image("second")],
    [screen, image("first")],
  ])
})

test("two conversations on the same step each get their own image", () => {
  const { started, finished } = mcpCall("c1", "vm_screenshot", {})
  const outputs = following(CONVERSATION, (mine) =>
    following(OTHER_CONVERSATION, (theirs) => {
      answered(7, "mine", "vm_screenshot", {})
      answered(7, "theirs", "vm_screenshot", {}, OTHER_CONVERSATION)
      return [mine([started, finished(pointer(7))]), theirs([started, finished(pointer(7, OTHER_CONVERSATION))])]
    }),
  )
  expect(outputs.flatMap(outputOf)).toStrictEqual([[image("mine")], [image("theirs")]])
})

test.for([
  ["another conversation's screen", "vm_screenshot", {}, pointer(7, OTHER_CONVERSATION)],
  ["an earlier screen, from a command's output", "vm_exec", { command: "cat note" }, pointer(7)],
  ["an earlier screen, from another tool with the same arguments", "vm_stop", {}, pointer(7)],
  ["an earlier screen, from the same tool with other arguments", "vm_screenshot", { save: true }, pointer(7)],
  ["an earlier screen next to the call's own", "vm_screenshot", {}, `${pointer(8)}\n${pointer(7)}`],
] as const)("a result that points at %s shows no image", ([, tool, input, text]) => {
  const call = mcpCall("c1", tool, input)
  const outputs = following(CONVERSATION, (events) =>
    following(OTHER_CONVERSATION, () => {
      answered(7, "earlier", "vm_screenshot", {})
      answered(8, "own", "vm_screenshot", {})
      answered(7, "theirs", "vm_screenshot", {}, OTHER_CONVERSATION)
      return outputOf(events([call.started, call.finished(text)]))
    }),
  )
  expect(outputs).toStrictEqual([text])
})

test("an image is shown once and is gone when its turn ends", () => {
  const show = (events: (updates: ReadonlyArray<unknown>) => Array<AgentEvent>, id: string) => {
    const call = mcpCall(id, "vm_screenshot", {})
    return outputOf(events([call.started, call.finished(pointer(7))]))[0]
  }
  const [shown, again] = following(CONVERSATION, (events) => {
    answered(7, "screen", "vm_screenshot", {})
    return [show(events, "c1"), show(events, "c2")]
  })
  expect(shown).toStrictEqual([image("screen")])
  expect(again).toBe(pointer(7))

  following(CONVERSATION, () => answered(7, "screen", "vm_screenshot", {}))
  answered(7, "late", "vm_screenshot", {})
  expect(following(CONVERSATION, (events) => show(events, "c1"))).toBe(pointer(7))
})

test("keeps only the latest 32 results of a turn", () => {
  const steps = Array.from({ length: 33 }, (_, step) => step)
  const outputs = following(CONVERSATION, (events) => {
    for (const step of steps) answered(step, `${step}`, "vm_screenshot", {})
    return steps.flatMap((step) => {
      const call = mcpCall(`c${step}`, "vm_screenshot", {})
      return outputOf(events([call.started, call.finished(pointer(step))]))
    })
  })
  expect(outputs).toStrictEqual([pointer(0), ...steps.slice(1).map((step) => [image(`${step}`)])])
})

test("another server's tool keeps its server and never gets a HinaCode image", () => {
  const call = mcpCall("c1", "vm_screenshot", {}, "other")
  const events = following(CONVERSATION, (apply) => {
    answered(12, "screen", "vm_screenshot", {})
    return apply([call.started, call.finished(pointer(12))])
  })
  expect(events).toStrictEqual([
    { type: "tool_call_started", callId: "c1", name: "mcp__other__vm_screenshot", input: {} },
    { type: "tool_call_finished", callId: "c1", output: pointer(12), isError: false },
  ])
})

test("a shell command that reads like an MCP call stays a shell command", () => {
  const command = "MCP Tool vm_exec"
  const rawInput = { CommandLine: command, ServerName: "hinacode", ToolName: "vm_exec" }
  const update = { sessionUpdate: "tool_call", toolCallId: "c1", name: "run_command", kind: "execute", title: command }
  expect(eventsOf([{ ...update, status: "in_progress", rawInput }])).toMatchObject([
    { name: "Bash", input: { command } },
  ])
})

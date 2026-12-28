import { expect, test } from "@effect/vitest"
import { makeUpdateMapper } from "../acp/updates.ts"
import { keepResultImages, toolFields } from "./toolCalls.ts"

const ARTIFACTS = "/home/dev/.gemini/antigravity-cli/brain/5f0c1a52-0000-4000-8000-000000000001"
const pointer = (step: number) =>
  `[Resource offloaded to file://${ARTIFACTS}/.system_generated/steps/${step}/media_0.png]`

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

const eventsOf = (updates: ReadonlyArray<unknown>) => {
  const mapper = makeUpdateMapper("turn", { toolFields })
  return updates.flatMap((update) => mapper.apply(update))
}

const answered = (step: number, data: string) =>
  keepResultImages({ "antigravity.google/artifacts_dir": ARTIFACTS, progressToken: `client:${step}` }, [
    { type: "text", text: "Screen." },
    { type: "image", data: Buffer.from(data), mimeType: "image/png" },
  ])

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
  answered(11, "second")
  answered(10, "first")
  const finished = eventsOf([
    first.started,
    second.started,
    second.finished(`Screen.\n${pointer(11)}`),
    first.finished(`Screen.\n${pointer(10)}`),
  ]).filter((event) => event.type === "tool_call_finished")
  expect(finished).toStrictEqual([
    {
      type: "tool_call_finished",
      callId: "c2",
      output: [{ type: "text", text: "Screen." }, image("second")],
      isError: false,
    },
    {
      type: "tool_call_finished",
      callId: "c1",
      output: [{ type: "text", text: "Screen." }, image("first")],
      isError: false,
    },
  ])
})

test("a pointer HinaCode has no image for stays as text", () => {
  const text = "[Resource offloaded to file:///home/dev/.ssh/.system_generated/steps/1/media_0.png]"
  expect(
    eventsOf([
      mcpCall("c1", "vm_exec", { command: "cat note" }).started,
      mcpCall("c1", "vm_exec", {}).finished(text),
    ])[1],
  ).toMatchObject({ output: text })
})

test("another server's tool keeps its server and never gets a HinaCode image", () => {
  answered(12, "screen")
  const call = mcpCall("c1", "vm_screenshot", {}, "other")
  expect(eventsOf([call.started, call.finished(pointer(12))])).toStrictEqual([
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

import { TOOL_OUTPUT_PREVIEW_CHARS } from "@shared/compactTranscript.ts"
import type { MessagePart } from "@shared/domain.ts"
import { describe, expect, it } from "vitest"
import { copy, formatConjunction } from "./copy"
import {
  describeToolCall,
  formatActivityDuration,
  runningActivityLabel,
  shownOutput,
  summarizeActivities,
  toolRowLabel,
} from "./tool-call"

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

const call = (name: string, input: unknown, status: ToolCall["status"] = "done"): ToolCall => ({
  type: "tool_call",
  callId: name,
  name,
  input,
  status,
})

describe("shownOutput", () => {
  it("strips color codes and trailing whitespace from command output", () => {
    expect(shownOutput("\x1b[32mok\x1b[0m 3 tests\n\n")).toEqual({ text: "ok 3 tests", truncated: false })
  })

  it("reads the text blocks of an MCP result and names its images", () => {
    const output = { content: [{ type: "text", text: "saved" }, { type: "image", data: "…" }] }
    expect(shownOutput(output).text).toBe(`saved\n${copy("mobile_chat_tool_output_image")}`)
  })

  it("prints any other value as JSON and nothing as empty", () => {
    expect(shownOutput({ ok: true }).text).toBe('{\n  "ok": true\n}')
    expect(shownOutput(undefined).text).toBe("")
    expect(shownOutput(null).text).toBe("")
  })

  it("keeps only the end of a long output, from the start of a line", () => {
    const lines = Array.from({ length: 2000 }, (_, index) => `line ${index}`)
    const { text, truncated } = shownOutput(lines.join("\n"))
    expect(truncated).toBe(true)
    expect(text.length).toBeLessThanOrEqual(TOOL_OUTPUT_PREVIEW_CHARS)
    expect(text.startsWith("line ")).toBe(true)
    expect(text.endsWith("line 1999")).toBe(true)
  })
})

describe("summarizeActivities", () => {
  it("names a single file, counts commands and searches, and folds extra categories", () => {
    const calls = [
      call("Grep", { pattern: "mockScenarios" }),
      call("Bash", { command: "cat a" }),
      call("Bash", { command: "grep b" }),
      call("WebSearch", { query: "expo" }),
      call("mcp__linear__get_issue", { id: "1" }),
      call("Edit", { file_path: "a.ts" }),
      call("Edit", { file_path: "a.ts" }),
    ]
    expect(summarizeActivities(calls)).toBe("Edited a.ts, ran 2 commands, searched once, 2 more tools")
  })
})

describe("toolRowLabel", () => {
  it("uses tense-aware verbs, code targets, and words for failures", () => {
    expect(toolRowLabel(call("Read", { file_path: "src/app.ts" }, "running"))).toEqual({
      verb: "Reading",
      target: "src/app.ts",
      code: false,
      failure: null,
      denied: null,
    })
    expect(toolRowLabel(call("Bash", { command: "pnpm test" }, "error"))).toEqual({
      verb: "Ran",
      target: "pnpm test",
      code: true,
      failure: "Failed",
      denied: null,
    })
    expect(toolRowLabel(call("Skill", { skill: "create-pr" }))).toEqual({
      verb: 'Use skill "create-pr"',
      target: "",
      code: false,
      failure: null,
      denied: null,
    })
  })
})

describe("describeToolCall", () => {
  it("labels every hinacode tool that has a catalog string", () => {
    expect(describeToolCall(call("mcp__hinacode__manage_thread", { title: "Fix login" })).name).toBe(
      copy("tool_own_manage_thread"),
    )
    const codexCall = { type: "mcpToolCall", server: "hinacode", tool: "save_routine", arguments: { name: "Standup" } }
    expect(describeToolCall(call("save_routine", codexCall))).toEqual({
      name: copy("tool_own_save_routine"),
      summary: "Standup",
    })
    expect(describeToolCall(call("mcp__hinacode__not_a_tool", {})).name).toBe("hinacode/not_a_tool")
  })
})

describe("runningActivityLabel", () => {
  it("labels running commands, named files, and thinking", () => {
    expect(
      runningActivityLabel({ kind: "running", call: call("Bash", { command: "grep -rn foo src" }, "running"), startedAt: undefined }),
    ).toEqual({ prefix: "Running command" })
    expect(
      runningActivityLabel({ kind: "running", call: call("Read", { file_path: "src/a.ts" }, "running"), startedAt: undefined }),
    ).toEqual({ prefix: "Reading", target: "a.ts" })
    expect(runningActivityLabel({ kind: "thinking", startedAt: undefined })).toEqual({ prefix: "Thinking" })
  })
})

describe("formatActivityDuration", () => {
  it("omits sub-second durations and formats seconds and minutes", () => {
    expect(formatActivityDuration(500)).toBeNull()
    expect(formatActivityDuration(40_000)).toBe("40s")
    expect(formatActivityDuration(75_000)).toBe("1m 15s")
  })
})

describe("formatConjunction", () => {
  it("formats lists per locale", () => {
    expect(formatConjunction(["A", "B", "C"], "en")).toBe("A, B, and C")
    expect(formatConjunction(["A", "B"], "zh-TW")).toBe("A和B")
    expect(formatConjunction(["A", "B", "C"], "ja")).toBe("A、B、C")
  })
})

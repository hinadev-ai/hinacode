import type { MessagePart } from "@shared/domain.ts"
import { describe, expect, it } from "vitest"
import { latestActivity } from "./assistant-activity"
import { copy } from "./copy"

const indexed = (parts: ReadonlyArray<MessagePart>) => parts.map((part, index) => ({ part, index }))

const tool = (name: string, input: unknown): MessagePart => ({
  type: "tool_call",
  callId: "call-1",
  name,
  input,
  status: "running",
})

describe("latestActivity", () => {
  it("names the newest folded tool call, reasoning, file change or narration line", () => {
    expect(latestActivity(indexed([{ type: "text", text: "\nChecking the repository.\nMore." }]))).toEqual({
      name: "",
      detail: "Checking the repository.",
    })
    expect(
      latestActivity(indexed([{ type: "text", text: "Checking." }, tool("Bash", { command: "/bin/zsh -lc 'pwd'" })])),
    ).toEqual({
      name: "Bash",
      detail: "pwd",
    })
    expect(
      latestActivity(indexed([tool("Bash", { command: "pwd", description: "Print working directory" })])),
    ).toEqual({
      name: "Bash",
      detail: "Print working directory",
    })
    expect(latestActivity(indexed([tool("Read", { file_path: "src/a.ts" }), { type: "reasoning", text: "" }]))).toEqual(
      {
        name: "",
        detail: copy("mobile_chat_thinking"),
      },
    )
    expect(latestActivity(indexed([{ type: "file_change", path: "README.md", diff: "+ok" }]))).toEqual({
      name: "",
      detail: "README.md",
    })
  })

  it("skips blank text parts and returns undefined when nothing is folded", () => {
    expect(
      latestActivity(indexed([tool("Read", { file_path: "src/a.ts" }), { type: "text", text: "   \n  " }])),
    ).toEqual({
      name: "Read",
      detail: "src/a.ts",
    })
    expect(latestActivity([])).toBeUndefined()
  })
})

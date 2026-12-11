import { expect, test } from "@effect/vitest"
import type { Message, MessagePart } from "../../shared/domain.ts"
import { ownParts, transcriptBlocks } from "./assistantPresentation.ts"

const message = (
  parts: ReadonlyArray<MessagePart>,
  completedAt: string | null = "2026-10-12T00:08:05.000Z",
): Message => ({
  id: "response",
  threadId: "thread",
  role: "assistant",
  parts,
  createdAt: "2026-10-12T00:00:00.000Z",
  completedAt,
  usage: null,
  forkPoint: null,
})

const tool: MessagePart = {
  type: "tool_call",
  callId: "command",
  name: "Bash",
  input: { command: "pwd" },
  output: "/tmp/worked",
  status: "done",
}

test("interleaves activity groups and assistant replies in original order", () => {
  const parts: ReadonlyArray<MessagePart> = [
    { type: "text", text: "Checking the repository." },
    { type: "reasoning", text: "Inspect the working directory first." },
    tool,
    { type: "text", text: "One file remains." },
    { type: "file_change", path: "README.md", diff: "+Done" },
    { type: "text", text: "The finished answer." },
  ]
  const blocks = transcriptBlocks(message(parts))
  expect(blocks.map((block) => block.type)).toEqual(["part", "activity", "part", "activity", "part"])
  expect(blocks[1]).toEqual({
    type: "activity",
    index: 1,
    parts: [
      { part: parts[1], index: 1 },
      { part: parts[2], index: 2 },
    ],
  })
})

test("filters nested subagent calls while retaining original part indices", () => {
  const parts: ReadonlyArray<MessagePart> = [
    { ...tool, callId: "nested", parentCallId: "agent" },
    tool,
    { type: "text", text: "Still writing." },
  ]
  expect(ownParts(message(parts, null))).toEqual([
    { part: tool, index: 1 },
    { part: parts[2], index: 2 },
  ])
})

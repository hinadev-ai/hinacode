import { describe, expect, test } from "@effect/vitest"
import { blockContainsIndex, completedFold, ownParts, transcriptBlocks } from "./activityFold.ts"
import type { Message, MessagePart } from "./domain.ts"
import {
  activeActivityState,
  countActivities,
  hasCollapsibleToolDetails,
  isCollapsibleActivityGroup,
  isFoldableActivity,
  shortFileName,
} from "./toolActivity.ts"

const message = (parts: ReadonlyArray<MessagePart>, completedAt: string | null = "2026-10-12T00:08:05.000Z"): Message => ({
  id: "response",
  threadId: "thread",
  role: "assistant",
  parts,
  createdAt: "2026-10-12T00:00:00.000Z",
  completedAt,
  usage: null,
  forkPoint: null,
})

const bash = (
  callId: string,
  status: "running" | "done" | "error" = "done",
  extra: Partial<Extract<MessagePart, { type: "tool_call" }>> = {},
): Extract<MessagePart, { type: "tool_call" }> => ({
  type: "tool_call",
  callId,
  name: "Bash",
  input: { command: `echo ${callId}` },
  output: callId,
  status,
  ...extra,
})

const read = (callId: string, path: string): Extract<MessagePart, { type: "tool_call" }> => ({
  type: "tool_call",
  callId,
  name: "Read",
  input: { file_path: path },
  status: "done",
})

test("reasoning, file changes, and regular tool calls are foldable activity", () => {
  const publish = { ...bash("p"), name: "mcp__hinacode__publish_artifact", input: { title: "Report" } }
  const agent = { ...bash("a"), name: "Agent", input: { description: "Explore" } }
  const parts: ReadonlyArray<MessagePart> = [
    { type: "text", text: "Reply." },
    { type: "questions", text: "Which?", questions: [] },
    { type: "reasoning", text: "Think." },
    bash("b"),
    { type: "file_change", path: "README.md", diff: "+ok" },
    publish,
    { ...publish, status: "error" },
    agent,
  ]
  expect(parts.map(isFoldableActivity)).toEqual([false, false, true, true, true, false, true, false])
})

test("separates activity groups by assistant replies while keeping original indices", () => {
  const parts: ReadonlyArray<MessagePart> = [
    bash("c1"),
    bash("c2"),
    { type: "text", text: "First reply." },
    bash("c3"),
    read("r1", "/repo/assets/hinacode.webp"),
    { type: "text", text: "Second reply." },
    { type: "reasoning", text: "Check HTML." },
    bash("c4", "running"),
  ]
  const blocks = transcriptBlocks(message(parts, null))
  expect(blocks).toStrictEqual([
    {
      type: "activity",
      index: 0,
      parts: [
        { part: parts[0], index: 0 },
        { part: parts[1], index: 1 },
      ],
    },
    { type: "part", part: parts[2], index: 2 },
    {
      type: "activity",
      index: 3,
      parts: [
        { part: parts[3], index: 3 },
        { part: parts[4], index: 4 },
      ],
    },
    { type: "part", part: parts[5], index: 5 },
    {
      type: "activity",
      index: 6,
      parts: [
        { part: parts[6], index: 6 },
        { part: parts[7], index: 7 },
      ],
    },
  ])
})

test("nested subagent calls do not split surrounding activities and indices stay exact", () => {
  const parts: ReadonlyArray<MessagePart> = [
    bash("c1"),
    bash("nested", "done", { parentCallId: "agent-1" }),
    bash("c2"),
    { type: "text", text: "Done." },
  ]
  expect(ownParts(message(parts)).map(({ index }) => index)).toEqual([0, 2, 3])
  expect(transcriptBlocks(message(parts))).toStrictEqual([
    {
      type: "activity",
      index: 0,
      parts: [
        { part: parts[0], index: 0 },
        { part: parts[2], index: 2 },
      ],
    },
    { type: "part", part: parts[3], index: 3 },
  ])
})

test("whitespace-only text does not split an activity group", () => {
  const parts: ReadonlyArray<MessagePart> = [bash("c1"), { type: "text", text: "  \n  " }, bash("c2")]
  expect(transcriptBlocks(message(parts))).toStrictEqual([
    {
      type: "activity",
      index: 0,
      parts: [
        { part: parts[0], index: 0 },
        { part: parts[2], index: 2 },
      ],
    },
  ])
})

test("cards, questions, and subagent calls split activity groups cleanly", () => {
  const artifact = { ...bash("p"), name: "mcp__hinacode__publish_artifact", input: { title: "Report" } }
  const created = { ...bash("t"), name: "mcp__hinacode__create_thread", input: { title: "Follow-up" } }
  const subagent = { ...bash("s"), name: "Agent", input: { description: "Search" } }
  const parts: ReadonlyArray<MessagePart> = [bash("c1"), artifact, bash("c2"), created, subagent, bash("c3")]
  expect(transcriptBlocks(message(parts)).map((block) => block.type)).toEqual([
    "activity",
    "part",
    "activity",
    "part",
    "part",
    "activity",
  ])
})

test("drops empty reasoning-only runs once completed, but keeps them while streaming", () => {
  const parts: ReadonlyArray<MessagePart> = [{ type: "reasoning", text: "   " }]
  expect(transcriptBlocks(message(parts))).toEqual([])
  expect(transcriptBlocks(message(parts, null))).toHaveLength(1)
})

test("excludeTrailingText omits streaming text at the end", () => {
  const parts: ReadonlyArray<MessagePart> = [
    { type: "text", text: "First." },
    bash("c1"),
    { type: "text", text: "Streaming." },
  ]
  const blocks = transcriptBlocks(message(parts, null), { excludeTrailingText: true })
  expect(blocks.map((block) => block.type)).toEqual(["part", "activity"])
})

describe("countActivities", () => {
  test("provides the single file basename for read, write, edit, and file_change", () => {
    expect(countActivities([bash("c1"), read("r1", "/repo/assets/hinacode.webp")])).toStrictEqual([
      { category: "command", server: "", count: 1, calls: 1, singleTarget: null },
      { category: "read", server: "", count: 1, calls: 1, singleTarget: "hinacode.webp" },
    ])
    expect(countActivities([{ type: "file_change", path: "src/app.ts", diff: "+x" }])).toStrictEqual([
      { category: "edit", server: "", count: 1, calls: 1, singleTarget: "app.ts" },
    ])
    expect(countActivities([read("r1", "a.ts"), read("r2", "b.ts")])).toStrictEqual([
      { category: "read", server: "", count: 2, calls: 2, singleTarget: null },
    ])
  })

  test("extracts basenames across posix and windows paths", () => {
    expect(shortFileName("/a/b/hinacode.webp")).toBe("hinacode.webp")
    expect(shortFileName("C:\\repo\\src\\index.ts")).toBe("index.ts")
    expect(shortFileName("   ")).toBeNull()
  })
})

describe("activeActivityState", () => {
  test("prefers the latest running call and its startedAt, falling back to group or message start", () => {
    const running = bash("c2", "running", { startedAt: "2026-10-12T00:01:00.000Z" })
    expect(
      activeActivityState([bash("c1", "done", { startedAt: "2026-10-12T00:00:10.000Z" }), running], {
        streaming: true,
        trailing: true,
        fallbackStartedAt: "2026-10-12T00:00:00.000Z",
      }),
    ).toStrictEqual({ kind: "running", call: running, startedAt: "2026-10-12T00:01:00.000Z" })

    expect(
      activeActivityState([bash("c1", "done")], {
        streaming: true,
        trailing: true,
        fallbackStartedAt: "2026-10-12T00:00:00.000Z",
      }),
    ).toStrictEqual({ kind: "thinking", startedAt: "2026-10-12T00:00:00.000Z" })

    expect(
      activeActivityState([bash("c1", "done")], {
        streaming: true,
        trailing: false,
        fallbackStartedAt: "2026-10-12T00:00:00.000Z",
      }),
    ).toStrictEqual({ kind: "done" })
  })
})

describe("completedFold", () => {
  test("folds intermediate replies and activity groups behind Worked for while keeping the final answer visible", () => {
    const parts: ReadonlyArray<MessagePart> = [
      bash("c1"),
      bash("c2"),
      { type: "text", text: "Rebasing first." },
      bash("c3"),
      read("r1", "/repo/hinacode.webp"),
      { type: "text", text: "Final answer." },
    ]
    const fold = completedFold(message(parts))
    expect(fold?.durationMs).toBe(485_000)
    expect(fold?.hidden.map((block) => block.type)).toEqual(["activity", "part", "activity"])
    expect(fold?.visible).toStrictEqual([{ type: "part", part: parts[5], index: 5 }])
    expect(blockContainsIndex(fold?.hidden ?? [], 0)).toBe(true)
    expect(blockContainsIndex(fold?.hidden ?? [], 2)).toBe(true)
    expect(blockContainsIndex(fold?.hidden ?? [], 4)).toBe(true)
    expect(blockContainsIndex(fold?.hidden ?? [], 5)).toBe(false)
  })

  test("keeps published artifacts, questions, and the last text of a steered turn outside the fold", () => {
    const publish = { ...bash("p"), name: "mcp__hinacode__publish_artifact", input: { title: "Report" } }
    const steered = completedFold(
      message([
        { type: "text", text: "Step 1." },
        bash("c1"),
        publish,
        { type: "text", text: "Step 2." },
        bash("c2"),
      ]),
    )
    expect(steered?.visible.map((block) => block.index)).toEqual([2, 3])
    expect(steered?.hidden.map((block) => block.type)).toEqual(["part", "activity"])
  })

  test("keeps sub-second completed responses folded when they have activity, and skips text-only sub-second responses", () => {
    expect(completedFold(message([bash("c1"), { type: "text", text: "Done." }], "2026-10-12T00:00:00.500Z"))).not.toBeNull()
    expect(completedFold(message([{ type: "text", text: "Done." }], "2026-10-12T00:00:00.500Z"))).toBeNull()
  })

  test("returns null for running, invalid, user, empty, notice-only, and disabled responses", () => {
    const reply: ReadonlyArray<MessagePart> = [{ type: "text", text: "Done." }]
    expect(completedFold(message(reply, null))).toBeNull()
    expect(completedFold(message(reply, "invalid"))).toBeNull()
    expect(completedFold(message(reply, "2026-10-11T00:00:00.000Z"))).toBeNull()
    expect(completedFold({ ...message(reply), role: "user" })).toBeNull()
    expect(completedFold(message([]))).toBeNull()
    expect(completedFold(message([{ type: "agent_switch", from: "claude", to: "codex" }]))).toBeNull()
    expect(completedFold(message(reply), false)).toBeNull()
  })
})

describe("Read and Edit collapsibility", () => {
  test("non-error Read and Edit calls are not collapsible, while failed calls and other tools stay collapsible", () => {
    const edit = { ...read("e1", "src/a.ts"), name: "Edit" }
    expect(hasCollapsibleToolDetails(read("r1", "src/a.ts"))).toBe(false)
    expect(hasCollapsibleToolDetails(edit)).toBe(false)
    expect(hasCollapsibleToolDetails({ ...read("r2", "missing.ts"), status: "error" })).toBe(true)
    expect(hasCollapsibleToolDetails(bash("b1"))).toBe(true)
    expect(isCollapsibleActivityGroup([read("r1", "src/a.ts")])).toBe(false)
    expect(isCollapsibleActivityGroup([edit])).toBe(false)
    expect(isCollapsibleActivityGroup([read("r1", "a.ts"), read("r2", "b.ts")])).toBe(true)
    expect(isCollapsibleActivityGroup([{ type: "reasoning", text: "Think." }, read("r1", "a.ts")])).toBe(true)
    expect(isCollapsibleActivityGroup([{ ...read("r2", "missing.ts"), status: "error" }])).toBe(true)
  })
})

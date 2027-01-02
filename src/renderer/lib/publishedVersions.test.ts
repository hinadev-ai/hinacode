import { expect, test } from "vitest"
import type { Message, MessagePart } from "../../shared/domain.ts"
import { findMatches } from "./find.ts"
import { shownVersions } from "../../shared/publishedVersions.ts"

const publish = (callId: string, version: number | null, input: object = {}): MessagePart => ({
  type: "tool_call",
  callId,
  name: "mcp__hinacode__publish_document",
  input: { title: "Login plan", ...input },
  status: version === null ? "running" : "done",
  ...(version !== null && { output: `Published document plan-1 version ${version}: "Login plan".` }),
})

const resultOf = (version: number) => `Published document plan-1 version ${version}: "Login plan".`

test("a new version replaces the earlier one, and keeps its result while it is publishing", () => {
  const first = publish("c1", 1)
  const second = publish("c2", 2)
  const updating = publish("c2", null, { id: "plan-1" })
  const unrelated = publish("c2", null)
  expect([...shownVersions([first, second])]).toEqual([[second, resultOf(2)]])
  expect([...shownVersions([first, updating])]).toEqual([[updating, resultOf(1)]])
  expect([...shownVersions([first, unrelated])]).toEqual([
    [first, resultOf(1)],
    [unrelated, null],
  ])
})

const reply = (...parts: ReadonlyArray<MessagePart>): Message => ({
  id: "m-1",
  threadId: "t-1",
  role: "assistant",
  parts,
  createdAt: "2026-11-01T00:00:00.000Z",
  completedAt: "2026-11-01T00:00:01.000Z",
  usage: null,
  forkPoint: null,
})

const matched = (message: Message) => findMatches([message], "Login plan").map(({ partIndex }) => partIndex)

test("find counts only the version that is shown, by the title its card shows", () => {
  const untitled = { title: undefined, id: "plan-1" }
  expect(matched(reply(publish("c1", 1), publish("c2", 2)))).toEqual([1])
  expect(matched(reply(publish("c1", 1), publish("c2", 2, untitled)))).toEqual([1])
  expect(matched(reply(publish("c1", 1), publish("c2", null, untitled)))).toEqual([1])
})

test("a subagent's update leaves the reply's own version in place", () => {
  const update: MessagePart = { ...publish("c2", 2), parentCallId: "agent-1" } as MessagePart
  expect(matched(reply(publish("c1", 1), update))).toEqual([0])
})

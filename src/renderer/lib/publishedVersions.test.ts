import { expect, test } from "vitest"
import type { Message, MessagePart } from "../../shared/domain.ts"
import { findMatches } from "./find.ts"
import { replacedVersions } from "./publishedVersions.ts"

const publish = (callId: string, version: number | null, input: object = {}): MessagePart => ({
  type: "tool_call",
  callId,
  name: "mcp__hinacode__publish_document",
  input: { title: "Login plan", ...input },
  status: version === null ? "running" : "done",
  ...(version !== null && { output: `Published document plan-1 version ${version}: "Login plan".` }),
})

test("a new version replaces the earlier one, also while it is publishing", () => {
  const first = publish("c1", 1)
  expect([...replacedVersions([first, publish("c2", 2)])]).toEqual([first])
  expect([...replacedVersions([first, publish("c2", null, { id: "plan-1" })])]).toEqual([first])
  expect(replacedVersions([first, publish("c2", null)]).size).toBe(0)
})

test("find counts only the version that is shown", () => {
  const message: Message = {
    id: "m-1",
    threadId: "t-1",
    role: "assistant",
    parts: [publish("c1", 1), publish("c2", 2)],
    createdAt: "2026-11-01T00:00:00.000Z",
    completedAt: "2026-11-01T00:00:01.000Z",
    usage: null,
    forkPoint: null,
  }
  expect(findMatches([message], "Login plan").map(({ partIndex }) => partIndex)).toEqual([1])
})

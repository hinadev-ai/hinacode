import { describe, expect, it } from "vitest"
import type { Message } from "./domain.ts"
import { messageText, rewindModes } from "./turns.ts"

const message = (patch: Partial<Message>): Message =>
  ({
    id: "m1",
    threadId: "t1",
    role: "user",
    parts: [
      { type: "text", text: "first" },
      { type: "text", text: "second" },
    ],
    hasCheckpoint: true,
    ...patch,
  }) as Message

describe("rewindModes", () => {
  it("offers both modes for a user message with a checkpoint", () => {
    expect(rewindModes(message({}), "idle", false)).toEqual(["keep", "restore"])
  })

  it("offers chat only without a checkpoint", () => {
    expect(rewindModes(message({ hasCheckpoint: false }), "idle", false)).toEqual(["keep"])
  })

  it("offers nothing for replies, bot chats and archived threads", () => {
    expect(rewindModes(message({ role: "assistant" }), "idle", false)).toEqual([])
    expect(rewindModes(message({}), "idle", true)).toEqual([])
    expect(rewindModes(message({}), "archived", false)).toEqual([])
  })
})

it("joins a message's text parts", () => {
  expect(messageText(message({}))).toBe("first\n\nsecond")
})

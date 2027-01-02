import { expect, test } from "vitest"
import type { MessagePart } from "../../shared/domain.ts"
import { threadContacts } from "./threadContacts.ts"

const call = (name: string, input: unknown, status: "running" | "done" | "error", output?: string): MessagePart => ({
  type: "tool_call",
  callId: `${name}-${status}`,
  name,
  input,
  status,
  output,
})

const contactsOf = (...parts: ReadonlyArray<MessagePart>) =>
  threadContacts(parts.map((part, index) => ({ part, index })))

test("lists a thread once, whether the reply started it, messaged it, or both", () => {
  expect(
    contactsOf(
      call("mcp__hinacode__create_thread", { title: "Site" }, "done", 'Created thread w-1 "Site" and sent it.'),
      call("mcp__hinacode__send_to_thread", { threadId: "w-1" }, "done", "Queued message on thread w-1."),
      call("hinacode/send_to_thread", { arguments: { threadId: "w-2" } }, "done", "Queued message on thread w-2."),
    ),
  ).toEqual([
    { partIndex: 0, threadId: "w-1", title: "Site", starting: false },
    { partIndex: 2, threadId: "w-2", title: null, starting: false },
  ])
})

test("shows a thread that is starting, and leaves out messages that did not arrive", () => {
  expect(
    contactsOf(
      call("mcp__hinacode__create_thread", { title: "Site" }, "running"),
      call("mcp__hinacode__create_thread", { title: "Refused" }, "error", "No machine"),
      call("mcp__hinacode__send_to_thread", { threadId: "w-2" }, "error", "Thread w-2 no longer exists."),
      call("mcp__hinacode__send_to_thread", { threadId: "w-3" }, "running"),
    ),
  ).toEqual([{ partIndex: 0, threadId: null, title: "Site", starting: true }])
})

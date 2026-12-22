import { expect, test } from "vitest"
import type { Message, MessagePart } from "../../shared/domain.ts"
import { firstNewPart } from "./leftOff.ts"

const message = (id: string, ...parts: ReadonlyArray<MessagePart>) => ({ id, parts }) as unknown as Message
const text = (value: string): MessagePart => ({ type: "text", text: value })
const departure = { messageId: "a", parts: 1, at: 5 }

test("points at the first part added to the reply that was open", () => {
  expect(firstNewPart([message("a", text("one"), text("two"))], departure)).toStrictEqual({
    messageId: "a",
    partIndex: 1,
    at: 5,
  })
})

test("points at the next message when the open one did not grow", () => {
  expect(firstNewPart([message("a", text("one")), message("b", text("two"))], departure)).toStrictEqual({
    messageId: "b",
    partIndex: 0,
    at: 5,
  })
})

test("marks nothing when nothing arrived or the message was rewound", () => {
  expect(firstNewPart([message("a", text("one"))], departure)).toBeNull()
  expect(firstNewPart([message("b", text("one"))], departure)).toBeNull()
})

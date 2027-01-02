import { expect, it } from "vitest"
import { chatOpenBelow, screensAbove } from "./thread-stack"

const home = { name: "(tabs)" }
const thread = (id: string) => ({ name: "thread/[id]/index", params: { id } })
const artifact = (id: string) => ({ name: "thread/[id]/artifact", params: { id } })

it("counts the screens to close to get back to an open conversation", () => {
  expect(screensAbove([home, thread("chat"), thread("worker")], "chat")).toBe(1)
  expect(screensAbove([home, thread("chat"), artifact("chat"), thread("worker")], "chat")).toBe(2)
})

it("returns to the nearest one when the conversation is open twice", () => {
  expect(screensAbove([thread("chat"), thread("worker"), thread("chat"), thread("other")], "chat")).toBe(1)
})

it("finds nothing when the thread was opened from elsewhere", () => {
  expect(screensAbove([home, thread("worker")], "chat")).toBeNull()
  expect(screensAbove([home, artifact("chat"), thread("worker")], "chat")).toBeNull()
})

it("knows whether the conversation below is on its Chat tab", () => {
  const on = (tab: string) => ({ name: "thread/[id]/index", params: { id: "chat", tab } })
  const sheet = { name: "thread/[id]/chat", params: { id: "chat" } }
  expect(chatOpenBelow([home, thread("chat"), artifact("chat"), sheet], "chat", false)).toBe(true)
  expect(chatOpenBelow([home, on("chat"), artifact("chat"), sheet], "chat", false)).toBe(true)
  expect(chatOpenBelow([home, on("artifacts"), artifact("chat"), sheet], "chat", false)).toBe(false)
  expect(chatOpenBelow([home, artifact("chat"), sheet], "chat", false)).toBe(false)
  expect(chatOpenBelow([home, on("artifacts"), artifact("chat"), sheet], "chat", true)).toBe(true)
})

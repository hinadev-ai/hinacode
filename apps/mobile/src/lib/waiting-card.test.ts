import type { Question } from "@shared/agent.ts"
import { expect, it } from "vitest"
import type { OpenRequest } from "./home-summary"
import { answeredInThread, quickQuestion } from "./waiting-card"

const question = (fields: Partial<Question> = {}): Question => ({
  id: "q",
  header: "",
  question: "Which port?",
  options: [{ label: "3000", description: "" }],
  multiSelect: false,
  allowsText: true,
  secret: false,
  ...fields,
})

const asks = (...questions: Question[]): OpenRequest => ({
  kind: "question",
  request: { id: "r", threadId: "t", provider: "claude", questions },
})

const secret: OpenRequest = { kind: "secret", request: { id: "r", threadId: "t", name: "API_KEY", description: "" } }

it("sends every request for a secret to the thread", () => {
  expect(answeredInThread(secret)).toBe(true)
  expect(answeredInThread(asks(question(), question({ secret: true })))).toBe(true)
  expect(answeredInThread(asks(question(), question()))).toBe(false)
})

it("offers options on the card only for one plain question", () => {
  expect(quickQuestion(asks(question()))?.id).toBe("q")
  expect(quickQuestion(asks(question(), question()))).toBeNull()
  expect(quickQuestion(asks(question({ multiSelect: true })))).toBeNull()
  expect(quickQuestion(asks(question({ secret: true })))).toBeNull()
  expect(quickQuestion(secret)).toBeNull()
})

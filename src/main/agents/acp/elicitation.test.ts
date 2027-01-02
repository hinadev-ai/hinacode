import { describe, expect, test } from "vitest"
import { elicitedQuestions } from "./elicitation.ts"

const other = { type: "string", title: "Other" }
const properties = {
  q1: {
    type: "string",
    title: "Pick a color",
    oneOf: [
      { const: "1", title: "Red" },
      { const: "2", title: "Blue" },
    ],
  },
  q1_other: other,
  q2: {
    type: "array",
    title: "Pick extras",
    items: {
      anyOf: [
        { const: "1", title: "Tests" },
        { const: "2", title: "Docs" },
        { const: "3", title: "Lint" },
      ],
    },
  },
  q2_other: other,
}
const form = (fields: object) => ({
  sessionId: "s1",
  toolCallId: "c1",
  mode: "form",
  message: "The agent has questions.",
  requestedSchema: { type: "object", properties: fields },
})

describe("Antigravity question forms", () => {
  const request = elicitedQuestions(form(properties))
  if (request?.kind !== "questions") throw new Error("not read as questions")

  test("reads each question once, with its options", () => {
    expect(
      request.questions.map(({ id, question, options, multiSelect }) => ({
        id,
        question,
        options: options.map(({ label }) => label),
        multiSelect,
      })),
    ).toStrictEqual([
      { id: "q1", question: "Pick a color", options: ["Red", "Blue"], multiSelect: false },
      { id: "q2", question: "Pick extras", options: ["Tests", "Docs", "Lint"], multiSelect: true },
    ])
  })

  test("sends picked options by their value and typed text on its own field", () => {
    expect(request.reply({ q1: ["Blue"], q2: ["Lint", "Tests", "Benchmarks"] })).toStrictEqual({
      action: "accept",
      content: { q1: "2", q2: ["1", "3"], q2_other: "Benchmarks" },
    })
    expect(request.reply({ q1: ["Teal"] })).toStrictEqual({ action: "accept", content: { q1_other: "Teal" } })
  })

  test("declines when every question was skipped", () => {
    expect(request.reply({})).toStrictEqual({ action: "decline" })
    expect(request.reply({ q1: [] })).toStrictEqual({ action: "decline" })
  })
})

test("leaves forms with fields the card cannot show", () => {
  expect(elicitedQuestions(form({ ...properties, port: { type: "number", title: "Port" } }))).toBeNull()
  expect(elicitedQuestions(form({ q1: properties.q1 }))).toBeNull()
  expect(elicitedQuestions(form({}))).toBeNull()
  expect(elicitedQuestions({ mode: "url", url: "https://example.com" })).toBeNull()
})

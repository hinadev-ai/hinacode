import { describe, expect, test } from "@effect/vitest"
import { answerText } from "./questions.ts"

describe("posted question answer text", () => {
  for (const id of ["constructor", "toString", "__proto__"]) {
    const question = {
      id,
      header: "Question",
      question: "Choose an answer",
      options: [],
      allowsText: true,
      multiSelect: false,
      secret: false,
    }
    test(`formats a skipped ${id} question`, () => {
      expect(answerText([question], {})).toBe("Choose an answer\n(skipped)")
    })
    test(`formats option and typed answers for ${id}`, () => {
      for (const answer of ["blue", "green"]) {
        expect(answerText([question], { [id]: [answer] })).toBe(`Choose an answer\n${answer}`)
      }
    })
  }
})

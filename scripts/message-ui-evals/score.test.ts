import { expect, test } from "vitest"
import type { Grade, Prompt } from "./grade.ts"
import type { Rendered } from "./render.ts"
import { casesOf, promptsNamed, type Result, summarize } from "./score.ts"

const prompt: Prompt = { id: "cost", language: "en", expect: "ui", baseline: true, prompt: "What does it cost?" }
const grade: Grade = {
  blocks: 1,
  formatFits: true,
  parsesAndRuns: true,
  allowedOnly: true,
  controls: 1,
  controlsThatWork: 1,
  offersReply: null,
  probe: null,
  firstControlAt: 0.5,
  problems: [],
}
const result = (rendered: Rendered | null): Result => ({
  id: "a",
  model: "model",
  condition: "guide",
  prompt,
  answer: { text: "", usage: { input: 1, output: 1, reasoning: null }, seconds: 1, deltas: [] },
  failure: null,
  grade,
  rendered,
  firstControlSeconds: null,
  verdict: null,
})
const shown: Rendered = { shown: 1, violations: [], fitsNarrow: true, pageErrors: [] }

test("only a reply that was drawn counts as accessible and as fitting", () => {
  const [guide] = summarize([
    result(shown),
    result({ ...shown, violations: ["label"] }),
    result({ ...shown, shown: 0 }),
    result(null),
  ])
  expect(guide).toMatchObject({ axeClean: "1/4", fitsNarrow: "2/4" })
})

test("a changed guide or prompt asks again, and the baseline ignores the guide", () => {
  const ids = (asked: Prompt, guide: string) => casesOf(["model"], [asked], guide).map(({ id }) => id)
  const [guided, baseline] = ids(prompt, "guide")
  expect(ids(prompt, "guide")).toEqual([guided, baseline])
  expect(ids(prompt, "new guide")[0]).not.toBe(guided)
  expect(ids(prompt, "new guide")[1]).toBe(baseline)
  expect(ids({ ...prompt, prompt: "Something else" }, "guide")[0]).not.toBe(guided)
})

test("a run without a model or with an unknown prompt stops before it writes results", () => {
  expect(() => casesOf([], [prompt], "guide")).toThrow("--models")
  expect(() => promptsNamed([prompt], "cost,csot")).toThrow("csot")
  expect(promptsNamed([prompt], "cost")).toEqual([prompt])
  expect(promptsNamed([prompt], undefined)).toEqual([prompt])
})

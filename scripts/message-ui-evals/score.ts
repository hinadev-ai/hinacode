import { createHash } from "node:crypto"
import type { Grade, Prompt } from "./grade.ts"
import type { Answer } from "./models.ts"
import type { Rendered } from "./render.ts"

export interface Case {
  readonly id: string
  readonly model: string
  readonly condition: "guide" | "baseline"
  readonly prompt: Prompt
}

export interface Verdict {
  readonly format: "right" | "wrong"
  readonly visual: number
  readonly reason: string
}

export interface Result extends Case {
  readonly answer: Answer | null
  readonly failure: string | null
  readonly grade: Grade | null
  readonly rendered: Rendered | null
  readonly firstControlSeconds: number | null
  readonly verdict: Verdict | null
}

const caseOf = (model: string, prompt: Prompt, guide: string | null): Case => {
  const condition = guide === null ? "baseline" : "guide"
  const asked = createHash("sha256")
    .update(JSON.stringify([guide, prompt.prompt]))
    .digest("hex")
    .slice(0, 8)
  return { id: `${model}--${condition}--${prompt.id}--${asked}`, model, condition, prompt }
}

export const promptsNamed = (prompts: ReadonlyArray<Prompt>, only: string | undefined) => {
  if (only === undefined) return prompts
  const wanted = only.split(",")
  const unknown = wanted.filter((id) => !prompts.some((prompt) => prompt.id === id))
  if (unknown.length > 0) throw new Error(`No prompt is named ${unknown.join(", ")}.`)
  return prompts.filter(({ id }) => wanted.includes(id))
}

export const casesOf = (models: ReadonlyArray<string>, prompts: ReadonlyArray<Prompt>, guide: string) => {
  if (models.length === 0) throw new Error("Name at least one model with --models.")
  return models.flatMap((model) =>
    prompts.flatMap((prompt) => [
      caseOf(model, prompt, guide),
      ...(prompt.baseline ? [caseOf(model, prompt, null)] : []),
    ]),
  )
}

const wasShown = (grade: Grade | null, rendered: Rendered | null): rendered is Rendered =>
  grade !== null && rendered !== null && rendered.shown === grade.blocks

const mean = (numbers: ReadonlyArray<number>) =>
  numbers.length === 0 ? null : numbers.reduce((sum, value) => sum + value, 0) / numbers.length
const median = (numbers: ReadonlyArray<number>) => {
  const sorted = numbers.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length === 0
    ? null
    : sorted.length % 2 === 1
      ? sorted[middle]!
      : (sorted[middle - 1]! + sorted[middle]!) / 2
}
const share = (flags: ReadonlyArray<boolean | null>) => {
  const known = flags.filter((flag) => flag !== null)
  return `${known.filter(Boolean).length}/${known.length}`
}

export const summarize = (results: ReadonlyArray<Result>) =>
  [...new Set(results.map(({ model }) => model))].flatMap((model) =>
    (["guide", "baseline"] as const).map((condition) => {
      const own = results.filter((result) => result.model === model && result.condition === condition)
      const answered = own.filter((result) => result.grade !== null)
      const withUi = answered.filter((result) => (result.grade?.blocks ?? 0) > 0)
      return {
        model,
        condition,
        asked: own.length,
        callsFailed: own.length - answered.length,
        formatFits: share(answered.map(({ grade }) => grade!.formatFits)),
        parsesAndRuns: share(answered.map(({ grade }) => grade!.parsesAndRuns)),
        allowedOnly: share(answered.map(({ grade }) => grade!.allowedOnly)),
        controlsThatWork: `${withUi.reduce((sum, { grade }) => sum + grade!.controlsThatWork, 0)}/${withUi.reduce((sum, { grade }) => sum + grade!.controls, 0)}`,
        offersReply: share(answered.map(({ grade }) => grade!.offersReply)),
        probe: share(answered.map(({ grade }) => grade!.probe)),
        axeClean: share(
          withUi.map(({ grade, rendered }) => wasShown(grade, rendered) && rendered.violations.length === 0),
        ),
        fitsNarrow: share(withUi.map(({ grade, rendered }) => wasShown(grade, rendered) && rendered.fitsNarrow)),
        medianFirstControlAt: median(withUi.flatMap(({ grade }) => grade!.firstControlAt ?? [])),
        medianFirstControlSeconds: median(withUi.flatMap((result) => result.firstControlSeconds ?? [])),
        medianSeconds: median(answered.map(({ answer }) => answer!.seconds)),
        medianOutputTokens: median(answered.map(({ answer }) => answer!.usage.output)),
        judgeFormatRight: share(answered.map(({ verdict }) => (verdict === null ? null : verdict.format === "right"))),
        judgeVisualMean: mean(answered.flatMap(({ verdict }) => verdict?.visual ?? [])),
        totalInputTokens: answered.reduce((sum, { answer }) => sum + answer!.usage.input, 0),
        totalOutputTokens: answered.reduce((sum, { answer }) => sum + answer!.usage.output, 0),
      }
    }),
  )

declare module "virtual:message-ui-results" {
  import type { Grade, Prompt } from "./grade.ts"
  import type { Answer } from "./models.ts"
  import type { Rendered } from "./render.ts"

  interface Row {
    readonly model: string
    readonly condition: "guide" | "baseline"
    readonly asked: number
    readonly callsFailed: number
    readonly formatFits: string
    readonly parsesAndRuns: string
    readonly allowedOnly: string
    readonly controlsThatWork: string
    readonly offersReply: string
    readonly probe: string
    readonly axeClean: string
    readonly fitsNarrow: string
    readonly medianFirstControlAt: number | null
    readonly medianFirstControlSeconds: number | null
    readonly medianSeconds: number | null
    readonly medianOutputTokens: number | null
    readonly judgeFormatRight: string
    readonly judgeVisualMean: number | null
  }
  const rounds: ReadonlyArray<{
    readonly summary: ReadonlyArray<Row>
    readonly results: ReadonlyArray<{
      readonly id: string
      readonly model: string
      readonly condition: "guide" | "baseline"
      readonly prompt: Prompt
      readonly answer: Answer | null
      readonly failure: string | null
      readonly grade: Grade | null
      readonly rendered: Rendered | null
      readonly verdict: { readonly format: "right" | "wrong"; readonly visual: number; readonly reason: string } | null
    }>
  }>
  export default rounds
}

import type { Question, QuestionAnswers } from "../../../shared/agent.ts"
import type { ToolCallFields } from "./protocol.ts"

export type ClientRequest =
  | {
      readonly kind: "questions"
      readonly toolCallId?: string
      readonly questions: ReadonlyArray<Question>
      readonly reply: (answers: QuestionAnswers) => unknown
    }
  | {
      readonly kind: "plan"
      readonly toolCallId: string
      readonly plan: string
      readonly reply: (approved: boolean, note?: string) => unknown
    }

interface TurnReport {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly contextTokens: number
}

interface ModelDetails {
  readonly contextWindow: number | null
  readonly defaultEffort: string | null
}

export interface AcpDialect {
  readonly instructions: string
  readonly planTool: string
  readonly authMethod: (offered: ReadonlyArray<string>) => string | null
  readonly toolFields: (fields: ToolCallFields) => ToolCallFields
  readonly clientRequest: (method: string, params: unknown) => ClientRequest | null
  readonly denialMeta: (note: string | undefined) => unknown
  readonly turnReport: (meta: unknown) => TurnReport | null
  readonly modelDetails: (meta: unknown) => ModelDetails
}

import { Option, Schema } from "effect"
import type { Question, QuestionAnswers } from "../../../shared/agent.ts"
import type { ClientRequest } from "./dialect.ts"

const Choices = Schema.Array(Schema.Struct({ const: Schema.String, title: Schema.String }))
const SingleChoice = Schema.Struct({ type: Schema.Literal("string"), title: Schema.String, oneOf: Choices })
const MultipleChoice = Schema.Struct({
  type: Schema.Literal("array"),
  title: Schema.String,
  items: Schema.Struct({ anyOf: Choices }),
})
const OwnAnswer = Schema.Struct({ type: Schema.Literal("string") })

const Elicitation = Schema.Struct({
  mode: Schema.Literal("form"),
  toolCallId: Schema.optional(Schema.NullOr(Schema.String)),
  requestedSchema: Schema.Struct({ properties: Schema.Record(Schema.String, Schema.Unknown) }),
})
const decodeElicitation = Schema.decodeUnknownOption(Elicitation)
const decodeChoice = Schema.decodeUnknownOption(Schema.Union([SingleChoice, MultipleChoice]))
const decodeOwnAnswer = Schema.decodeUnknownOption(OwnAnswer)

interface FormQuestion {
  readonly question: Question
  readonly choices: typeof Choices.Type
}

const ownAnswerKey = (id: string) => `${id}_other`

const readForm = (properties: Readonly<Record<string, unknown>>): ReadonlyArray<FormQuestion> | null => {
  const ids = Object.keys(properties).filter((key) => Option.isSome(decodeChoice(properties[key])))
  const known = new Set(ids.flatMap((id) => [id, ownAnswerKey(id)]))
  const readable =
    ids.length > 0 &&
    ids.every((id) => Option.isSome(decodeOwnAnswer(properties[ownAnswerKey(id)]))) &&
    Object.keys(properties).every((key) => known.has(key))
  if (!readable) return null
  return ids.flatMap((id) =>
    Option.match(decodeChoice(properties[id]), {
      onNone: () => [],
      onSome: (field) => {
        const choices = field.type === "array" ? field.items.anyOf : field.oneOf
        const question: Question = {
          id,
          header: "",
          question: field.title,
          options: choices.map(({ title }) => ({ label: title, description: "" })),
          multiSelect: field.type === "array",
          allowsText: true,
          secret: false,
        }
        return [{ question, choices }]
      },
    }),
  )
}

const formReply = (form: ReadonlyArray<FormQuestion>, answers: QuestionAnswers) => {
  const content = Object.fromEntries(
    form.flatMap(({ question: { id, multiSelect }, choices }): ReadonlyArray<readonly [string, unknown]> => {
      const values = answers[id] ?? []
      const picked = choices.filter(({ title }) => values.includes(title)).map((choice) => choice.const)
      const own = values.filter((value) => !choices.some(({ title }) => title === value))
      return [
        ...(picked.length === 0 ? [] : [[id, multiSelect ? picked : picked[0]] as const]),
        ...(own.length === 0 ? [] : [[ownAnswerKey(id), own.join("\n")] as const]),
      ]
    }),
  )
  return Object.keys(content).length === 0 ? { action: "decline" } : { action: "accept", content }
}

export const elicitedQuestions = (params: unknown): ClientRequest | null => {
  const decoded = Option.getOrNull(decodeElicitation(params))
  const form = decoded === null ? null : readForm(decoded.requestedSchema.properties)
  if (decoded === null || form === null) return null
  return {
    kind: "questions",
    ...(decoded.toolCallId != null && { toolCallId: decoded.toolCallId }),
    questions: form.map(({ question }) => question),
    reply: (answers) => formReply(form, answers),
  }
}

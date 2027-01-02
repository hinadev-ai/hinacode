import type { Question } from "@shared/agent.ts"
import { approvalCommand } from "@/lib/approval-command"
import { type OpenRequest, openRequests } from "@/lib/home-summary"
import type { ThreadHistory } from "@/stores/messages"

export interface CardText {
  readonly body: string
  readonly note: string
  readonly code: boolean
}

export function cardText({ kind, request }: OpenRequest, step: number): CardText {
  switch (kind) {
    case "approval": {
      if (request.kind !== "command") return { body: request.title, note: request.detail, code: false }
      const { command, note } = approvalCommand(request)
      return { body: `$ ${command}`, note, code: true }
    }
    case "question": {
      const question = request.questions[step] ?? request.questions[0]
      if (question === undefined) return { body: "", note: "", code: false }
      const body = question.header === "" ? question.question : `${question.header}: ${question.question}`
      return { body, note: "", code: false }
    }
    case "secret":
      return { body: request.description, note: request.name, code: false }
  }
}

export function requestLine(history: ThreadHistory | undefined) {
  const first = openRequests(history)[0]
  return first === undefined ? null : cardText(first, 0).body.replaceAll(/\s+/g, " ")
}

export const questionText = (questions: readonly Question[]) =>
  questions
    .flatMap(({ header, question, options }) => [
      header,
      question,
      ...options.flatMap(({ label, description }) => [label, description]),
    ])
    .join("\n")

export const answeredInThread = ({ kind, request }: OpenRequest) =>
  kind === "secret" || (kind === "question" && request.questions.some((question) => question.secret))

const OPTIONS_WIDTH = 220
const OPTION_PADDING = 36
const LATIN_WIDTH = 8
const WIDE_WIDTH = 16

const labelWidth = (label: string) =>
  [...label].reduce((width, char) => width + (char.charCodeAt(0) > 0xff ? WIDE_WIDTH : LATIN_WIDTH), OPTION_PADDING)

export function quickQuestion(
  { kind, request }: OpenRequest,
  shown: (label: string) => string = (label) => label,
): Question | null {
  if (kind !== "question") return null
  const [question, ...more] = request.questions
  if (question === undefined || more.length > 0) return null
  if (question.multiSelect || question.secret || question.options.length === 0) return null
  const width = question.options.reduce((sum, option) => sum + labelWidth(shown(option.label)), 0)
  return width <= OPTIONS_WIDTH ? question : null
}

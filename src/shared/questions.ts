import type { Question, QuestionAnswers } from "./agent.ts"

export const answerText = (questions: ReadonlyArray<Question>, answers: QuestionAnswers) =>
  questions
    .map((question) => {
      const answer = Object.hasOwn(answers, question.id) ? answers[question.id] : undefined
      return `${question.question}\n${answer?.join(", ") ?? "(skipped)"}`
    })
    .join("\n\n")

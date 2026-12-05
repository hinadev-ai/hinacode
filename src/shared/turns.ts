import type { Message } from "./domain.ts"

export interface Turn {
  readonly id: string
  readonly index: number
  readonly title: string | null
}

const titleOf = (message: Message) =>
  message.parts
    .flatMap((part) => (part.type === "text" ? part.text.split("\n") : []))
    .map((line) => line.trim())
    .find((line) => line !== "") ?? null

export const turnsOf = (messages: ReadonlyArray<Message>): ReadonlyArray<Turn> =>
  messages.flatMap((message, index) =>
    message.role === "user" ? [{ id: message.id, index, title: titleOf(message) }] : [],
  )

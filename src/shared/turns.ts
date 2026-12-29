import type { Message, RewindFilesMode, ThreadStatus } from "./domain.ts"

export interface Turn {
  readonly id: string
  readonly index: number
  readonly title: string | null
}

export const titleOf = (message: Message) =>
  message.parts
    .flatMap((part) => (part.type === "text" ? part.text.split("\n") : []))
    .map((line) => line.trim())
    .find((line) => line !== "") ?? null

export const turnsOf = (messages: ReadonlyArray<Message>): ReadonlyArray<Turn> =>
  messages.flatMap((message, index) =>
    message.role === "user" ? [{ id: message.id, index, title: titleOf(message) }] : [],
  )

export const messageText = (message: Message) =>
  message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n")

export const lowMemoryOf = (message: Message) => {
  const [part] = message.parts
  return part?.type === "text" ? (part.lowMemory ?? null) : null
}

export const rewindModes = (message: Message, status: ThreadStatus, isBot: boolean): ReadonlyArray<RewindFilesMode> => {
  if (message.role !== "user" || isBot || status === "archived") return []
  return message.hasCheckpoint ? ["keep", "restore"] : ["keep"]
}

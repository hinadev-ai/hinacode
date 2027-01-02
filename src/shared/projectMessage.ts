import { isOwnPart } from "./compactTranscript.ts"
import type { Message } from "./domain.ts"

const ID_PREFIX = "project-msg-"

export const projectMessageId = (unique: string) => `${ID_PREFIX}${unique}`

export const isProjectMessageId = (messageId: string) => messageId.startsWith(ID_PREFIX)

type Sent = Pick<Message, "id" | "role" | "parts" | "completedAt">

const isBlankReply = ({ role, completedAt, parts }: Sent) =>
  role === "assistant" && completedAt !== null && !parts.some(isOwnPart)

export const forwardedRuns = (messages: ReadonlyArray<Sent>): ReadonlyMap<string, number> => {
  const runs = new Map<string, number>()
  let previous: string | null = null
  for (const message of messages) {
    if (isBlankReply(message)) continue
    if (message.role !== "user" || !isProjectMessageId(message.id)) {
      previous = null
      continue
    }
    const length: number = previous === null ? 0 : (runs.get(previous) ?? 0)
    if (previous !== null) runs.delete(previous)
    runs.set(message.id, length + 1)
    previous = message.id
  }
  return runs
}

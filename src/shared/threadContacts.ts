import type { IndexedMessagePart } from "./activityFold.ts"
import { createdThreadId, isCreateThreadTool, isSendToThreadTool, outputText, textArgument } from "./agent.ts"

export interface ThreadContact {
  readonly partIndex: number
  readonly threadId: string | null
  readonly title: string | null
  readonly starting: boolean
}

const contactOf = ({ part, index }: IndexedMessagePart): ThreadContact | null => {
  if (part.type !== "tool_call" || part.status === "error") return null
  if (isCreateThreadTool(part.name))
    return {
      partIndex: index,
      threadId: part.output === undefined ? null : createdThreadId(outputText(part.output)),
      title: textArgument(part.input, "title"),
      starting: part.status === "running",
    }
  if (!isSendToThreadTool(part.name) || part.status === "running") return null
  const threadId = textArgument(part.input, "threadId")
  return threadId === null ? null : { partIndex: index, threadId, title: null, starting: false }
}

export function threadContacts(parts: ReadonlyArray<IndexedMessagePart>): ReadonlyArray<ThreadContact> {
  const contacted = new Set<string>()
  return parts.flatMap((part) => {
    const contact = contactOf(part)
    if (contact === null || (contact.threadId !== null && contacted.has(contact.threadId))) return []
    if (contact.threadId !== null) contacted.add(contact.threadId)
    return [contact]
  })
}

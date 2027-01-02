import {
  createdThreadId,
  isCreateThreadTool,
  isSendToThreadTool,
  outputText,
  toolArgument,
} from "../../shared/agent.ts"
import type { MessagePart } from "../../shared/domain.ts"
import type { IndexedMessagePart } from "./assistantPresentation.ts"

export interface ThreadContact {
  readonly partIndex: number
  readonly threadId: string | null
  readonly title: string | null
  readonly starting: boolean
}

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

const textArgument = (call: ToolCall, key: string) => {
  const value = toolArgument(call.input, key)
  return typeof value === "string" && value !== "" ? value : null
}

const contactOf = ({ part, index }: IndexedMessagePart): ThreadContact | null => {
  if (part.type !== "tool_call" || part.status === "error") return null
  if (isCreateThreadTool(part.name))
    return {
      partIndex: index,
      threadId: part.output === undefined ? null : createdThreadId(outputText(part.output)),
      title: textArgument(part, "title"),
      starting: part.status === "running",
    }
  if (!isSendToThreadTool(part.name) || part.status === "running") return null
  const threadId = textArgument(part, "threadId")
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

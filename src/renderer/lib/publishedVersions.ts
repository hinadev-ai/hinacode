import { publishedKind, publishedTitle, textArgument } from "../../shared/agent.ts"
import { documentOutline } from "../../shared/documentOutline.ts"
import type { MessagePart } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

export const publishedCardTitle = (call: ToolCall, result: string | null) => {
  const isDocument = publishedKind(call.name) === "document"
  const markdown = isDocument ? textArgument(call.input, "markdown") : null
  return (
    textArgument(call.input, "title") ??
    (result === null ? null : publishedTitle(result)) ??
    (markdown === null ? null : documentOutline(markdown).title) ??
    (isDocument ? m.documents_untitled() : m.artifact_untitled())
  )
}

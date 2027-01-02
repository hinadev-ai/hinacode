import { outputText, publishedArtifactId, publishedKind, publishedTitle, toolArgument } from "../../shared/agent.ts"
import { documentOutline } from "../../shared/documentOutline.ts"
import { type MessagePart, publishesArtifact } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

const textArgument = (call: ToolCall, key: string) => {
  const value = toolArgument(call.input, key)
  return typeof value === "string" && value !== "" ? value : null
}

export const shownVersions = (parts: ReadonlyArray<MessagePart>): ReadonlyMap<MessagePart, string | null> => {
  const latest = new Map<string, ToolCall>()
  const shown = new Map<MessagePart, string | null>()
  for (const part of parts) {
    if (part.type !== "tool_call" || !publishesArtifact(part)) continue
    const output = part.output === undefined ? null : outputText(part.output)
    const published = output === null ? null : publishedArtifactId(output)
    const id = published ?? textArgument(part, "id")
    const previous = id === null ? undefined : latest.get(id)
    shown.set(part, published === null && previous !== undefined ? (shown.get(previous) ?? output) : output)
    if (previous !== undefined) shown.delete(previous)
    if (id !== null) latest.set(id, part)
  }
  return shown
}

export const publishedCardTitle = (call: ToolCall, result: string | null) => {
  const isDocument = publishedKind(call.name) === "document"
  const markdown = isDocument ? textArgument(call, "markdown") : null
  return (
    textArgument(call, "title") ??
    (result === null ? null : publishedTitle(result)) ??
    (markdown === null ? null : documentOutline(markdown).title) ??
    (isDocument ? m.documents_untitled() : m.artifact_untitled())
  )
}

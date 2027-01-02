import { outputText, publishedArtifactId, textArgument } from "./agent.ts"
import { type MessagePart, publishesArtifact } from "./domain.ts"

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

export const shownVersions = (parts: ReadonlyArray<MessagePart>): ReadonlyMap<MessagePart, string | null> => {
  const latest = new Map<string, ToolCall>()
  const shown = new Map<MessagePart, string | null>()
  for (const part of parts) {
    if (part.type !== "tool_call" || !publishesArtifact(part)) continue
    const output = part.output === undefined ? null : outputText(part.output)
    const published = output === null ? null : publishedArtifactId(output)
    const id = published ?? textArgument(part.input, "id")
    const previous = id === null ? undefined : latest.get(id)
    shown.set(part, published === null && previous !== undefined ? (shown.get(previous) ?? output) : output)
    if (previous !== undefined) shown.delete(previous)
    if (id !== null) latest.set(id, part)
  }
  return shown
}

import { outputText, publishedArtifactId, toolArgument } from "../../shared/agent.ts"
import { type MessagePart, publishesArtifact } from "../../shared/domain.ts"

const artifactIdOf = (part: MessagePart) => {
  if (part.type !== "tool_call" || !publishesArtifact(part)) return null
  const published = part.output === undefined ? null : publishedArtifactId(outputText(part.output))
  const updates = toolArgument(part.input, "id")
  return published ?? (typeof updates === "string" && updates !== "" ? updates : null)
}

export const replacedVersions = (parts: ReadonlyArray<MessagePart>): ReadonlySet<MessagePart> => {
  const latest = new Map<string, MessagePart>()
  const replaced = new Set<MessagePart>()
  for (const part of parts) {
    const id = artifactIdOf(part)
    if (id === null) continue
    const previous = latest.get(id)
    if (previous !== undefined) replaced.add(previous)
    latest.set(id, part)
  }
  return replaced
}

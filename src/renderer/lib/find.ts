import { type Message, type MessagePart, publishesArtifact } from "../../shared/domain.ts"
import { replaceInteractiveBlocks } from "../../shared/interactiveBlocks.ts"
import { shownVersions } from "../../shared/publishedVersions.ts"
import { ownParts, transcriptBlocks } from "./assistantPresentation.ts"
import { publishedCardTitle } from "./publishedVersions.ts"
import { type SkillLabels, toolRowLabel } from "./toolCall.ts"

export interface FindMatch {
  readonly messageId: string
  readonly partIndex: number
  readonly offset: number
}

export interface FindRevealRequest {
  readonly id: number
  readonly match: FindMatch
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export const findPattern = (query: string): RegExp | null =>
  query.trim() === "" ? null : new RegExp(escapeRegExp(query), "giu")

function searchableText(part: MessagePart, skillLabels: SkillLabels): string {
  switch (part.type) {
    case "text":
    case "questions":
      return part.text
    case "signed_out":
      return [part.message, part.loginCommand].filter((line) => line !== undefined).join("\n")
    case "tool_call": {
      const { verb, target, failure } = toolRowLabel(part, skillLabels)
      return [verb, target, failure].filter((text) => text !== null && text !== "").join("\n")
    }
    case "file_change":
      return part.path
    case "reasoning":
    case "attachment":
    case "compaction":
    case "agent_switch":
    case "session_import":
      return ""
  }
}

export function findMatches(
  messages: ReadonlyArray<Message>,
  query: string,
  skillLabels: SkillLabels = new Map(),
  interactive = false,
): Array<FindMatch> {
  const pattern = findPattern(query)
  if (pattern === null) return []
  const matches: Array<FindMatch> = []
  const search = (messageId: string, partIndex: number, text: string) => {
    for (const match of text.matchAll(pattern)) matches.push({ messageId, partIndex, offset: match.index })
  }
  for (const message of messages) {
    const versions = shownVersions(ownParts(message).map(({ part }) => part))
    for (const block of transcriptBlocks(message, { excludeTrailingText: true })) {
      if (block.type === "part") {
        if (block.part.type === "tool_call" && publishesArtifact(block.part)) {
          const result = versions.get(block.part)
          if (result !== undefined) search(message.id, block.index, publishedCardTitle(block.part, result))
          continue
        }
        const text = searchableText(block.part, skillLabels)
        const drawn = interactive && message.role === "assistant" && block.part.type === "text"
        search(message.id, block.index, drawn ? replaceInteractiveBlocks(text, [""]) : text)
        continue
      }
      for (const item of block.parts) {
        search(message.id, item.index, searchableText(item.part, skillLabels))
      }
    }
  }
  return matches
}

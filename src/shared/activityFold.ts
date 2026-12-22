import { isOwnPart } from "./compactTranscript.ts"
import { type Message, type MessagePart, rendersAsCard } from "./domain.ts"
import { groupActivities, type IndexedMessagePart, type TranscriptBlock } from "./toolActivity.ts"

export type { IndexedMessagePart, TranscriptBlock }

export interface CompletedFold {
  readonly durationMs: number
  readonly hidden: ReadonlyArray<TranscriptBlock>
  readonly visible: ReadonlyArray<TranscriptBlock>
}

export const isActivity = (part: MessagePart) =>
  part.type === "reasoning" || part.type === "file_change" || (part.type === "tool_call" && !rendersAsCard(part))

export function ownParts(message: Message): Array<IndexedMessagePart> {
  return message.parts.flatMap((part, index) => (isOwnPart(part) ? [{ part, index }] : []))
}

export function transcriptBlocks(
  message: Message,
  options: { readonly excludeTrailingText?: boolean } = {},
): Array<TranscriptBlock> {
  const parts = ownParts(message)
  const streaming = message.completedAt === null
  const slice =
    options.excludeTrailingText === true && streaming && parts[parts.length - 1]?.part.type === "text"
      ? parts.slice(0, -1)
      : parts
  return groupActivities(slice, { streaming })
}

export function blockContainsIndex(blocks: ReadonlyArray<TranscriptBlock>, partIndex: number): boolean {
  for (const block of blocks) {
    if (block.type === "part") {
      if (block.index === partIndex) return true
    } else if (block.parts.some(({ index }) => index === partIndex)) {
      return true
    }
  }
  return false
}

export function completedFold(message: Message, showElapsedTime = true): CompletedFold | null {
  if (message.role === "user" || !showElapsedTime || message.completedAt === null) return null
  const parts = ownParts(message)
  if (parts.every(({ part }) => part.type === "agent_switch" || part.type === "session_import")) return null
  const durationMs = Date.parse(message.completedAt) - Date.parse(message.createdAt)
  if (!(durationMs >= 0)) return null

  let lastActivity = -1
  let lastText = -1
  for (const [position, { part }] of parts.entries()) {
    if (isActivity(part)) lastActivity = position
    if (part.type === "text" && part.text.trim() !== "") lastText = position
  }

  const visibleParts: Array<IndexedMessagePart> = []
  const hiddenParts: Array<IndexedMessagePart> = []
  for (const [position, item] of parts.entries()) {
    const { part } = item
    if (part.type === "text" && part.text.trim() === "") continue
    const narrates = part.type === "text" && position < lastActivity && position !== lastText
    if (isActivity(part) || narrates) hiddenParts.push(item)
    else visibleParts.push(item)
  }

  const hidden = groupActivities(hiddenParts)
  if (hidden.length === 0 && durationMs < 1000) return null
  return { durationMs, hidden, visible: groupActivities(visibleParts) }
}

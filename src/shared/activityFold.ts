import { isOwnPart } from "./compactTranscript.ts"
import { type Message, type MessagePart, rendersAsCard } from "./domain.ts"
import { groupToolCalls, type TranscriptBlock } from "./toolActivity.ts"

export interface IndexedMessagePart {
  readonly part: MessagePart
  readonly index: number
}

export type AssistantPresentation =
  | { readonly kind: "inline"; readonly parts: ReadonlyArray<IndexedMessagePart> }
  | { readonly kind: "running"; readonly startedAt: string; readonly parts: ReadonlyArray<IndexedMessagePart> }
  | {
      readonly kind: "completed"
      readonly durationMs: number
      readonly parts: ReadonlyArray<IndexedMessagePart>
    }

export const isActivity = (part: MessagePart) =>
  part.type === "reasoning" || part.type === "file_change" || (part.type === "tool_call" && !rendersAsCard(part))

export function assistantPresentation(message: Message, showElapsedTime = true): AssistantPresentation {
  const parts = message.parts.flatMap((part, index) => (isOwnPart(part) ? [{ part, index }] : []))
  if (
    message.role === "user" ||
    !showElapsedTime ||
    parts.every(({ part }) => part.type === "agent_switch" || part.type === "session_import")
  )
    return { kind: "inline", parts }
  if (message.completedAt === null) {
    return Number.isNaN(Date.parse(message.createdAt))
      ? { kind: "inline", parts }
      : { kind: "running", startedAt: message.createdAt, parts }
  }
  const durationMs = Date.parse(message.completedAt) - Date.parse(message.createdAt)
  if (!(durationMs >= 0)) return { kind: "inline", parts }
  return { kind: "completed", durationMs, parts }
}

export function runningParts<T extends { readonly part: MessagePart }>(parts: ReadonlyArray<T>): ReadonlyArray<T> {
  const lastActivity = parts.findLastIndex(({ part }) => isActivity(part))
  return parts.filter(({ part }, position) => !isActivity(part) && !(part.type === "text" && position < lastActivity))
}

export function collapsedParts<T extends { readonly part: MessagePart }>(parts: ReadonlyArray<T>): ReadonlyArray<T> {
  const lastActivity = parts.findLastIndex(({ part }) => isActivity(part))
  const lastText = parts.findLastIndex(({ part }) => part.type === "text")
  const narrates = (position: number) => position < lastActivity && position !== lastText
  return parts.filter(({ part }, position) => !isActivity(part) && !(part.type === "text" && narrates(position)))
}

export function foldedParts(presentation: AssistantPresentation): ReadonlyArray<IndexedMessagePart> {
  switch (presentation.kind) {
    case "inline":
      return presentation.parts
    case "running":
      return runningParts(presentation.parts)
    case "completed":
      return collapsedParts(presentation.parts)
  }
}

export function presentationBlocks(parts: ReadonlyArray<IndexedMessagePart>): Array<TranscriptBlock> {
  const blocks: Array<TranscriptBlock> = []
  let start = 0
  let firstIndex = 0
  for (const [position, { index }] of parts.entries()) {
    if (position === start) firstIndex = index
    if (parts[position + 1]?.index === index + 1) continue
    blocks.push(
      ...groupToolCalls(
        parts.slice(start, position + 1).map(({ part }) => part),
        firstIndex,
      ),
    )
    start = position + 1
  }
  return blocks
}

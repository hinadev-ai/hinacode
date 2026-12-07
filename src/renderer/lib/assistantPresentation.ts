import {
  type AssistantPresentation,
  assistantPresentation,
  foldedParts,
  type IndexedMessagePart,
} from "../../shared/activityFold.ts"
import type { MessagePart } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"
import { describeCommand, describeToolCall, groupToolCalls, type TranscriptBlock } from "./toolCall.ts"

export { type AssistantPresentation, assistantPresentation, foldedParts, type IndexedMessagePart }

export interface Activity {
  readonly name: string
  readonly detail: string
}

const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? ""

function activityOf(part: MessagePart): Activity | undefined {
  switch (part.type) {
    case "tool_call":
      return { name: describeToolCall(part).name, detail: firstLine(describeCommand(part)) }
    case "reasoning":
      return { name: "", detail: m.message_thinking() }
    case "file_change":
      return { name: "", detail: part.path }
    case "text": {
      const detail = firstLine(part.text)
      return detail === "" ? undefined : { name: "", detail }
    }
    default:
      return undefined
  }
}

export function latestActivity(parts: ReadonlyArray<IndexedMessagePart>): Activity | undefined {
  for (const { part } of parts.toReversed()) {
    const activity = activityOf(part)
    if (activity !== undefined) return activity
  }
  return undefined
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

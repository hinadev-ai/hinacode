import {
  type AssistantPresentation,
  assistantPresentation,
  foldedParts,
  type IndexedMessagePart,
  presentationBlocks,
} from "../../shared/activityFold.ts"
import type { MessagePart } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"
import { describeCommand, describeToolCall } from "./toolCall.ts"

export { type AssistantPresentation, assistantPresentation, foldedParts, type IndexedMessagePart, presentationBlocks }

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

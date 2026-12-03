import { collapsedParts, isActivity } from "../../shared/activityFold.ts"
import type { Message, MessagePart } from "../../shared/domain.ts"
import { isOwnPart } from "../../shared/compactTranscript.ts"
import { m } from "../paraglide/messages.js"
import { describeCommand, describeToolCall, groupToolCalls, type TranscriptBlock } from "./toolCall.ts"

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

function runningParts(parts: ReadonlyArray<IndexedMessagePart>) {
  const lastActivity = parts.findLastIndex(({ part }) => isActivity(part))
  return parts.filter(({ part }, position) => !isActivity(part) && !(part.type === "text" && position < lastActivity))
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

import type { IndexedMessagePart } from "@shared/activityFold.ts"
import type { MessagePart } from "@shared/domain.ts"
import { copy } from "@/lib/copy"
import { describeToolCall } from "@/lib/tool-call"

export interface Activity {
  readonly name: string
  readonly detail: string
}

const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? ""

function toolDetail(part: Extract<MessagePart, { type: "tool_call" }>, summary: string): string {
  const description =
    typeof part.input === "object" && part.input !== null ? Reflect.get(part.input, "description") : undefined
  return firstLine(typeof description === "string" && description !== "" ? description : summary)
}

function activityOf(part: MessagePart): Activity | undefined {
  switch (part.type) {
    case "tool_call": {
      const { name, summary } = describeToolCall(part)
      return { name, detail: toolDetail(part, summary) }
    }
    case "reasoning":
      return { name: "", detail: copy("mobile_chat_thinking") }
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
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const activity = activityOf(parts[index]!.part)
    if (activity !== undefined) return activity
  }
  return undefined
}

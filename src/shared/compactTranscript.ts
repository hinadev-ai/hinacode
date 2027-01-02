import { Option, Schema } from "effect"
import {
  createdThreadId,
  isCreateThreadTool,
  isPublishArtifactTool,
  isPublishDocumentTool,
  isSendToThreadTool,
  isShareFileTool,
  outputText,
  publishedArtifact,
  sharedFileIn,
  textArgument,
  toolArgument,
} from "./agent.ts"
import type { PushEvent, TranscriptPush } from "./contract.ts"
import { DocumentOutline, documentOutline, shortenText } from "./documentOutline.ts"
import { type Message, type MessagePart, spawnsSubagent } from "./domain.ts"
import { createdTaskId, isTodoTool } from "./todos.ts"

export const TOOL_SUMMARY_KEYS = [
  "command",
  "file_path",
  "notebook_path",
  "pattern",
  "path",
  "url",
  "query",
  "description",
] as const

export function toolSummary(input: unknown): { readonly key: string; readonly line: string } | null {
  if (typeof input !== "object" || input === null) return null
  const record = input as Record<string, unknown>
  for (const key of TOOL_SUMMARY_KEYS) {
    const value = record[key]
    if (typeof value === "string") return { key, line: value.split("\n", 1)[0]! }
  }
  return null
}

const TITLE_LENGTH = 200
const RESULT_LINE_LENGTH = 512
const ID_LENGTH = 128

function compactPublishInput(name: string, input: unknown) {
  const title = toolArgument(input, "title")
  const markdown = isPublishDocumentTool(name) ? toolArgument(input, "markdown") : undefined
  const id = textArgument(input, "id")
  return {
    ...(id !== null && id.length <= ID_LENGTH && { id }),
    ...(typeof title === "string" && { title: shortenText(title, TITLE_LENGTH) }),
    ...(typeof markdown === "string" && { outline: documentOutline(markdown) }),
  }
}

const decodeOutline = Schema.decodeUnknownOption(DocumentOutline)

export function publishPreview(input: unknown) {
  const title = toolArgument(input, "title")
  return {
    title: typeof title === "string" && title !== "" ? title : null,
    outline: Option.getOrNull(decodeOutline(toolArgument(input, "outline"))),
  }
}

function compactArguments(input: unknown, keys: ReadonlyArray<string>) {
  return Object.fromEntries(
    keys.flatMap((key) => {
      const value = textArgument(input, key)
      return value === null ? [] : [[key, shortenText(value, TITLE_LENGTH)]]
    }),
  )
}

const namesItsResult = (line: string) =>
  publishedArtifact(line) !== null || createdThreadId(line) !== null || sharedFileIn(line) !== null

const keepsResult = (name: string) => isPublishArtifactTool(name) || isCreateThreadTool(name) || isShareFileTool(name)

function resultLine(output: unknown) {
  const [line = ""] = outputText(output).split("\n", 1)
  return namesItsResult(line) ? line.slice(0, RESULT_LINE_LENGTH) : null
}

function compactChanges(input: unknown): Array<{ readonly path: string }> | null {
  const changes = toolArgument(input, "changes")
  if (!Array.isArray(changes)) return null
  const paths = changes.flatMap((change) => {
    const path = toolArgument(change, "path")
    return typeof path === "string" && path !== "" ? [{ path }] : []
  })
  return paths.length > 0 ? paths : null
}

function compactInput(name: string, input: unknown) {
  if (isTodoTool(name)) return input
  if (isPublishArtifactTool(name)) return compactPublishInput(name, input)
  if (isCreateThreadTool(name)) return compactArguments(input, ["title"])
  if (isSendToThreadTool(name)) return compactArguments(input, ["threadId"])
  if (isShareFileTool(name)) return compactArguments(input, ["path", "name"])
  if (name === "Skill" || name === "read_skill") {
    const key = name === "Skill" ? "skill" : "name"
    const value = toolArgument(input, key)
    if (typeof value === "string" && value !== "") return { [key]: value.split("\n", 1)[0]! }
  }
  const summary = toolSummary(input)
  const changes = compactChanges(input)
  return {
    ...(summary !== null && { [summary.key]: summary.line }),
    ...(changes !== null && { changes }),
  }
}

function compactPartWith(part: MessagePart, keepStartedAt: boolean): MessagePart {
  switch (part.type) {
    case "tool_call": {
      const { output, fullOutputBytes: _fullOutputBytes, input, startedAt, ...rest } = part
      const compacted = {
        ...rest,
        ...((keepStartedAt || part.status === "running") && startedAt !== undefined && { startedAt }),
        input: compactInput(part.name, input),
      }
      if (isTodoTool(part.name)) return { ...compacted, output }
      const result = keepsResult(part.name) && part.status === "done" ? resultLine(output) : null
      return result === null ? compacted : { ...compacted, output: result }
    }
    case "file_change":
      return part.diff === "" ? part : { ...part, diff: "" }
    default:
      return part
  }
}

export const compactPart = (part: MessagePart): MessagePart => compactPartWith(part, false)

export const compactMessage = (message: Message): Message => ({
  ...message,
  parts: compactParts(message.parts, message.completedAt === null),
})

export const isOwnPart = (part: MessagePart) => part.type !== "tool_call" || part.parentCallId === undefined

const compactParts = (parts: ReadonlyArray<MessagePart>, keepStartedAt = false) =>
  parts.filter(isOwnPart).map((part) => compactPartWith(part, keepStartedAt))

export function compactPushes() {
  const subagentCallIdsByThread = new Map<string, Set<string>>()
  return (push: typeof PushEvent.Encoded): typeof PushEvent.Encoded | null => {
    if (push.type === "message.created" || push.type === "message.updated")
      return {
        ...push,
        message: { ...push.message, parts: compactParts(push.message.parts, push.message.completedAt === null) },
      }
    if (push.type !== "thread.event") return push
    const { event, threadId } = push
    switch (event.type) {
      case "tool_call_started":
        if (event.parentCallId !== undefined) {
          subagentCallIdsByThread.set(threadId, (subagentCallIdsByThread.get(threadId) ?? new Set()).add(event.callId))
          return null
        }
        return { ...push, event: { ...event, input: compactInput(event.name, event.input) } }
      case "tool_call_finished": {
        if (subagentCallIdsByThread.get(threadId)?.delete(event.callId)) return null
        const { fullOutputBytes: _fullOutputBytes, ...rest } = event
        if (createdTaskId(event.output) !== null) return { ...push, event: rest }
        return { ...push, event: { ...rest, output: (!event.isError && resultLine(event.output)) || "" } }
      }
      case "file_changed":
        return { ...push, event: { ...event, diff: "" } }
      case "turn_completed":
      case "turn_failed":
      case "turn_limited":
        subagentCallIdsByThread.delete(threadId)
        return push
      default:
        return push
    }
  }
}

export const TRANSCRIPT_PAGE_BYTES = 64 * 1024

const encoder = new TextEncoder()

export const utf8ByteLength = (text: string): number =>
  typeof globalThis.Buffer?.byteLength === "function"
    ? globalThis.Buffer.byteLength(text, "utf8")
    : encoder.encode(text).length

export const TOOL_OUTPUT_PREVIEW_CHARS = 4096

export function outputPreview(output: unknown) {
  if (typeof output !== "string" || output.length <= TOOL_OUTPUT_PREVIEW_CHARS) return undefined
  const tail = output.slice(-TOOL_OUTPUT_PREVIEW_CHARS)
  const firstLineEnd = tail.indexOf("\n")
  const fromWholeLine = firstLineEnd !== -1 && firstLineEnd < TOOL_OUTPUT_PREVIEW_CHARS / 2
  return {
    output: fromWholeLine ? tail.slice(firstLineEnd + 1) : tail,
    fullOutputBytes: utf8ByteLength(output),
  }
}

export const previewPart = (part: MessagePart): MessagePart => {
  if (part.type !== "tool_call" || spawnsSubagent(part)) return part
  const preview = outputPreview(part.output)
  return preview === undefined ? part : { ...part, ...preview }
}

export const previewMessage = (message: Message): Message => ({ ...message, parts: message.parts.map(previewPart) })

const settledSubagentCall = (part: MessagePart) =>
  !isOwnPart(part) && part.type === "tool_call" && part.status !== "running"

export const previewTranscriptMessage = (message: Message): Message =>
  message.completedAt === null
    ? previewMessage(message)
    : { ...message, parts: message.parts.filter((part) => !settledSubagentCall(part)).map(previewPart) }

export function previewPush(push: TranscriptPush): TranscriptPush {
  if (push.type === "transcript.truncated") return push
  if (push.type !== "thread.event") return { ...push, message: previewMessage(push.message) }
  if (push.event.type !== "tool_call_finished") return push
  const preview = outputPreview(push.event.output)
  return preview === undefined ? push : { ...push, event: { ...push.event, ...preview } }
}
const utf8Bytes = (message: Message) => utf8ByteLength(JSON.stringify(message))

export function transcriptPage(
  messages: ReadonlyArray<Message>,
  before: string | undefined,
  budget = TRANSCRIPT_PAGE_BYTES,
): { readonly messages: ReadonlyArray<Message>; readonly hasEarlier: boolean } {
  const end = before === undefined ? messages.length : messages.findIndex((message) => message.id === before)
  if (end <= 0) return { messages: [], hasEarlier: false }
  let start = end - 1
  let bytes = "[]".length + utf8Bytes(messages[start]!)
  while (start > 0) {
    bytes += ",".length + utf8Bytes(messages[start - 1]!)
    if (bytes > budget) break
    start--
  }
  return { messages: messages.slice(start, end), hasEarlier: start > 0 }
}

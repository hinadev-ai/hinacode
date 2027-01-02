import { posix, win32 } from "node:path"
import { isOwnPart } from "../../../shared/compactTranscript.ts"
import type { Message, MessagePart } from "../../../shared/domain.ts"

const MAX_EDITED_FILES = 20
const MCP_TOOL_NAME = /^mcp__.+?__(.+)$/

type ToolCall = Extract<MessagePart, { type: "tool_call" }>
type FileChange = Extract<MessagePart, { type: "file_change" }>

export interface MessageContext {
  readonly workspace: string | undefined
  readonly callsAwaitingApproval: ReadonlySet<string>
}

const withCount = (name: string, count: number) => (count === 1 ? name : `${name} x${count}`)

const shortToolName = (name: string) => MCP_TOOL_NAME.exec(name)?.[1] ?? name

const unfinishedState = (call: ToolCall, { callsAwaitingApproval }: MessageContext) => {
  if (call.status === "done") return null
  return call.status === "running" && callsAwaitingApproval.has(call.callId) ? "waiting for approval" : call.status
}

const renderTool = (name: string, calls: ReadonlyArray<ToolCall>, context: MessageContext) => {
  const states = Map.groupBy(
    calls.flatMap((call) => unfinishedState(call, context) ?? []),
    (state) => state,
  )
  const label = withCount(name, calls.length)
  if (states.size === 0) return label
  const notes = [...states].map(([state, { length }]) => (calls.length === 1 ? state : `${length} ${state}`))
  return `${label} (${notes.join(", ")})`
}

const renderTools = (calls: ReadonlyArray<ToolCall>, context: MessageContext) => {
  if (calls.length === 0) return []
  const byName = Map.groupBy(calls, (call) => call.name)
  const sameShortName = Map.groupBy(byName.keys(), shortToolName)
  const tools = [...byName].map(([name, named]) => {
    const short = shortToolName(name)
    return renderTool(sameShortName.get(short)?.length === 1 ? short : name, named, context)
  })
  return [`[tools: ${tools.join(", ")}]`]
}

const pathInWorkspace = (path: string, workspace: string | undefined) => {
  if (workspace === undefined) return path
  const style = posix.isAbsolute(workspace) ? posix : win32
  const relative = style.relative(workspace, style.resolve(workspace, path))
  const isOutside = relative.split(style.sep)[0] === ".." || style.isAbsolute(relative)
  return relative === "" || isOutside ? path : relative
}

const renderEdits = (changes: ReadonlyArray<FileChange>, { workspace }: MessageContext) => {
  if (changes.length === 0) return []
  const files = [...Map.groupBy(changes, (change) => pathInWorkspace(change.path, workspace))]
  const listed = files.slice(0, MAX_EDITED_FILES).map(([path, { length }]) => withCount(path, length))
  const more = files.length - listed.length
  return [`[edited ${listed.join(", ")}${more === 0 ? "" : ` and ${more} more`}]`]
}

const renderPart = (part: Exclude<MessagePart, ToolCall | FileChange>): string | null => {
  switch (part.type) {
    case "text":
      if (part.lowMemory !== undefined) return `[HinaCode: ${part.text}]`
      return part.text.trim() === "" ? null : part.text
    case "questions":
      return part.text
    case "reasoning":
      return null
    case "attachment":
      return `[attachment ${part.attachment.name}]`
    case "compaction":
      return `[context compaction: ${part.compaction.status}]`
    case "agent_switch":
      return `[agent switched: ${part.from} → ${part.to}]`
    case "signed_out":
      return part.loginCommand === undefined
        ? `**Error:** ${part.message}. Sign in as the model provider's documentation describes.`
        : `**Error:** ${part.message}. Sign in with \`${part.loginCommand}\``
    case "session_import":
      return part.history === "replayed"
        ? `[imported ${part.provider} session]`
        : `[imported ${part.provider} session, earlier history not shown]`
  }
}

export const renderMessage = (message: Message, context: MessageContext) => {
  const lines = [`## ${message.role} (${message.createdAt})`]
  let calls: Array<ToolCall> = []
  let changes: Array<FileChange> = []
  const endRun = () => {
    lines.push(...renderTools(calls, context), ...renderEdits(changes, context))
    calls = []
    changes = []
  }
  for (const part of message.parts.filter(isOwnPart)) {
    if (part.type === "tool_call") calls.push(part)
    else if (part.type === "file_change") changes.push(part)
    else {
      const line = renderPart(part)
      if (line === null) continue
      endRun()
      lines.push(line)
    }
  }
  endRun()
  return lines.join("\n")
}

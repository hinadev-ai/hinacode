import { isPublishArtifactTool, toolArgument } from "./agent.ts"
import { TOOL_SUMMARY_KEYS } from "./compactTranscript.ts"
import { type MessagePart, rendersAsCard, spawnsSubagent } from "./domain.ts"
import { isTodoTool } from "./todos.ts"
import { unwrapShell } from "./toolNames.ts"

export type ToolCall = Extract<MessagePart, { type: "tool_call" }>

export type ActivityPart = ToolCall | Extract<MessagePart, { type: "reasoning" }>

export type TranscriptBlock =
  | { readonly type: "part"; readonly part: MessagePart; readonly index: number }
  | { readonly type: "tools"; readonly parts: ReadonlyArray<ActivityPart>; readonly index: number }

const isFoldable = (part: MessagePart): part is ActivityPart =>
  part.type === "reasoning" || (part.type === "tool_call" && !spawnsSubagent(part) && !rendersAsCard(part))

export function groupToolCalls(parts: ReadonlyArray<MessagePart>, startIndex = 0): Array<TranscriptBlock> {
  const blocks: Array<TranscriptBlock> = []
  let run: Array<ActivityPart> = []
  const endRun = (end: number) => {
    const start = end - run.length
    if (run.length > 1 && run.some((part) => part.type === "tool_call")) {
      blocks.push({ type: "tools", parts: run, index: start })
    } else {
      blocks.push(...run.map((part, position) => ({ type: "part" as const, part, index: start + position })))
    }
    run = []
  }
  for (const [position, part] of parts.entries()) {
    const index = startIndex + position
    if (isFoldable(part)) {
      run.push(part)
      continue
    }
    endRun(index)
    blocks.push({ type: "part", part, index })
  }
  endRun(startIndex + parts.length)
  return blocks
}

export const ACTIVITY_CATEGORIES = [
  "command",
  "read",
  "write",
  "edit",
  "search",
  "web_search",
  "web_fetch",
  "agent",
  "skill",
  "plan",
  "tool_search",
  "artifact",
  "mcp",
  "other",
] as const

export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number]

const summaryTier = {
  write: 1,
  edit: 1,
  artifact: 1,
  command: 2,
  agent: 2,
  skill: 2,
  read: 3,
  search: 3,
  web_search: 3,
  web_fetch: 3,
  plan: 4,
  tool_search: 4,
  mcp: 4,
  other: 4,
} satisfies Record<ActivityCategory, number>

const toolCategories = new Map<string, ActivityCategory>(
  Object.entries({
    Bash: "command",
    Read: "read",
    Write: "write",
    Edit: "edit",
    MultiEdit: "edit",
    NotebookEdit: "edit",
    Glob: "search",
    Grep: "search",
    WebSearch: "web_search",
    WebFetch: "web_fetch",
    ToolSearch: "tool_search",
  }),
)

const textField = (input: unknown, key: string) => {
  const value: unknown = typeof input === "object" && input !== null ? Reflect.get(input, key) : undefined
  return typeof value === "string" && value !== "" ? value : undefined
}

const rawSummaryInput = (input: unknown): string => {
  if (typeof input !== "object" || input === null) return ""
  for (const key of TOOL_SUMMARY_KEYS) {
    const value: unknown = Reflect.get(input, key)
    if (typeof value === "string") return value
  }
  return ""
}

const SKILL_FILE = /(?:^|\/)skills\/([^/]+)\/SKILL\.md$/
const READ_PROGRAMS = new Set(["cat", "head", "nl"])

const skillFromFile = (path: string) => SKILL_FILE.exec(path.replace(/^['"]|['"]$/g, ""))?.[1]

function skillsReadBy(command: string): Array<string> | null {
  const [program, ...rest] = command.trim().split(/\s+/)
  const paths = program === "sed" && rest[0] === "-n" ? rest.slice(2) : READ_PROGRAMS.has(program ?? "") ? rest : []
  const skills = paths.map(skillFromFile)
  return skills.length > 0 && skills.every((skill) => skill !== undefined) ? skills : null
}

export function skillsUsed(call: ToolCall): Array<string> | null {
  const named =
    call.name === "Skill"
      ? textField(call.input, "skill")
      : call.name === "read_skill"
        ? textField(call.input, "name")
        : undefined
  if (named !== undefined) return [named]
  return call.name === "Bash" ? skillsReadBy(unwrapShell(rawSummaryInput(call.input))) : null
}

const MCP_TOOL_NAME = /^mcp__(.+?)__/

export function mcpServer(call: ToolCall): string | null {
  if (textField(call.input, "type") === "mcpToolCall") return textField(call.input, "server") ?? null
  return MCP_TOOL_NAME.exec(call.name)?.[1] ?? null
}

function pageOf(url: string): string {
  try {
    const { host, pathname } = new URL(url)
    return host + pathname.replace(/\/$/, "")
  } catch {
    return url
  }
}

export function describeCommand(call: ToolCall, fallbackSummary: string): string {
  return textField(call.input, "description") ?? fallbackSummary
}

export interface Activity {
  readonly category: ActivityCategory
  readonly target: string | null
  readonly server?: string
}

function targetOf(category: ActivityCategory, call: ToolCall, fallbackSummary: () => string): string | null {
  const { input } = call
  switch (category) {
    case "command":
      return describeCommand(call, fallbackSummary())
    case "read":
    case "write":
    case "edit":
      return textField(input, "file_path") ?? textField(input, "notebook_path") ?? textField(input, "path") ?? null
    case "search":
      return textField(input, "pattern") ?? null
    case "web_search":
      return textField(input, "query") ?? null
    case "web_fetch": {
      const url = textField(input, "url")
      return url === undefined ? null : pageOf(url)
    }
    case "agent":
      return textField(input, "description") ?? fallbackSummary()
    case "artifact": {
      const title = toolArgument(input, "title")
      return typeof title === "string" ? title : null
    }
    default:
      return fallbackSummary()
  }
}

export function activityOf(call: ToolCall, fallbackSummary: () => string): Activity {
  const skills = skillsUsed(call)
  if (skills !== null) return { category: "skill", target: skills.join(", ") }
  const server = mcpServer(call)
  if (server !== null && server !== "hinacode") {
    return { category: "mcp", target: fallbackSummary(), server }
  }
  const category: ActivityCategory = isPublishArtifactTool(call.name)
    ? "artifact"
    : isTodoTool(call.name)
      ? "plan"
      : spawnsSubagent(call)
        ? "agent"
        : (toolCategories.get(call.name) ?? "other")
  return { category, target: targetOf(category, call, fallbackSummary) }
}

function pathsTouched(call: ToolCall, target: string | null): Array<string> {
  const changes: unknown =
    typeof call.input === "object" && call.input !== null ? Reflect.get(call.input, "changes") : null
  const changedPaths = Array.isArray(changes) ? changes.flatMap((change) => textField(change, "path") ?? []) : []
  return changedPaths.length > 0 ? changedPaths : [target ?? call.callId]
}

const countsDistinctPaths = new Set<ActivityCategory>(["read", "write", "edit"])

export interface ActivityCount {
  readonly category: ActivityCategory
  readonly server: string
  readonly count: number
  readonly calls: number
}

export const MAX_SUMMARY_PHRASES = 4

export function countActivities(calls: ReadonlyArray<ToolCall>): Array<ActivityCount> {
  const buckets = new Map<
    string,
    { category: ActivityCategory; server: string; count: number; calls: number; paths: Set<string> }
  >()
  for (const call of calls) {
    const { category, target, server = "" } = activityOf(call, () => "")
    const key = `${category}/${server}`
    const bucket = buckets.get(key) ?? { category, server, count: 0, calls: 0, paths: new Set<string>() }
    buckets.set(key, bucket)
    bucket.calls += 1
    if (countsDistinctPaths.has(category)) {
      for (const path of pathsTouched(call, target)) bucket.paths.add(path)
      bucket.count = bucket.paths.size
    } else {
      bucket.count += skillsUsed(call)?.length ?? 1
    }
  }
  const result = [...buckets.values()].map(({ paths: _paths, ...bucket }) => bucket)
  // oxlint-disable-next-line unicorn/no-array-sort -- the phone runs this on Hermes, which has no `toSorted`; `map` made a fresh array.
  return result.sort(
    (a, b) =>
      summaryTier[a.category] - summaryTier[b.category] ||
      b.count - a.count ||
      ACTIVITY_CATEGORIES.indexOf(a.category) - ACTIVITY_CATEGORIES.indexOf(b.category),
  )
}

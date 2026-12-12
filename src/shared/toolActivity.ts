import { isPublishArtifactTool, toolArgument } from "./agent.ts"
import { TOOL_SUMMARY_KEYS } from "./compactTranscript.ts"
import { type MessagePart, rendersAsCard, spawnsSubagent } from "./domain.ts"
import { isTodoTool } from "./todos.ts"
import { unwrapShell } from "./toolNames.ts"

export type ToolCall = Extract<MessagePart, { type: "tool_call" }>
export type ReasoningPart = Extract<MessagePart, { type: "reasoning" }>
export type FileChangePart = Extract<MessagePart, { type: "file_change" }>

export type ActivityPart = ToolCall | ReasoningPart | FileChangePart

export interface IndexedMessagePart {
  readonly part: MessagePart
  readonly index: number
}

export interface IndexedActivityPart {
  readonly part: ActivityPart
  readonly index: number
}

export type TranscriptBlock =
  | { readonly type: "part"; readonly part: MessagePart; readonly index: number }
  | { readonly type: "activity"; readonly parts: ReadonlyArray<IndexedActivityPart>; readonly index: number }

export const isFoldableActivity = (part: MessagePart): part is ActivityPart =>
  part.type === "reasoning" ||
  part.type === "file_change" ||
  (part.type === "tool_call" && !spawnsSubagent(part) && !rendersAsCard(part))

const hasVisibleActivity = (run: ReadonlyArray<IndexedActivityPart>) =>
  run.some(({ part }) => part.type !== "reasoning" || part.text.trim() !== "")

export function groupActivities(
  parts: ReadonlyArray<IndexedMessagePart>,
  options: { readonly streaming?: boolean } = {},
): Array<TranscriptBlock> {
  const blocks: Array<TranscriptBlock> = []
  let run: Array<IndexedActivityPart> = []
  const flush = (trailing: boolean) => {
    if (run.length > 0 && ((trailing && options.streaming === true) || hasVisibleActivity(run))) {
      blocks.push({ type: "activity", parts: run, index: run[0]!.index })
    }
    run = []
  }
  for (const item of parts) {
    if (isFoldableActivity(item.part)) {
      run.push({ part: item.part, index: item.index })
      continue
    }
    if (item.part.type === "text" && item.part.text.trim() === "") continue
    flush(false)
    blocks.push({ type: "part", part: item.part, index: item.index })
  }
  flush(true)
  return blocks
}

export type ActiveActivityState =
  | { readonly kind: "done" }
  | { readonly kind: "running"; readonly call: ToolCall; readonly startedAt: string | undefined }
  | { readonly kind: "thinking"; readonly startedAt: string | undefined }
  | { readonly kind: "waiting" }

export function countUnfinished(parts: ReadonlyArray<ActivityPart>) {
  const errors = parts.filter((part) => part.type === "tool_call" && part.status === "error")
  const denied = errors.filter((part) => part.type === "tool_call" && part.denied).length
  return { failed: errors.length - denied, denied }
}

export function hasCollapsibleToolDetails(call: ToolCall): boolean {
  if (call.status === "error") return true
  const { category } = activityOf(call, () => "")
  return category !== "read" && category !== "edit"
}

export function isCollapsibleActivityGroup(parts: ReadonlyArray<ActivityPart>): boolean {
  if (parts.length !== 1) return true
  const only = parts[0]!
  if (only.type === "tool_call") return hasCollapsibleToolDetails(only)
  if (only.type === "file_change") return only.diff !== ""
  return true
}

export function activeActivityState(
  parts: ReadonlyArray<ActivityPart>,
  options: {
    readonly streaming: boolean
    readonly trailing: boolean
    readonly waitingOnUser?: boolean
    readonly fallbackStartedAt?: string
  },
): ActiveActivityState {
  if (options.waitingOnUser === true && options.streaming && options.trailing) return { kind: "waiting" }
  let running: ToolCall | undefined
  let earliestStart: string | undefined
  for (const part of parts) {
    if (part.type !== "tool_call") continue
    if (earliestStart === undefined && part.startedAt !== undefined) earliestStart = part.startedAt
    if (part.status === "running") running = part
  }
  if (running !== undefined) {
    return {
      kind: "running",
      call: running,
      startedAt: running.startedAt ?? earliestStart ?? options.fallbackStartedAt,
    }
  }
  if (options.streaming && options.trailing) {
    return { kind: "thinking", startedAt: earliestStart ?? options.fallbackStartedAt }
  }
  return { kind: "done" }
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

export function shortFileName(path: string): string | null {
  const trimmed = path.trim().replace(/[\\/]+$/, "")
  if (trimmed === "") return null
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"))
  const name = slash === -1 ? trimmed : trimmed.slice(slash + 1)
  return name === "" ? null : name
}

function realPathsTouched(call: ToolCall, target: string | null): Array<string> {
  const changes: unknown =
    typeof call.input === "object" && call.input !== null ? Reflect.get(call.input, "changes") : null
  const changedPaths = Array.isArray(changes) ? changes.flatMap((change) => textField(change, "path") ?? []) : []
  if (changedPaths.length > 0) return changedPaths
  return target !== null ? [target] : []
}

const countsDistinctPaths = new Set<ActivityCategory>(["read", "write", "edit"])

export interface ActivityCount {
  readonly category: ActivityCategory
  readonly server: string
  readonly count: number
  readonly calls: number
  readonly singleTarget: string | null
}

export const MAX_SUMMARY_PHRASES = 4

export function countActivities(parts: ReadonlyArray<ToolCall | FileChangePart>): Array<ActivityCount> {
  const buckets = new Map<
    string,
    {
      category: ActivityCategory
      server: string
      count: number
      calls: number
      paths: Set<string>
      realPaths: Set<string>
    }
  >()
  const bucketFor = (category: ActivityCategory, server: string) => {
    const key = `${category}/${server}`
    let bucket = buckets.get(key)
    if (bucket === undefined) {
      bucket = { category, server, count: 0, calls: 0, paths: new Set<string>(), realPaths: new Set<string>() }
      buckets.set(key, bucket)
    }
    return bucket
  }
  for (const part of parts) {
    if (part.type === "file_change") {
      const bucket = bucketFor("edit", "")
      bucket.calls += 1
      bucket.paths.add(part.path)
      bucket.realPaths.add(part.path)
      bucket.count = bucket.paths.size
      continue
    }
    if (part.status === "error") continue
    const { category, target, server = "" } = activityOf(part, () => "")
    const bucket = bucketFor(category, server)
    bucket.calls += 1
    if (countsDistinctPaths.has(category)) {
      const real = realPathsTouched(part, target)
      for (const path of real) bucket.realPaths.add(path)
      for (const path of real.length > 0 ? real : [part.callId]) bucket.paths.add(path)
      bucket.count = bucket.paths.size
    } else {
      bucket.count += skillsUsed(part)?.length ?? 1
    }
  }
  const result = [...buckets.values()].map(({ paths, realPaths, ...bucket }) => {
    const onlyPath = paths.size === 1 && realPaths.size === 1 ? [...realPaths][0] : undefined
    return { ...bucket, singleTarget: onlyPath === undefined ? null : shortFileName(onlyPath) }
  })
  // oxlint-disable-next-line unicorn/no-array-sort -- the phone runs this on Hermes, which has no `toSorted`; `map` made a fresh array.
  return result.sort(
    (a, b) =>
      summaryTier[a.category] - summaryTier[b.category] ||
      b.count - a.count ||
      ACTIVITY_CATEGORIES.indexOf(a.category) - ACTIVITY_CATEGORIES.indexOf(b.category),
  )
}

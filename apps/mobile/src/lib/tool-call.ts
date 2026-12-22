import { outputBlocks } from "@shared/agent.ts"
import { outputPreview, toolSummary } from "@shared/compactTranscript.ts"
import { type Todo, todosInCall } from "@shared/todos.ts"
import {
  type ActiveActivityState,
  type ActivityCategory,
  type ActivityPart,
  activityOf,
  countActivities,
  describeCommand,
  type FileChangePart,
  MAX_SUMMARY_PHRASES,
  shortFileName,
  skillsUsed,
  type ToolCall,
} from "@shared/toolActivity.ts"
import { ownToolName, unwrapShell } from "@shared/toolNames.ts"
import type { IconName } from "@/components/icon"
import { copy, copyPlural, formatConjunction, locale } from "@/lib/copy"

const ownTools = [
  "create_thread",
  "list_machines",
  "list_threads",
  "search_threads",
  "read_thread",
  "send_to_thread",
  "wait_for_thread",
  "stop_thread",
  "settle_thread",
  "list_terminals",
  "read_terminal",
  "link_pull_request",
  "list_thread_pull_requests",
  "unlink_pull_request",
  "watch_pull_request",
  "unwatch_pull_request",
  "review_changes",
  "request_secret",
  "linear_get_issue",
  "linear_search_issues",
  "linear_create_comment",
  "linear_update_issue_state",
  "publish_artifact",
  "publish_document",
  "publish_whiteboard",
  "comment_on_artifact",
  "document_chart_guide",
  "list_artifacts",
  "read_artifact",
  "read_artifact_data",
  "write_artifact_data",
  "run_agent",
  "wait_agent",
  "wait_call",
  "vm_screenshot",
  "vm_click",
  "vm_move",
  "vm_drag",
  "vm_scroll",
  "vm_type",
  "vm_key",
  "vm_exec",
  "vm_stop",
  "vm_pull_file",
  "vm_hand_over",
  "device_screenshot",
  "device_tap",
  "device_swipe",
  "device_type",
  "device_button",
  "device_launch",
  "device_open_url",
  "device_describe_ui",
  "device_install",
  "device_logs",
  "device_key",
  "device_keyboard",
  "device_clipboard",
  "device_create",
] as const

type OwnTool = (typeof ownTools)[number]

const ownToolSet = new Set<string>(ownTools)
const isOwnTool = (name: string): name is OwnTool => ownToolSet.has(name)

const OWN_SUMMARY_KEYS = ["title", "url", "query"] as const

function summarizeOwnInput(input: unknown): string {
  if (typeof input !== "object" || input === null) return ""
  for (const key of OWN_SUMMARY_KEYS) {
    const value: unknown = Reflect.get(input, key)
    if (typeof value === "string") return value
  }
  return Object.values(input).find((value): value is string => typeof value === "string") ?? ""
}

function summarizeMcpInput(input: unknown): string {
  const known = toolSummary(input)
  return known === null ? summarizeOwnInput(input) : known.line
}

const CLAUDE_MCP_TOOL = /^mcp__(.+?)__(.+)$/

const todoLabels = new Map<string, () => string>([
  ["TodoWrite", () => copy("tool_todos_update")],
  ["write_todos", () => copy("tool_todos_update")],
  ["update_plan", () => copy("tool_todos_update")],
  ["update_steps", () => copy("tool_todos_update")],
  ["TaskCreate", () => copy("tool_task_add")],
  ["TaskUpdate", () => copy("tool_task_update")],
])

function summarizeTodos(todos: ReadonlyArray<Todo>): string {
  if (todos.length === 1) return todos[0]?.text ?? ""
  const done = todos.filter((todo) => todo.status === "completed").length
  return copy("composer_todos_progress", { done: String(done), total: String(todos.length) })
}

export function describeToolCall(call: { readonly name: string; readonly input: unknown }) {
  const { input } = call
  const todoLabel = todoLabels.get(call.name)
  const todos = todoLabel === undefined ? null : todosInCall(call)
  if (todoLabel !== undefined && todos !== null) return { name: todoLabel(), summary: summarizeTodos(todos) }
  if (typeof input === "object" && input !== null && Reflect.get(input, "type") === "mcpToolCall") {
    const server = String(Reflect.get(input, "server"))
    const tool = String(Reflect.get(input, "tool"))
    const args: unknown = Reflect.get(input, "arguments")
    if (server === "hinacode" && isOwnTool(tool)) {
      return { name: copy(`tool_own_${tool}`), summary: summarizeOwnInput(args) }
    }
    return { name: `${server}/${tool}`, summary: summarizeMcpInput(args) }
  }
  const own = ownToolName(call.name)
  if (isOwnTool(own)) return { name: copy(`tool_own_${own}`), summary: summarizeOwnInput(input) }
  const mcp = CLAUDE_MCP_TOOL.exec(call.name)
  if (mcp !== null) return { name: `${mcp[1]}/${mcp[2]}`, summary: summarizeMcpInput(input) }
  const summary = toolSummary(input)?.line ?? ""
  return {
    name: call.name,
    summary: call.name === "Bash" ? unwrapShell(summary) : summary,
  }
}

interface ActivityMessages {
  readonly summary: (bucket: { readonly count: number; readonly server: string }) => string
  readonly running: (detail: { readonly server: string; readonly tool: string }) => string
  readonly verb: { readonly running: () => string; readonly done: () => string } | null
}

const activities = {
  command: {
    summary: ({ count }) => copyPlural("tool_kind_command", count),
    running: () => copy("activity_running_command"),
    verb: { running: () => copy("tool_verb_command_running"), done: () => copy("tool_verb_command_done") },
  },
  read: {
    summary: ({ count }) => copyPlural("tool_kind_read", count),
    running: () => copy("activity_running_read"),
    verb: { running: () => copy("tool_verb_read_running"), done: () => copy("tool_verb_read_done") },
  },
  write: {
    summary: ({ count }) => copyPlural("tool_kind_write", count),
    running: () => copy("activity_running_write"),
    verb: { running: () => copy("tool_verb_write_running"), done: () => copy("tool_verb_write_done") },
  },
  edit: {
    summary: ({ count }) => copyPlural("tool_kind_edit", count),
    running: () => copy("activity_running_edit"),
    verb: { running: () => copy("tool_verb_edit_running"), done: () => copy("tool_verb_edit_done") },
  },
  search: {
    summary: ({ count }) => copyPlural("tool_kind_search", count),
    running: () => copy("activity_running_search"),
    verb: { running: () => copy("tool_verb_search_running"), done: () => copy("tool_verb_search_done") },
  },
  web_search: {
    summary: ({ count }) => copyPlural("tool_kind_web_search", count),
    running: () => copy("activity_running_web_search"),
    verb: { running: () => copy("tool_verb_web_search_running"), done: () => copy("tool_verb_web_search_done") },
  },
  web_fetch: {
    summary: ({ count }) => copyPlural("tool_kind_web_fetch", count),
    running: () => copy("activity_running_web_fetch"),
    verb: { running: () => copy("tool_verb_web_fetch_running"), done: () => copy("tool_verb_web_fetch_done") },
  },
  agent: {
    summary: ({ count }) => copyPlural("tool_kind_agent", count),
    running: () => copy("activity_running_agent"),
    verb: { running: () => copy("tool_verb_agent"), done: () => copy("tool_verb_agent") },
  },
  skill: {
    summary: ({ count }) => copyPlural("tool_kind_skill", count),
    running: () => copy("activity_running_skill"),
    verb: null,
  },
  plan: {
    summary: () => copy("tool_kind_plan"),
    running: () => copy("activity_running_plan"),
    verb: { running: () => copy("tool_verb_plan_running"), done: () => copy("tool_verb_plan_done") },
  },
  tool_search: {
    summary: () => copy("tool_kind_tool_search"),
    running: () => copy("activity_running_tool_search"),
    verb: { running: () => copy("tool_verb_tool_search_running"), done: () => copy("tool_verb_tool_search_done") },
  },
  artifact: {
    summary: ({ count }) => copyPlural("tool_kind_artifact", count),
    running: () => copy("activity_running_artifact"),
    verb: { running: () => copy("tool_verb_artifact_running"), done: () => copy("tool_verb_artifact_done") },
  },
  mcp: {
    summary: ({ server }) => copy("tool_kind_mcp", { server }),
    running: ({ server }) => copy("activity_running_mcp", { server }),
    verb: null,
  },
  other: {
    summary: ({ count }) => copyPlural("tool_kind_other", count),
    running: ({ tool }) => copy("activity_running_other", { tool }),
    verb: null,
  },
} satisfies Record<ActivityCategory, ActivityMessages>

export interface ActivitySummaryPhrase {
  readonly prefix: string
  readonly target?: string
}

const capitalizeFirst = (text: string) =>
  text === "" ? "" : text.charAt(0).toLocaleUpperCase(locale) + text.slice(1)

const lowercaseFirst = (text: string) =>
  text === "" ? "" : text.charAt(0).toLocaleLowerCase(locale) + text.slice(1)

export function summarizeActivityPhrases(parts: ReadonlyArray<ActivityPart>): Array<ActivitySummaryPhrase> {
  const actions = parts.filter((part): part is ToolCall | FileChangePart => part.type !== "reasoning")
  if (actions.length === 0) return [{ prefix: copy("activity_thought") }]
  const buckets = countActivities(actions)
  const shown = buckets.length > MAX_SUMMARY_PHRASES ? buckets.slice(0, MAX_SUMMARY_PHRASES - 1) : buckets
  const hiddenCalls = buckets.slice(shown.length).reduce((sum, bucket) => sum + bucket.calls, 0)
  const phrases: Array<ActivitySummaryPhrase> = shown.map((bucket, index) => {
    const entry = activities[bucket.category]
    if (bucket.singleTarget !== null && entry.verb !== null) {
      const doneVerb = entry.verb.done()
      const prefix = index === 0 ? capitalizeFirst(doneVerb) : lowercaseFirst(doneVerb)
      return { prefix, target: bucket.singleTarget }
    }
    const summary = entry.summary(bucket)
    return { prefix: index === 0 ? capitalizeFirst(summary) : summary }
  })
  if (hiddenCalls > 0) phrases.push({ prefix: copyPlural("tool_kind_more", hiddenCalls) })
  return phrases
}

export function formatActivityPhrase(phrase: ActivitySummaryPhrase): string {
  return phrase.target === undefined ? phrase.prefix : `${phrase.prefix} ${phrase.target}`
}

export function summarizeActivities(parts: ReadonlyArray<ActivityPart>): string {
  return summarizeActivityPhrases(parts).map(formatActivityPhrase).join(", ")
}

const namedFileCategories = new Set<ActivityCategory>(["read", "write", "edit"])

export function runningActivityLabel(
  state: Exclude<ActiveActivityState, { kind: "done" }>,
): ActivitySummaryPhrase {
  if (state.kind === "thinking") return { prefix: copy("activity_thinking") }
  if (state.kind === "waiting") return { prefix: copy("activity_waiting") }
  const { category, target, server = "" } = activityOf(state.call, () => describeToolCall(state.call).summary)
  const entry = activities[category]
  if (namedFileCategories.has(category) && target !== null && entry.verb !== null) {
    const file = shortFileName(target)
    if (file !== null) return { prefix: entry.verb.running(), target: file }
  }
  return { prefix: entry.running({ server, tool: describeToolCall(state.call).name }) }
}

export function formatActivityDuration(ms: number): string | null {
  const totalSeconds = Number.isFinite(ms) ? Math.floor(ms / 1000) : 0
  if (totalSeconds < 1) return null
  if (totalSeconds < 60) return copy("activity_duration_seconds", { seconds: String(totalSeconds) })
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return copy("activity_duration_hours", { hours: String(hours), minutes: String(minutes) })
  return copy("activity_duration_minutes", { minutes: String(minutes), seconds: String(seconds) })
}

export interface ToolRowLabel {
  readonly verb: string
  readonly target: string
  readonly code: boolean
  readonly failure: string | null
  readonly denied: string | null
}

function skillUseText(skills: ReadonlyArray<string>): string {
  const names = skills.map((skill) => `"${skill.slice(skill.indexOf(":") + 1)}"`)
  return copyPlural("tool_skill_used", skills.length, { skills: formatConjunction(names, locale) })
}

export function toolRowLabel(call: ToolCall): ToolRowLabel {
  const tense = call.status === "running" ? "running" : "done"
  const outcome = {
    failure: call.status === "error" && !call.denied ? copy("tool_status_error") : null,
    denied: call.denied ? copy("tool_status_denied") : null,
  }
  const skills = skillsUsed(call)
  if (skills !== null) return { verb: skillUseText(skills), target: "", code: false, ...outcome }
  const { category, target } = activityOf(call, () => describeToolCall(call).summary)
  if (category === "command") {
    const command = describeToolCall(call).summary
    const description = describeCommand(call, command)
    const verb = description === command ? activities.command.verb[tense]() : description
    return { verb, target: command, code: true, ...outcome }
  }
  const verb = activities[category].verb
  if (verb === null) {
    const { name, summary } = describeToolCall(call)
    return { verb: name, target: summary, code: false, ...outcome }
  }
  return { verb: verb[tense](), target: target ?? "", code: category === "search", ...outcome }
}

const toolIcons: Record<string, IconName> = {
  Bash: "Terminal",
  Read: "FileText",
  Edit: "Pencil",
  MultiEdit: "Pencil",
  Write: "Pencil",
  NotebookEdit: "Pencil",
  Glob: "Search",
  Grep: "Search",
  WebFetch: "Globe",
  WebSearch: "Globe",
  TodoWrite: "CheckCircle",
  write_todos: "CheckCircle",
  update_plan: "CheckCircle",
  update_steps: "CheckCircle",
  TaskCreate: "CheckCircle",
  TaskUpdate: "CheckCircle",
  link_pull_request: "RiGitPullRequestLine",
  list_thread_pull_requests: "RiGitPullRequestLine",
  unlink_pull_request: "RiGitPullRequestLine",
  watch_pull_request: "RiGitPullRequestLine",
  unwatch_pull_request: "RiGitPullRequestLine",
  publish_artifact: "Layout",
  publish_whiteboard: "Layout",
  list_artifacts: "Layout",
  read_artifact: "Layout",
  read_artifact_data: "Layout",
  write_artifact_data: "Layout",
  publish_document: "FileText",
}

export const toolIcon = (name: string): IconName => toolIcons[ownToolName(name)] ?? "Tools"

export const toolIconForCall = (call: ToolCall): IconName =>
  skillsUsed(call) === null ? toolIcon(call.name) : "Skill"

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined

// oxlint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g

function outputText(output: unknown): string {
  if (output === undefined || output === null) return ""
  if (typeof output === "string") return output
  const content = outputBlocks(output)
  if (!Array.isArray(content)) return JSON.stringify(output, null, 2)
  return content
    .map((block: unknown) => {
      if (field(block, "type") === "image") return copy("mobile_chat_tool_output_image")
      const text = field(block, "text")
      return typeof text === "string" ? text : JSON.stringify(block)
    })
    .join("\n")
}

export function shownOutput(output: unknown): { readonly text: string; readonly truncated: boolean } {
  const text = outputText(output).replace(ANSI_ESCAPE, "").replace(/\s+$/, "")
  const preview = outputPreview(text)
  return preview === undefined ? { text, truncated: false } : { text: preview.output, truncated: true }
}

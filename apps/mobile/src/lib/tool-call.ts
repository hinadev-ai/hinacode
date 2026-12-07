import type { IndexedMessagePart } from "@shared/activityFold.ts"
import { outputBlocks } from "@shared/agent.ts"
import { outputPreview, toolSummary } from "@shared/compactTranscript.ts"
import { type Todo, todosInCall } from "@shared/todos.ts"
import {
  type ActivityCategory,
  activityOf,
  countActivities,
  describeCommand,
  MAX_SUMMARY_PHRASES,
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
  readonly verb: { readonly running: () => string; readonly done: () => string } | null
}

const activities = {
  command: {
    summary: ({ count }) => copyPlural("tool_kind_command", count),
    verb: { running: () => copy("tool_verb_command_running"), done: () => copy("tool_verb_command_done") },
  },
  read: {
    summary: ({ count }) => copyPlural("tool_kind_read", count),
    verb: { running: () => copy("tool_verb_read_running"), done: () => copy("tool_verb_read_done") },
  },
  write: {
    summary: ({ count }) => copyPlural("tool_kind_write", count),
    verb: { running: () => copy("tool_verb_write_running"), done: () => copy("tool_verb_write_done") },
  },
  edit: {
    summary: ({ count }) => copyPlural("tool_kind_edit", count),
    verb: { running: () => copy("tool_verb_edit_running"), done: () => copy("tool_verb_edit_done") },
  },
  search: {
    summary: ({ count }) => copyPlural("tool_kind_search", count),
    verb: { running: () => copy("tool_verb_search_running"), done: () => copy("tool_verb_search_done") },
  },
  web_search: {
    summary: ({ count }) => copyPlural("tool_kind_web_search", count),
    verb: { running: () => copy("tool_verb_web_search_running"), done: () => copy("tool_verb_web_search_done") },
  },
  web_fetch: {
    summary: ({ count }) => copyPlural("tool_kind_web_fetch", count),
    verb: { running: () => copy("tool_verb_web_fetch_running"), done: () => copy("tool_verb_web_fetch_done") },
  },
  agent: {
    summary: ({ count }) => copyPlural("tool_kind_agent", count),
    verb: { running: () => copy("tool_verb_agent"), done: () => copy("tool_verb_agent") },
  },
  skill: {
    summary: ({ count }) => copyPlural("tool_kind_skill", count),
    verb: null,
  },
  plan: {
    summary: () => copy("tool_kind_plan"),
    verb: { running: () => copy("tool_verb_plan_running"), done: () => copy("tool_verb_plan_done") },
  },
  tool_search: {
    summary: () => copy("tool_kind_tool_search"),
    verb: { running: () => copy("tool_verb_tool_search_running"), done: () => copy("tool_verb_tool_search_done") },
  },
  artifact: {
    summary: ({ count }) => copyPlural("tool_kind_artifact", count),
    verb: { running: () => copy("tool_verb_artifact_running"), done: () => copy("tool_verb_artifact_done") },
  },
  mcp: {
    summary: ({ server }) => copy("tool_kind_mcp", { server }),
    verb: null,
  },
  other: {
    summary: ({ count }) => copyPlural("tool_kind_other", count),
    verb: null,
  },
} satisfies Record<ActivityCategory, ActivityMessages>

export function summarizeActivities(calls: ReadonlyArray<ToolCall>): string {
  const buckets = countActivities(calls)
  const shown = buckets.length > MAX_SUMMARY_PHRASES ? buckets.slice(0, MAX_SUMMARY_PHRASES - 1) : buckets
  const hiddenCalls = buckets.slice(shown.length).reduce((sum, bucket) => sum + bucket.calls, 0)
  const phrases = shown.map((bucket) => activities[bucket.category].summary(bucket))
  if (hiddenCalls > 0) phrases.push(copyPlural("tool_kind_more", hiddenCalls))
  const summary = formatConjunction(phrases, locale)
  return summary.charAt(0).toLocaleUpperCase(locale) + summary.slice(1)
}

export interface ToolRowLabel {
  readonly verb: string
  readonly target: string
  readonly code: boolean
  readonly failure: string | null
}

function skillUseText(skills: ReadonlyArray<string>): string {
  const names = skills.map((skill) => `"${skill.slice(skill.indexOf(":") + 1)}"`)
  return copyPlural("tool_skill_used", skills.length, { skills: formatConjunction(names, locale) })
}

export function toolRowLabel(call: ToolCall): ToolRowLabel {
  const tense = call.status === "running" ? "running" : "done"
  const failure = call.status === "error" ? copy("tool_status_error") : null
  const skills = skillsUsed(call)
  if (skills !== null) return { verb: skillUseText(skills), target: "", code: false, failure }
  const { category, target } = activityOf(call, () => describeToolCall(call).summary)
  if (category === "command") {
    const command = describeToolCall(call).summary
    const description = describeCommand(call, command)
    const verb = description === command ? activities.command.verb[tense]() : description
    return { verb, target: command, code: true, failure }
  }
  const verb = activities[category].verb
  if (verb === null) {
    const { name, summary } = describeToolCall(call)
    return { verb: name, target: summary, code: false, failure }
  }
  return { verb: verb[tense](), target: target ?? "", code: category === "search", failure }
}

export interface LatestActivity {
  readonly lead: string
  readonly detail: string
  readonly code: boolean
}

const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? ""

export function latestActivity(parts: ReadonlyArray<IndexedMessagePart>): LatestActivity | undefined {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]!.part
    switch (part.type) {
      case "tool_call": {
        const label = toolRowLabel(part)
        return { lead: label.verb, detail: firstLine(label.target), code: label.code }
      }
      case "reasoning":
        return { lead: "", detail: copy("mobile_chat_thinking"), code: false }
      case "file_change":
        return { lead: "", detail: part.path, code: false }
      case "text": {
        const detail = firstLine(part.text)
        if (detail !== "") return { lead: "", detail, code: false }
        break
      }
      default:
        break
    }
  }
  return undefined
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

import { Schema } from "effect"
import { type AgentCommand, outputBlocks } from "../../shared/agent.ts"
import { TOOL_SUMMARY_KEYS, toolSummary } from "../../shared/compactTranscript.ts"
import { Attachment } from "../../shared/domain.ts"
import { type Todo, todosInCall } from "../../shared/todos.ts"
import {
  type ActiveActivityState,
  activeActivityState,
  type Activity,
  type ActivityCategory,
  type ActivityCount,
  type ActivityPart,
  activityOf as sharedActivityOf,
  countActivities,
  countUnfinished,
  describeCommand as sharedDescribeCommand,
  type FileChangePart,
  groupActivities,
  hasCollapsibleToolDetails,
  type IndexedActivityPart,
  isCollapsibleActivityGroup,
  MAX_SUMMARY_PHRASES,
  shortFileName,
  skillsUsed,
  type ToolCall,
  type TranscriptBlock,
} from "../../shared/toolActivity.ts"
import { ownToolName, unwrapShell } from "../../shared/toolNames.ts"
import { m } from "../paraglide/messages.js"
import { getLocale } from "../paraglide/runtime.js"

export {
  activeActivityState,
  countActivities,
  countUnfinished,
  groupActivities,
  hasCollapsibleToolDetails,
  isCollapsibleActivityGroup,
  skillsUsed,
  type ActiveActivityState,
  type Activity,
  type ActivityCategory,
  type ActivityCount,
  type ActivityPart,
  type FileChangePart,
  type IndexedActivityPart,
  type TranscriptBlock,
}

function summarizeInput(input: unknown): string {
  if (typeof input !== "object" || input === null) return ""
  for (const key of TOOL_SUMMARY_KEYS) {
    const value: unknown = Reflect.get(input, key)
    if (typeof value === "string") return value
  }
  return JSON.stringify(input)
}

const ownToolLabels = new Map<string, () => string>([
  ["create_thread", m.tool_own_create_thread],
  ["list_machines", m.tool_own_list_machines],
  ["send_files", m.tool_own_send_files],
  ["share_file", m.tool_own_share_file],
  ["list_threads", m.tool_own_list_threads],
  ["list_projects", m.tool_own_list_projects],
  ["create_project", m.tool_own_create_project],
  ["add_project_folders", m.tool_own_add_project_folders],
  ["send_to_project", m.tool_own_send_to_project],
  ["read_project_note", m.tool_own_read_project_note],
  ["write_project_note", m.tool_own_write_project_note],
  ["list_routines", m.tool_own_list_routines],
  ["save_routine", m.tool_own_save_routine],
  ["run_routine", m.tool_own_run_routine],
  ["delete_routine", m.tool_own_delete_routine],
  ["search_threads", m.tool_own_search_threads],
  ["read_thread", m.tool_own_read_thread],
  ["send_to_thread", m.tool_own_send_to_thread],
  ["wait_for_thread", m.tool_own_wait_for_thread],
  ["stop_thread", m.tool_own_stop_thread],
  ["manage_thread", m.tool_own_manage_thread],
  ["respond_to_thread", m.tool_own_respond_to_thread],
  ["list_accounts", m.tool_own_list_accounts],
  ["open_thread", m.tool_own_open_thread],
  ["settle_thread", m.tool_own_settle_thread],
  ["list_terminals", m.tool_own_list_terminals],
  ["read_terminal", m.tool_own_read_terminal],
  ["link_pull_request", m.tool_own_link_pull_request],
  ["list_thread_pull_requests", m.tool_own_list_thread_pull_requests],
  ["unlink_pull_request", m.tool_own_unlink_pull_request],
  ["watch_pull_request", m.tool_own_watch_pull_request],
  ["unwatch_pull_request", m.tool_own_unwatch_pull_request],
  ["review_changes", m.tool_own_review_changes],
  ["request_secret", m.tool_own_request_secret],
  ["linear_get_issue", m.tool_own_linear_get_issue],
  ["linear_search_issues", m.tool_own_linear_search_issues],
  ["linear_create_comment", m.tool_own_linear_create_comment],
  ["linear_update_issue_state", m.tool_own_linear_update_issue_state],
  ["publish_artifact", m.tool_own_publish_artifact],
  ["publish_document", m.tool_own_publish_document],
  ["publish_whiteboard", m.tool_own_publish_whiteboard],
  ["publish_sheet", m.tool_own_publish_sheet],
  ["comment_on_artifact", m.tool_own_comment_on_artifact],
  ["document_chart_guide", m.tool_own_document_chart_guide],
  ["list_artifacts", m.tool_own_list_artifacts],
  ["read_artifact", m.tool_own_read_artifact],
  ["read_artifact_data", m.tool_own_read_artifact_data],
  ["write_artifact_data", m.tool_own_write_artifact_data],
  ["run_agent", m.tool_own_run_agent],
  ["wait_agent", m.tool_own_wait_agent],
  ["wait_call", m.tool_own_wait_call],
  ["vm_screenshot", m.tool_own_vm_screenshot],
  ["vm_click", m.tool_own_vm_click],
  ["vm_move", m.tool_own_vm_move],
  ["vm_drag", m.tool_own_vm_drag],
  ["vm_scroll", m.tool_own_vm_scroll],
  ["vm_type", m.tool_own_vm_type],
  ["vm_key", m.tool_own_vm_key],
  ["vm_exec", m.tool_own_vm_exec],
  ["vm_stop", m.tool_own_vm_stop],
  ["vm_pull_file", m.tool_own_vm_pull_file],
  ["vm_hand_over", m.tool_own_vm_hand_over],
  ["device_screenshot", m.tool_own_device_screenshot],
  ["device_tap", m.tool_own_device_tap],
  ["device_swipe", m.tool_own_device_swipe],
  ["device_type", m.tool_own_device_type],
  ["device_button", m.tool_own_device_button],
  ["device_launch", m.tool_own_device_launch],
  ["device_open_url", m.tool_own_device_open_url],
  ["device_describe_ui", m.tool_own_device_describe_ui],
  ["device_install", m.tool_own_device_install],
  ["device_logs", m.tool_own_device_logs],
  ["device_key", m.tool_own_device_key],
  ["device_keyboard", m.tool_own_device_keyboard],
  ["device_clipboard", m.tool_own_device_clipboard],
  ["device_create", m.tool_own_device_create],
])

const OWN_SUMMARY_KEYS = ["title", "url", "query"]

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
  return known === null ? summarizeOwnInput(input) || summarizeInput(input) : known.line
}

const CLAUDE_MCP_TOOL = /^mcp__(.+?)__(.+)$/

const todoLabels = new Map<string, () => string>([
  ["TodoWrite", m.tool_todos_update],
  ["write_todos", m.tool_todos_update],
  ["update_plan", m.tool_todos_update],
  ["update_steps", m.tool_todos_update],
  ["TaskCreate", m.tool_task_add],
  ["TaskUpdate", m.tool_task_update],
])

function summarizeTodos(todos: ReadonlyArray<Todo>): string {
  if (todos.length === 1) return todos[0]?.text ?? ""
  const done = todos.filter((todo) => todo.status === "completed").length
  return m.composer_todos_progress({ done: String(done), total: String(todos.length) })
}

export function describeToolCall(part: { readonly name: string; readonly input: unknown }): {
  name: string
  summary: string
} {
  const { input } = part
  const todoLabel = todoLabels.get(part.name)
  const todos = todoLabel === undefined ? null : todosInCall(part)
  if (todoLabel !== undefined && todos !== null) return { name: todoLabel(), summary: summarizeTodos(todos) }
  if (typeof input === "object" && input !== null && Reflect.get(input, "type") === "mcpToolCall") {
    const server = String(Reflect.get(input, "server"))
    const tool = String(Reflect.get(input, "tool"))
    const args: unknown = Reflect.get(input, "arguments")
    const label = server === "hinacode" ? ownToolLabels.get(tool) : undefined
    return label === undefined
      ? { name: `${server}/${tool}`, summary: summarizeMcpInput(args) }
      : { name: label(), summary: summarizeOwnInput(args) }
  }
  const label = ownToolLabels.get(ownToolName(part.name))
  if (label !== undefined) return { name: label(), summary: summarizeOwnInput(input) }
  const mcp = CLAUDE_MCP_TOOL.exec(part.name)
  if (mcp !== null) return { name: `${mcp[1]}/${mcp[2]}`, summary: summarizeMcpInput(input) }
  const summary = summarizeInput(input)
  return { name: part.name, summary: part.name === "Bash" ? unwrapShell(summary) : summary }
}

const isAttachment = Schema.is(Attachment)

export function toolOutputImages(output: unknown): Array<Attachment> {
  const content = outputBlocks(output)
  if (!Array.isArray(content)) return []
  return content.flatMap((block: unknown) => {
    const attachment: unknown = typeof block === "object" && block !== null ? Reflect.get(block, "attachment") : null
    return isAttachment(attachment) ? [attachment] : []
  })
}

export type SkillLabels = ReadonlyMap<string, string>

export const skillLabelsOf = (commands: ReadonlyArray<AgentCommand>): SkillLabels =>
  new Map(commands.map((command) => [command.name, command.label ?? command.name]))

const conjunctionFormats = new Map<string, Intl.ListFormat>()

export function conjunctionFormat(locale: string) {
  const cached = conjunctionFormats.get(locale)
  if (cached) return cached
  const format = new Intl.ListFormat(locale, { type: "conjunction" })
  conjunctionFormats.set(locale, format)
  return format
}

function skillUseText(skills: ReadonlyArray<string>, labels: SkillLabels): string {
  const names = skills.map((skill) => `"${labels.get(skill) ?? skill.slice(skill.indexOf(":") + 1)}"`)
  return m.tool_skill_used({ count: skills.length, skills: conjunctionFormat(getLocale()).format(names) })
}

interface ActivityMessages {
  readonly summary: (bucket: { readonly count: number; readonly server: string }) => string
  readonly running: (detail: { readonly server: string; readonly tool: string }) => string
  readonly verb: { readonly running: () => string; readonly done: () => string } | null
}

const activities = {
  command: {
    summary: m.tool_kind_command,
    running: m.activity_running_command,
    verb: { running: m.tool_verb_command_running, done: m.tool_verb_command_done },
  },
  read: {
    summary: m.tool_kind_read,
    running: m.activity_running_read,
    verb: { running: m.tool_verb_read_running, done: m.tool_verb_read_done },
  },
  write: {
    summary: m.tool_kind_write,
    running: m.activity_running_write,
    verb: { running: m.tool_verb_write_running, done: m.tool_verb_write_done },
  },
  edit: {
    summary: m.tool_kind_edit,
    running: m.activity_running_edit,
    verb: { running: m.tool_verb_edit_running, done: m.tool_verb_edit_done },
  },
  search: {
    summary: m.tool_kind_search,
    running: m.activity_running_search,
    verb: { running: m.tool_verb_search_running, done: m.tool_verb_search_done },
  },
  web_search: {
    summary: m.tool_kind_web_search,
    running: m.activity_running_web_search,
    verb: { running: m.tool_verb_web_search_running, done: m.tool_verb_web_search_done },
  },
  web_fetch: {
    summary: m.tool_kind_web_fetch,
    running: m.activity_running_web_fetch,
    verb: { running: m.tool_verb_web_fetch_running, done: m.tool_verb_web_fetch_done },
  },
  agent: {
    summary: m.tool_kind_agent,
    running: m.activity_running_agent,
    verb: { running: m.tool_verb_agent, done: m.tool_verb_agent },
  },
  skill: { summary: m.tool_kind_skill, running: m.activity_running_skill, verb: null },
  plan: {
    summary: m.tool_kind_plan,
    running: m.activity_running_plan,
    verb: { running: m.tool_verb_plan_running, done: m.tool_verb_plan_done },
  },
  tool_search: {
    summary: m.tool_kind_tool_search,
    running: m.activity_running_tool_search,
    verb: { running: m.tool_verb_tool_search_running, done: m.tool_verb_tool_search_done },
  },
  artifact: {
    summary: m.tool_kind_artifact,
    running: m.activity_running_artifact,
    verb: { running: m.tool_verb_artifact_running, done: m.tool_verb_artifact_done },
  },
  mcp: { summary: m.tool_kind_mcp, running: ({ server }) => m.activity_running_mcp({ server }), verb: null },
  other: { summary: m.tool_kind_other, running: ({ tool }) => m.activity_running_other({ tool }), verb: null },
} satisfies Record<ActivityCategory, ActivityMessages>

export function activityOf(call: ToolCall): Activity {
  return sharedActivityOf(call, () => describeToolCall(call).summary)
}

export interface ActivitySummaryPhrase {
  readonly prefix: string
  readonly target?: string
}

const capitalizeFirst = (text: string, locale: string) =>
  text === "" ? "" : text.charAt(0).toLocaleUpperCase(locale) + text.slice(1)

const lowercaseFirst = (text: string, locale: string) =>
  text === "" ? "" : text.charAt(0).toLocaleLowerCase(locale) + text.slice(1)

export function summarizeActivityPhrases(parts: ReadonlyArray<ActivityPart>): Array<ActivitySummaryPhrase> {
  const actions = parts.filter((part): part is ToolCall | FileChangePart => part.type !== "reasoning")
  if (actions.length === 0) return [{ prefix: m.activity_thought() }]
  const buckets = countActivities(actions)
  const shown = buckets.length > MAX_SUMMARY_PHRASES ? buckets.slice(0, MAX_SUMMARY_PHRASES - 1) : buckets
  const hiddenCalls = buckets.slice(shown.length).reduce((sum, bucket) => sum + bucket.calls, 0)
  const locale = getLocale()
  const phrases: Array<ActivitySummaryPhrase> = shown.map((bucket, index) => {
    const entry = activities[bucket.category]
    if (bucket.singleTarget !== null && entry.verb !== null) {
      const doneVerb = entry.verb.done()
      const prefix = index === 0 ? capitalizeFirst(doneVerb, locale) : lowercaseFirst(doneVerb, locale)
      return { prefix, target: bucket.singleTarget }
    }
    const summary = entry.summary(bucket)
    return { prefix: index === 0 ? capitalizeFirst(summary, locale) : summary }
  })
  if (hiddenCalls > 0) phrases.push({ prefix: m.tool_kind_more({ count: hiddenCalls }) })
  return phrases
}

export function formatActivityPhrase(phrase: ActivitySummaryPhrase): string {
  return phrase.target === undefined ? phrase.prefix : `${phrase.prefix} ${phrase.target}`
}

export function summarizeActivities(parts: ReadonlyArray<ActivityPart>): string {
  return summarizeActivityPhrases(parts).map(formatActivityPhrase).join(", ")
}

const namedFileCategories = new Set<ActivityCategory>(["read", "write", "edit"])

export function runningActivityLabel(state: Exclude<ActiveActivityState, { kind: "done" }>): ActivitySummaryPhrase {
  if (state.kind === "thinking") return { prefix: m.activity_thinking() }
  if (state.kind === "waiting") return { prefix: m.activity_waiting() }
  const { category, target, server = "" } = activityOf(state.call)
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
  if (totalSeconds < 60) return m.activity_duration_seconds({ seconds: totalSeconds })
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return m.activity_duration_hours({ hours, minutes })
  return m.activity_duration_minutes({ minutes, seconds })
}

export interface ToolRowLabel {
  readonly verb: string
  readonly target: string
  readonly code: boolean
  readonly failure: string | null
  readonly denied: string | null
}

export function toolRowLabel(call: ToolCall, skillLabels: SkillLabels): ToolRowLabel {
  const tense = call.status === "running" ? "running" : "done"
  const outcome = {
    failure: call.status === "error" && !call.denied ? m.tool_status_error() : null,
    denied: call.denied ? m.tool_status_denied() : null,
  }
  const skills = skillsUsed(call)
  if (skills !== null) return { verb: skillUseText(skills, skillLabels), target: "", code: false, ...outcome }
  const { category, target } = activityOf(call)
  if (category === "command") {
    const command = describeToolCall(call).summary
    const description = describeCommand(call)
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

export function describeCommand(call: ToolCall): string {
  return sharedDescribeCommand(call, describeToolCall(call).summary)
}

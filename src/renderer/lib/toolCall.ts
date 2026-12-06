import { Schema } from "effect"
import { type AgentCommand, isPublishArtifactTool, outputBlocks, toolArgument } from "../../shared/agent.ts"
import { TOOL_SUMMARY_KEYS, toolSummary } from "../../shared/compactTranscript.ts"
import { Attachment, type MessagePart, rendersAsCard, spawnsSubagent } from "../../shared/domain.ts"
import { isTodoTool, type Todo, todosInCall } from "../../shared/todos.ts"
import { ownToolName, unwrapShell } from "../../shared/toolNames.ts"
import { m } from "../paraglide/messages.js"
import { getLocale } from "../paraglide/runtime.js"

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
  ["list_threads", m.tool_own_list_threads],
  ["search_threads", m.tool_own_search_threads],
  ["read_thread", m.tool_own_read_thread],
  ["send_to_thread", m.tool_own_send_to_thread],
  ["wait_for_thread", m.tool_own_wait_for_thread],
  ["stop_thread", m.tool_own_stop_thread],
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
  ["comment_on_artifact", m.tool_own_comment_on_artifact],
  ["document_chart_guide", m.tool_own_document_chart_guide],
  ["list_artifacts", m.tool_own_list_artifacts],
  ["read_artifact", m.tool_own_read_artifact],
  ["read_artifact_data", m.tool_own_read_artifact_data],
  ["write_artifact_data", m.tool_own_write_artifact_data],
  ["run_agent", m.tool_own_run_agent],
  ["wait_agent", m.tool_own_wait_agent],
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

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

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

const SKILL_FILE = /(?:^|\/)skills\/([^/]+)\/SKILL\.md$/
const READ_PROGRAMS = new Set(["cat", "head", "nl"])

const skillFromFile = (path: string) => SKILL_FILE.exec(path.replace(/^['"]|['"]$/g, ""))?.[1]

function skillsReadBy(command: string): Array<string> | null {
  const [program, ...rest] = command.trim().split(/\s+/)
  const paths = program === "sed" && rest[0] === "-n" ? rest.slice(2) : READ_PROGRAMS.has(program ?? "") ? rest : []
  const skills = paths.map(skillFromFile)
  return skills.length > 0 && skills.every((skill) => skill !== undefined) ? skills : null
}

const textField = (input: unknown, key: string) => {
  const value: unknown = typeof input === "object" && input !== null ? Reflect.get(input, key) : undefined
  return typeof value === "string" && value !== "" ? value : undefined
}

export function skillsUsed(call: ToolCall): Array<string> | null {
  const named =
    call.name === "Skill"
      ? textField(call.input, "skill")
      : call.name === "read_skill"
        ? textField(call.input, "name")
        : undefined
  if (named !== undefined) return [named]
  return call.name === "Bash" ? skillsReadBy(describeToolCall(call).summary) : null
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
  readonly verb: { readonly running: () => string; readonly done: () => string } | null
}

const activities = {
  command: {
    summary: m.tool_kind_command,
    verb: { running: m.tool_verb_command_running, done: m.tool_verb_command_done },
  },
  read: { summary: m.tool_kind_read, verb: { running: m.tool_verb_read_running, done: m.tool_verb_read_done } },
  write: { summary: m.tool_kind_write, verb: { running: m.tool_verb_write_running, done: m.tool_verb_write_done } },
  edit: { summary: m.tool_kind_edit, verb: { running: m.tool_verb_edit_running, done: m.tool_verb_edit_done } },
  search: { summary: m.tool_kind_search, verb: { running: m.tool_verb_search_running, done: m.tool_verb_search_done } },
  web_search: {
    summary: m.tool_kind_web_search,
    verb: { running: m.tool_verb_web_search_running, done: m.tool_verb_web_search_done },
  },
  web_fetch: {
    summary: m.tool_kind_web_fetch,
    verb: { running: m.tool_verb_web_fetch_running, done: m.tool_verb_web_fetch_done },
  },
  agent: { summary: m.tool_kind_agent, verb: { running: m.tool_verb_agent, done: m.tool_verb_agent } },
  skill: { summary: m.tool_kind_skill, verb: null },
  plan: { summary: m.tool_kind_plan, verb: { running: m.tool_verb_plan_running, done: m.tool_verb_plan_done } },
  tool_search: {
    summary: m.tool_kind_tool_search,
    verb: { running: m.tool_verb_tool_search_running, done: m.tool_verb_tool_search_done },
  },
  artifact: {
    summary: m.tool_kind_artifact,
    verb: { running: m.tool_verb_artifact_running, done: m.tool_verb_artifact_done },
  },
  mcp: { summary: m.tool_kind_mcp, verb: null },
  other: { summary: m.tool_kind_other, verb: null },
} satisfies Record<string, ActivityMessages>

export type ActivityCategory = keyof typeof activities

const activityOrder = Object.keys(activities) as Array<ActivityCategory>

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

export interface Activity {
  readonly category: ActivityCategory
  readonly target: string | null
  readonly server?: string
}

const MCP_TOOL_NAME = /^mcp__(.+?)__/

function mcpServer(call: ToolCall): string | null {
  if (textField(call.input, "type") === "mcpToolCall") return textField(call.input, "server") ?? null
  return MCP_TOOL_NAME.exec(call.name)?.[1] ?? null
}

function pageOf(url: string): string {
  if (!URL.canParse(url)) return url
  const { host, pathname } = new URL(url)
  return host + pathname.replace(/\/$/, "")
}

function targetOf(category: ActivityCategory, call: ToolCall): string | null {
  const { input } = call
  switch (category) {
    case "command":
      return describeCommand(call)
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
      return textField(input, "description") ?? describeToolCall(call).summary
    case "artifact": {
      const title = toolArgument(input, "title")
      return typeof title === "string" ? title : null
    }
    default:
      return describeToolCall(call).summary
  }
}

export function activityOf(call: ToolCall): Activity {
  const skills = skillsUsed(call)
  if (skills !== null) return { category: "skill", target: skills.join(", ") }
  const server = mcpServer(call)
  if (server !== null && server !== "hinacode") {
    return { category: "mcp", target: describeToolCall(call).summary, server }
  }
  const category: ActivityCategory = isPublishArtifactTool(call.name)
    ? "artifact"
    : isTodoTool(call.name)
      ? "plan"
      : spawnsSubagent(call)
        ? "agent"
        : (toolCategories.get(call.name) ?? "other")
  return { category, target: targetOf(category, call) }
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

export function countActivities(calls: ReadonlyArray<ToolCall>): Array<ActivityCount> {
  const buckets = new Map<
    string,
    { category: ActivityCategory; server: string; count: number; calls: number; paths: Set<string> }
  >()
  for (const call of calls) {
    const { category, target, server = "" } = activityOf(call)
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
  return [...buckets.values()]
    .map(({ paths: _paths, ...bucket }) => bucket)
    .toSorted(
      (a, b) =>
        summaryTier[a.category] - summaryTier[b.category] ||
        b.count - a.count ||
        activityOrder.indexOf(a.category) - activityOrder.indexOf(b.category),
    )
}

const MAX_SUMMARY_PHRASES = 4

export function summarizeActivities(calls: ReadonlyArray<ToolCall>): string {
  const buckets = countActivities(calls)
  const shown = buckets.length > MAX_SUMMARY_PHRASES ? buckets.slice(0, MAX_SUMMARY_PHRASES - 1) : buckets
  const hiddenCalls = buckets.slice(shown.length).reduce((sum, bucket) => sum + bucket.calls, 0)
  const phrases = shown.map((bucket) => activities[bucket.category].summary(bucket))
  if (hiddenCalls > 0) phrases.push(m.tool_kind_more({ count: hiddenCalls }))
  const locale = getLocale()
  const summary = conjunctionFormat(locale).format(phrases)
  return summary.charAt(0).toLocaleUpperCase(locale) + summary.slice(1)
}

export interface ToolRowLabel {
  readonly verb: string
  readonly target: string
  readonly code: boolean
  readonly failure: string | null
}

export function toolRowLabel(call: ToolCall, skillLabels: SkillLabels): ToolRowLabel {
  const tense = call.status === "running" ? "running" : "done"
  const failure = call.status === "error" ? m.tool_status_error() : null
  const skills = skillsUsed(call)
  if (skills !== null) return { verb: skillUseText(skills, skillLabels), target: "", code: false, failure }
  const { category, target } = activityOf(call)
  if (category === "command") {
    const command = describeToolCall(call).summary
    const description = describeCommand(call)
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

export function describeCommand(call: ToolCall): string {
  const description: unknown =
    typeof call.input === "object" && call.input !== null ? Reflect.get(call.input, "description") : undefined
  return typeof description === "string" && description !== "" ? description : describeToolCall(call).summary
}

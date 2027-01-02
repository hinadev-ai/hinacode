import en from "../../../../messages/en.json"
import ja from "../../../../messages/ja.json"
import zhCN from "../../../../messages/zh-CN.json"
import zhTW from "../../../../messages/zh-TW.json"
import { deviceLanguageTags } from "./device-locale"
import { type CatalogLocale, resolveCatalogLocale } from "./locale"

type Key = Extract<
  keyof typeof en,
  | `mobile_${string}`
  | `outbox_${string}`
  | `message_rewind_chat_${string}`
  | `message_rewind_description_${string}`
  | `pull_request_alert_${string}`
  | "error_branch_taken"
  | "error_worktree_unreachable"
  | "thread_works_in_existing_worktree"
  | "thread_worktree_ref_taken"
  | "message_rewind_failed"
  | "message_rewind_title"
  | `rewind_${string}`
  | `compaction_${string}`
  | `panel_setup_${string}`
  | `race_${string}`
  | `tool_own_${string}`
  | `tool_verb_${string}`
  | `tool_todos_${string}`
  | `tool_task_${string}`
  | `activity_${string}`
  | `access_${string}`
  | `vm_${string}`
  | `routines_${string}`
  | `usage_${string}`
  | `bot_event_${string}`
  | `project_threads_${"needs_you" | "review" | "working" | "finished" | "empty"}`
  | "bots_title"
  | "bot_dialog_title"
  | "bot_dialog_description"
  | "bot_folders_label"
  | "bot_submit"
  | "panel_tab_context"
  | `bot_${"name" | "purpose"}_${"label" | "placeholder"}`
  | `bot_${"instructions" | "memory" | "file"}_${string}`
  | `viewer_discard${"" | "_title" | "_body"}`
  | "bot_bar_running"
  | "project_threads_progress"
  | "thread_card_open"
  | `thread_line_${"starting" | "unavailable" | "waiting" | "failed" | "interrupted" | "limited"}`
  | `secret_request_${string}`
  | "secret_paste_name"
  | "secret_paste_keep"
  | "secret_name_invalid"
  | "secret_name_taken"
  | "overview_runs"
  | "tool_status_error"
  | "tool_status_denied"
  | "tool_kind_plan"
  | "tool_kind_tool_search"
  | "tool_kind_mcp"
  | "composer_todos_progress"
  | `reset_${string}`
  | "sidebar_detail_failed"
  | "thread_status_awaiting_approval"
  | "new_chat"
  | "thread_draft_title"
>

type PluralKey =
  | "thread_line_forwarded"
  | "thread_line_reports"
  | "message_rewind_restored"
  | "tool_kind_command"
  | "tool_kind_read"
  | "tool_kind_write"
  | "tool_kind_edit"
  | "tool_kind_search"
  | "tool_kind_web_search"
  | "tool_kind_web_fetch"
  | "tool_kind_agent"
  | "tool_kind_skill"
  | "tool_kind_artifact"
  | "tool_kind_other"
  | "tool_kind_more"
  | "tool_commands_failed"
  | "tool_commands_denied"
  | "tool_skill_used"
  | "secret_paste_title"
  | "secret_paste_save"

type PluralEntry = string | readonly { readonly match: Readonly<Record<string, string>> }[]

const catalogs: Record<CatalogLocale, Record<Key, string>> = { en, ja, "zh-TW": zhTW, "zh-CN": zhCN }
const pluralCatalogs: Record<CatalogLocale, Record<PluralKey, PluralEntry>> = { en, ja, "zh-TW": zhTW, "zh-CN": zhCN }

export const locale = resolveCatalogLocale(deviceLanguageTags())

const catalog = catalogs[locale]
const pluralCatalog = pluralCatalogs[locale]

const interpolate = (template: string, params: Readonly<Record<string, string>>) =>
  template.replace(/\{(\w+)\}/g, (placeholder, name: string) => params[name] ?? placeholder)

export const copy = (key: Key, params: Readonly<Record<string, string>> = {}) => interpolate(catalog[key], params)

type OwnToolKey = Extract<Key, `tool_own_${string}`>

const isOwnToolKey = (key: string): key is OwnToolKey => Object.hasOwn(en, key)

export const ownToolLabel = (tool: string) => {
  const key = `tool_own_${tool}`
  return isOwnToolKey(key) ? copy(key) : null
}

export const copyPlural = (key: PluralKey, count: number, params: Readonly<Record<string, string>> = {}) => {
  const entry = pluralCatalog[key]
  const match = typeof entry === "string" ? undefined : entry[0]?.match
  const template =
    typeof entry === "string"
      ? entry
      : (match?.[count === 1 ? "countPlural=one" : "countPlural=other"] ?? match?.["countPlural=other"] ?? "")
  return interpolate(template, { count: String(count), ...params })
}

export function formatConjunction(items: ReadonlyArray<string>, targetLocale: CatalogLocale = locale): string {
  if (items.length === 0) return ""
  if (items.length === 1) return items[0]!
  if (typeof Intl !== "undefined" && typeof Intl.ListFormat === "function") {
    return new Intl.ListFormat(targetLocale, { type: "conjunction" }).format(items)
  }
  if (targetLocale === "ja") return items.join("、")
  if (targetLocale === "zh-TW" || targetLocale === "zh-CN") {
    return `${items.slice(0, -1).join("、")}和${items[items.length - 1]}`
  }
  if (items.length === 2) return `${items[0]} and ${items[1]}`
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`
}

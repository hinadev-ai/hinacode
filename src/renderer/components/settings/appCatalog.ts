import { m } from "../../paraglide/messages.js"

export type AppId = "claude" | "chatgpt" | "grok-bot" | "claude-code" | "codex" | "hermes"

export type AppChoice = AppId | "other"

export type AppHandoff =
  | { readonly kind: "open"; readonly link: (mcpUrl: string) => string }
  | { readonly kind: "copy-url"; readonly link: string }
  | { readonly kind: "copy-message"; readonly link: string; readonly message: (mcpUrl: string) => string }
  | { readonly kind: "commands"; readonly commands: (mcpUrl: string) => ReadonlyArray<string> }

export interface AppCatalogEntry {
  readonly id: AppId
  readonly name: string
  readonly handoff: AppHandoff
  readonly steps: ReadonlyArray<() => string>
}

export const APP_CATALOG: ReadonlyArray<AppCatalogEntry> = [
  {
    id: "claude",
    name: "Claude",
    handoff: {
      kind: "open",
      link: (mcpUrl) =>
        `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=HinaCode&connectorUrl=${encodeURIComponent(mcpUrl)}`,
    },
    steps: [m.apps_step_claude_1, m.apps_step_claude_2],
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    handoff: {
      kind: "copy-url",
      link: "https://chatgpt.com/plugins",
    },
    steps: [m.apps_step_chatgpt_1, m.apps_step_chatgpt_2, m.apps_step_chatgpt_3],
  },
  {
    id: "grok-bot",
    name: "Grok Bot",
    handoff: {
      kind: "copy-message",
      link: "https://x.ai/bot",
      message: (mcpUrl) => `Add the MCP server ${mcpUrl} and connect it.`,
    },
    steps: [m.apps_step_grok_1],
  },
  {
    id: "claude-code",
    name: "Claude Code",
    handoff: {
      kind: "commands",
      commands: (mcpUrl) => [`claude mcp add --transport http hinacode ${mcpUrl}`, "claude mcp login hinacode"],
    },
    steps: [m.apps_step_claude_code_1, m.apps_step_claude_code_2],
  },
  {
    id: "codex",
    name: "Codex",
    handoff: {
      kind: "commands",
      commands: (mcpUrl) => [`codex mcp add hinacode --url ${mcpUrl}`, "codex mcp login hinacode"],
    },
    steps: [m.apps_step_codex_1, m.apps_step_codex_2],
  },
  {
    id: "hermes",
    name: "Hermes Agent",
    handoff: {
      kind: "commands",
      commands: (mcpUrl) => [`hermes mcp add hinacode --url ${mcpUrl} --auth oauth`],
    },
    steps: [m.apps_step_hermes_1, m.apps_step_hermes_2],
  },
]

export const findCatalogApp = (id: AppId): AppCatalogEntry => APP_CATALOG.find((entry) => entry.id === id)!

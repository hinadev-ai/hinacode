import type { ProviderId } from "./agent.ts"

export const MAGPIE_KEY_SECRET = "magpie.key"
export const SAKANA_KEY_SECRET = "sakana.key"

interface ProviderInfo {
  readonly name: string
  readonly binary: string
  readonly installUrl: string
  readonly steersRunningTurn: boolean
  readonly autoCompacts: boolean
  readonly movesCommandsToBackground: boolean
  readonly subagentModels: "listed" | "picked"
}

export const providerInfo: Record<ProviderId, ProviderInfo> = {
  claude: {
    name: "Claude Code",
    binary: "claude",
    installUrl: "https://code.claude.com/docs/en/setup",
    steersRunningTurn: true,
    autoCompacts: true,
    movesCommandsToBackground: true,
    subagentModels: "listed",
  },
  codex: {
    name: "Codex",
    binary: "codex",
    installUrl: "https://learn.chatgpt.com/docs/codex/cli",
    steersRunningTurn: true,
    autoCompacts: true,
    movesCommandsToBackground: false,
    subagentModels: "listed",
  },
  muse: {
    name: "Muse Code",
    binary: "muse",
    installUrl: "https://dev.meta.ai/docs/muse-code",
    steersRunningTurn: true,
    autoCompacts: true,
    movesCommandsToBackground: false,
    subagentModels: "listed",
  },
  opencode: {
    name: "opencode",
    binary: "opencode",
    installUrl: "https://opencode.ai/docs",
    steersRunningTurn: false,
    autoCompacts: false,
    movesCommandsToBackground: false,
    subagentModels: "picked",
  },
  magpie: {
    name: "magpie",
    binary: "claude",
    installUrl: "https://usemagpie.ai",
    steersRunningTurn: true,
    autoCompacts: true,
    movesCommandsToBackground: true,
    subagentModels: "picked",
  },
  pi: {
    name: "pi",
    binary: "pi",
    installUrl: "https://pi.dev",
    steersRunningTurn: true,
    autoCompacts: false,
    movesCommandsToBackground: false,
    subagentModels: "picked",
  },
  antigravity: {
    name: "Antigravity",
    binary: "agy",
    installUrl: "https://antigravity.google/docs/cli",
    steersRunningTurn: false,
    autoCompacts: false,
    movesCommandsToBackground: false,
    subagentModels: "listed",
  },
  sakana: {
    name: "Sakana AI",
    binary: "claude",
    installUrl: "https://console.sakana.ai/get-started",
    steersRunningTurn: true,
    autoCompacts: true,
    movesCommandsToBackground: true,
    subagentModels: "listed",
  },
  grok: {
    name: "Grok Build",
    binary: "grok",
    installUrl: "https://docs.grok.com/build/overview",
    steersRunningTurn: false,
    autoCompacts: false,
    movesCommandsToBackground: false,
    subagentModels: "listed",
  },
}

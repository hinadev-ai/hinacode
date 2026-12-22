import { Schema } from "effect"

// FIXME: hand-trimmed from `codex app-server generate-ts` (codex-cli 0.161.0); regenerate when bumping Codex

export type RequestId = string | number

export type InitializeParams = {
  clientInfo: { name: string; title: string | null; version: string }
  capabilities: { experimentalApi: boolean; optOutNotificationMethods?: Array<string> | null } | null
}

export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access"
export type AskForApproval = "untrusted" | "on-request" | "never"
export type SandboxPolicy =
  | { type: "dangerFullAccess" }
  | { type: "readOnly"; networkAccess: boolean }
  | { type: "externalSandbox"; networkAccess: "restricted" | "enabled" }
  | {
      type: "workspaceWrite"
      writableRoots: Array<string>
      networkAccess: boolean
      excludeTmpdirEnvVar: boolean
      excludeSlashTmp: boolean
    }

export type ThreadStartParams = {
  model?: string | null
  cwd?: string | null
  approvalPolicy?: AskForApproval | null
  sandbox?: SandboxMode | null
  config?: { [key in string]?: unknown } | null
  developerInstructions?: string | null
}

export type ThreadResumeParams = ThreadStartParams & {
  threadId: string
  excludeTurns?: boolean
}

export type ThreadForkParams = ThreadResumeParams & {
  lastTurnId?: string | null
}

export type FileSystemAccessMode = "read" | "write" | "deny"
export type PermissionProfileToml = {
  extends: string
  network?: { enabled: boolean }
  filesystem?: { [path in string]?: FileSystemAccessMode }
}

export type ConfigReadParams = { includeLayers?: boolean; cwd?: string | null }
export const ConfigReadResponse = Schema.Struct({
  config: Schema.Struct({
    default_permissions: Schema.optional(Schema.NullOr(Schema.String)),
    sandbox_workspace_write: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          writable_roots: Schema.Array(Schema.String),
          network_access: Schema.Boolean,
          exclude_tmpdir_env_var: Schema.optional(Schema.Boolean),
          exclude_slash_tmp: Schema.optional(Schema.Boolean),
        }),
      ),
    ),
  }),
})
export type SandboxConfig = (typeof ConfigReadResponse.Type)["config"]

export type Thread = { id: string; sessionId: string }
export type ThreadStartResponse = { thread: Thread; sandbox: SandboxPolicy }
export type ThreadForkResponse = ThreadStartResponse

export type UserInput =
  | { type: "text"; text: string; text_elements: Array<unknown> }
  | { type: "localImage"; path: string }
  | { type: "skill"; name: string; path: string }

export type TurnStartParams = {
  threadId: string
  input: Array<UserInput>
  cwd?: string | null
  model?: string | null
  effort?: string | null
  serviceTier?: string | null
  approvalPolicy?: AskForApproval | null
  sandboxPolicy?: SandboxPolicy | null
}

export type TurnStatus = "completed" | "interrupted" | "failed" | "inProgress"
export type TurnError = {
  message: string
  codexErrorInfo?: string | Record<string, unknown> | null
  additionalDetails: string | null
}
export type Turn = { id: string; status: TurnStatus; error: TurnError | null }
export type TurnStartResponse = { turn: Turn }
export type TurnInterruptParams = { threadId: string; turnId: string }
export type TurnSteerParams = { threadId: string; input: Array<UserInput>; expectedTurnId: string }
export type ThreadCompactStartParams = { threadId: string }
export type ThreadInjectItemsParams = {
  threadId: string
  items: Array<{ type: "message"; role: "developer"; content: Array<{ type: "input_text"; text: string }> }>
}

export type ModelListParams = { cursor?: string | null; limit?: number | null; includeHidden?: boolean | null }
export type Model = {
  id: string
  model: string
  displayName: string
  hidden: boolean
  isDefault: boolean
  supportedReasoningEfforts: Array<{ reasoningEffort: string; description: string }>
  defaultReasoningEffort: string
  serviceTiers: Array<{ id: string; name: string; description: string }>
}
export type ModelListResponse = { data: Array<Model>; nextCursor: string | null }

export type SkillsListParams = { cwds?: Array<string>; forceReload?: boolean }
export type SkillScope = "user" | "repo" | "system" | "admin"
export type SkillMetadata = {
  name: string
  description: string
  shortDescription?: string
  path: string
  scope: SkillScope
  enabled: boolean
}
export type SkillsListResponse = { data: Array<{ cwd: string; skills: Array<SkillMetadata> }> }

export type CommandExecutionStatus = "inProgress" | "completed" | "failed" | "declined"
export type PatchApplyStatus = "inProgress" | "completed" | "failed" | "declined"
export type McpToolCallStatus = "inProgress" | "completed" | "failed"

type PatchChangeKind = { type: "add" } | { type: "delete" } | { type: "update"; move_path: string | null }
export type FileUpdateChange = { path: string; kind: PatchChangeKind; diff: string }

export type CollabAgentTool =
  | "spawnAgent"
  | "sendInput"
  | "resumeAgent"
  | "wait"
  | "closeAgent"
  | "sendMessage"
  | "followupTask"
  | "interruptAgent"
  | "listAgents"
export type CollabAgentToolCallStatus = "inProgress" | "completed" | "failed" | "interrupted"
export type CollabAgentStatus =
  | "pendingInit"
  | "running"
  | "interrupted"
  | "completed"
  | "errored"
  | "shutdown"
  | "notFound"
export type CollabAgentState = { status: CollabAgentStatus; message: string | null }
export type SubAgentActivityKind = "started" | "interacted" | "interrupted" | "completed"

export type ThreadItem =
  | {
      type: "commandExecution"
      id: string
      command: string
      cwd: string
      status: CommandExecutionStatus
      aggregatedOutput: string | null
      exitCode: number | null
      processId: string | null
    }
  | { type: "fileChange"; id: string; changes: Array<FileUpdateChange>; status: PatchApplyStatus }
  | {
      type: "mcpToolCall"
      id: string
      server: string
      tool: string
      status: McpToolCallStatus
      arguments: unknown
      result: { content: Array<unknown>; structuredContent: unknown } | null
      error: { message: string } | null
    }
  | {
      type: "collabAgentToolCall"
      id: string
      tool: CollabAgentTool
      status: CollabAgentToolCallStatus
      senderThreadId: string
      receiverThreadIds: Array<string>
      prompt: string | null
      model: string | null
      agentsStates: { [key in string]?: CollabAgentState }
    }
  | {
      type: "subAgentActivity"
      id: string
      kind: SubAgentActivityKind
      agentThreadId: string
      agentPath: string
      model: string | null
    }
  | {
      type: "agentMessage"
      id: string
      text: string
      questions?: Array<AsyncUserInputQuestion> | null
    }
  | { type: "userMessage"; id: string; content: Array<UserMessageInput> }
  | { type: "reasoning"; id: string; summary: Array<string>; content: Array<string> }
  | { type: "plan" | "webSearch" | "contextCompaction"; id: string }

export type UserMessageInput = { type: string; text?: string; url?: string; path?: string }

export type AsyncUserInputQuestion = { title: string; options: Array<string> | null }

type TokenUsageBreakdown = {
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
}
export type ThreadTokenUsage = {
  total: TokenUsageBreakdown
  last: TokenUsageBreakdown
  modelContextWindow: number | null
}

export type ServerNotificationParams = {
  "item/agentMessage/delta": { threadId: string; turnId: string; itemId: string; delta: string }
  "item/reasoning/summaryTextDelta": { threadId: string; turnId: string; itemId: string; delta: string }
  "item/reasoning/textDelta": { threadId: string; turnId: string; itemId: string; delta: string }
  "item/commandExecution/outputDelta": { threadId: string; turnId: string; itemId: string; delta: string }
  "item/started": { threadId: string; turnId: string; item: ThreadItem }
  "item/completed": { threadId: string; turnId: string; item: ThreadItem }
  "thread/tokenUsage/updated": { threadId: string; turnId: string; tokenUsage: ThreadTokenUsage }
  "turn/plan/updated": {
    threadId: string
    turnId: string
    explanation: string | null
    plan: Array<{ step: string; status: "pending" | "inProgress" | "completed" }>
  }
  "turn/started": { threadId: string; turn: Turn }
  "turn/completed": { threadId: string; turn: Turn }
  error: { error: TurnError; willRetry: boolean; threadId: string; turnId: string }
}

export type CommandExecutionRequestApprovalParams = {
  threadId: string
  turnId: string
  itemId: string
  reason?: string | null
  command?: string | null
  cwd?: string | null
}
export type FileChangeRequestApprovalParams = {
  threadId: string
  turnId: string
  itemId: string
  reason?: string | null
  grantRoot?: string | null
}

export type ApprovalDecisionWire = "accept" | "acceptForSession" | "decline" | "cancel"

export type ServerRequestParams = {
  "item/commandExecution/requestApproval": CommandExecutionRequestApprovalParams
  "item/fileChange/requestApproval": FileChangeRequestApprovalParams
  "mcpServer/elicitation/request": McpServerElicitationRequestParams
  "item/tool/requestUserInput": ToolRequestUserInputParams
}

export type ToolRequestUserInputQuestion = {
  id: string
  header: string
  question: string
  isOther: boolean
  isSecret: boolean
  options: Array<{ label: string; description: string }> | null
}
export type ToolRequestUserInputParams = {
  threadId: string
  turnId: string
  itemId: string
  questions: Array<ToolRequestUserInputQuestion>
}
export type ToolRequestUserInputResponse = { answers: { [id in string]?: { answers: Array<string> } } }

export interface McpServerElicitationRequestParams {
  threadId: string
  turnId: string | null
  serverName: string
  message: string
  _meta: { codex_approval_kind?: string; [key: string]: unknown } | null
}

export type ElicitationActionWire = "accept" | "decline" | "cancel"

export type GetAccountParams = { refreshToken?: boolean }
export const PlanType = Schema.Literals([
  "free",
  "go",
  "plus",
  "pro",
  "prolite",
  "promax",
  "team",
  "self_serve_business_prolite",
  "self_serve_business_usage_based",
  "business",
  "ent26",
  "enterprise_cbp_automation",
  "enterprise_cbp_usage_based",
  "enterprise",
  "edu",
  "edu_plus",
  "edu_pro",
  "unknown",
])
export type PlanType = typeof PlanType.Type
export const Account = Schema.Union([
  Schema.Struct({ type: Schema.Literal("apiKey") }),
  Schema.Struct({ type: Schema.Literal("chatgpt"), email: Schema.NullOr(Schema.String), planType: PlanType }),
  Schema.Struct({ type: Schema.Literal("amazonBedrock"), usesCodexManagedCredentials: Schema.Boolean }),
])
export type Account = typeof Account.Type
export const GetAccountResponse = Schema.Struct({ account: Schema.NullOr(Account), requiresOpenaiAuth: Schema.Boolean })
export type GetAccountResponse = typeof GetAccountResponse.Type

export const RateLimitWindow = Schema.Struct({
  usedPercent: Schema.Number,
  windowDurationMins: Schema.NullOr(Schema.Number),
  resetsAt: Schema.NullOr(Schema.Number),
})
export type RateLimitWindow = typeof RateLimitWindow.Type
const IndividualLimit = Schema.Struct({
  remainingPercent: Schema.Number,
  resetsAt: Schema.NullOr(Schema.Number),
})
const RateLimitSnapshot = Schema.Struct({
  limitId: Schema.NullOr(Schema.String),
  planType: Schema.optionalKey(Schema.NullOr(Schema.String)),
  primary: Schema.NullOr(RateLimitWindow),
  secondary: Schema.NullOr(RateLimitWindow),
  individualLimit: Schema.optionalKey(Schema.NullOr(IndividualLimit)),
})
type RateLimitSnapshot = typeof RateLimitSnapshot.Type
export const GetAccountRateLimitsResponse = Schema.Struct({
  rateLimits: RateLimitSnapshot,
  rateLimitsByLimitId: Schema.NullOr(Schema.Record(Schema.String, RateLimitSnapshot)),
})
export type GetAccountRateLimitsResponse = typeof GetAccountRateLimitsResponse.Type

export type ThreadBackgroundTerminalsListParams = { threadId: string; cursor?: string | null; limit?: number | null }
export type ThreadBackgroundTerminalsTerminateParams = { threadId: string; processId: string }
const ThreadBackgroundTerminal = Schema.Struct({ processId: Schema.String, command: Schema.String })
export const ThreadBackgroundTerminalsListResponse = Schema.Struct({
  data: Schema.Array(ThreadBackgroundTerminal),
  nextCursor: Schema.NullOr(Schema.String),
})
export type ThreadBackgroundTerminalsListResponse = typeof ThreadBackgroundTerminalsListResponse.Type

const ListedThread = Schema.Struct({
  id: Schema.String,
  preview: Schema.String,
  name: Schema.NullOr(Schema.String),
  cwd: Schema.String,
  updatedAt: Schema.Number,
  gitInfo: Schema.NullOr(Schema.Struct({ branch: Schema.optional(Schema.NullOr(Schema.String)) })),
})
export const ThreadListResponse = Schema.Struct({
  data: Schema.Array(ListedThread),
  nextCursor: Schema.NullOr(Schema.String),
})

export const ThreadReadResponse = Schema.Struct({
  thread: Schema.Struct({
    id: Schema.String,
    name: Schema.NullOr(Schema.String),
    model: Schema.NullOr(Schema.String),
    cwd: Schema.String,
    createdAt: Schema.Number,
  }),
})
export type ThreadReadResponse = typeof ThreadReadResponse.Type

const HistoryTurn = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  itemsView: Schema.String,
  startedAt: Schema.NullOr(Schema.Number),
  completedAt: Schema.NullOr(Schema.Number),
  items: Schema.Array(Schema.Unknown),
})
export type HistoryTurn = typeof HistoryTurn.Type
export const ThreadTurnsListResponse = Schema.Struct({
  data: Schema.Array(HistoryTurn),
  nextCursor: Schema.NullOr(Schema.String),
})

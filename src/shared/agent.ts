import { type Effect, Predicate, Schema } from "effect"
import type { ArtifactKind } from "./artifact.ts"
import type { AccessMode, Attachment } from "./domain.ts"
import { PlanLimits, UsageLimit } from "./limits.ts"
import { ownToolName } from "./toolNames.ts"

export const ProviderId = Schema.Literals([
  "claude",
  "codex",
  "muse",
  "opencode",
  "magpie",
  "pi",
  "antigravity",
  "sakana",
  "grok",
])
export type ProviderId = typeof ProviderId.Type

export const AccountProviderId = Schema.Literals(["claude", "codex"])
export type AccountProviderId = typeof AccountProviderId.Type

export const UpdatableProviderId = Schema.Literals(["claude", "codex"])
export type UpdatableProviderId = typeof UpdatableProviderId.Type

export const AgentUpdate = Schema.Struct({
  provider: UpdatableProviderId,
  current: Schema.String,
  latest: Schema.String,
})
export type AgentUpdate = typeof AgentUpdate.Type

export const AgentBinaryStatus = Schema.Struct({ installed: Schema.Boolean, path: Schema.NullOr(Schema.String) })
export type AgentBinaryStatus = typeof AgentBinaryStatus.Type

export const ModelInfo = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  provider: ProviderId,
  efforts: Schema.Array(Schema.String),
  defaultEffort: Schema.NullOr(Schema.String),
  fastMode: Schema.Boolean,
  autoMode: Schema.Boolean,
})
export type ModelInfo = typeof ModelInfo.Type

export const AgentAccount = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("subscription"),
    email: Schema.NullOr(Schema.String),
    plan: Schema.NullOr(Schema.String),
    organization: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("apiKey") }),
  Schema.Struct({ type: Schema.Literal("external"), service: Schema.String }),
  Schema.Struct({ type: Schema.Literal("signedOut") }),
])
export type AgentAccount = typeof AgentAccount.Type

export const AgentProfile = Schema.Struct({
  id: Schema.String,
  provider: AccountProviderId,
  name: Schema.String,
  configDir: Schema.String,
  binary: Schema.String,
})
export type AgentProfile = typeof AgentProfile.Type

export const AgentProfileName = Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(80))
export const AgentConfigDir = Schema.String.check(Schema.isTrimmed(), Schema.isPattern(/^(~(\/|$)|\/)/))
export const AgentBinary = Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty())

export interface AccountHome {
  readonly dir: string
  readonly binary: string
}

export const configDirVariable = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" } satisfies Record<
  AccountProviderId,
  string
>

const loginArguments = { claude: ["auth", "login"], codex: ["login"] } satisfies Record<
  AccountProviderId,
  ReadonlyArray<string>
>

export const shellQuote = (value: string) => (/^[\w./~-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`)

export const loginCommand = (provider: AccountProviderId, home: AccountHome | null) =>
  [
    ...(home === null
      ? [provider]
      : [`${configDirVariable[provider]}=${shellQuote(home.dir)}`, shellQuote(home.binary)]),
    ...loginArguments[provider],
  ].join(" ")

const ownModels = {
  claude: /^(claude-|opus|sonnet|haiku|fable|default)/,
  codex: /^(gpt-|o\d|codex-)/,
} satisfies Record<AccountProviderId, RegExp>

export const signedOutFailure = (provider: AccountProviderId, home: AccountHome | null, model: string) => ({
  signedOut: true,
  ...(ownModels[provider].test(model) && { loginCommand: loginCommand(provider, home) }),
})

export const CLAUDE_EFFORT_LEVELS: ReadonlyArray<string> = ["low", "medium", "high", "xhigh", "max"]

export const unlistedModel = (id: string, provider: ProviderId): ModelInfo => ({
  id,
  label: id,
  provider,
  efforts: [],
  defaultEffort: null,
  fastMode: false,
  autoMode: false,
})

export const presetModels = (
  listed: ReadonlyArray<ModelInfo>,
  preset: ReadonlyArray<string>,
  keep: string | null,
): ReadonlyArray<ModelInfo> => {
  const picked = listed.filter((model) => preset.includes(model.id) || model.id === keep)
  return preset.length === 0 || !picked.some((model) => model.id !== keep) ? listed : picked
}

export const shownModelIds = (listed: ReadonlyArray<string>, preset: ReadonlyArray<string>): ReadonlySet<string> => {
  const isListed = new Set(listed)
  const kept = preset.filter((id) => isListed.has(id))
  return new Set(kept.length === 0 ? listed : kept)
}

export const togglePreset = (
  listed: ReadonlyArray<string>,
  preset: ReadonlyArray<string>,
  id: string,
  show: boolean,
): ReadonlyArray<string> => {
  const shown = shownModelIds(listed, preset)
  const next = listed.filter((other) => (other === id ? show : shown.has(other)))
  return next.length === listed.length ? [] : next
}

export const AgentCommand = Schema.Struct({
  trigger: Schema.Literals(["/", "$"]),
  name: Schema.String,
  label: Schema.optionalKey(Schema.String),
  description: Schema.String,
  argumentHint: Schema.String,
  builtin: Schema.optionalKey(Schema.Boolean),
  scope: Schema.optionalKey(Schema.Literals(["user", "project"])),
})
export type AgentCommand = typeof AgentCommand.Type

export const ApprovalKind = Schema.Literals(["tool", "command", "patch"])
export type ApprovalKind = typeof ApprovalKind.Type

export const SessionScope = Schema.Struct({
  tool: Schema.String,
  kind: Schema.Literals(["command", "path", "domain", "tool"]),
  value: Schema.String,
})
export type SessionScope = typeof SessionScope.Type

export const ServiceToolCall = Schema.Struct({
  service: Schema.String,
  host: Schema.String,
  tool: Schema.String,
  readOnly: Schema.Boolean,
  nowReadOnly: Schema.Boolean,
})
export type ServiceToolCall = typeof ServiceToolCall.Type

export const APPROVAL_SHOWN_CHARS = 20_000

export const ApprovalRequest = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  provider: ProviderId,
  kind: ApprovalKind,
  callId: Schema.optionalKey(Schema.String),
  title: Schema.String,
  detail: Schema.String,
  input: Schema.optional(Schema.Unknown),
  sessionScope: Schema.optional(SessionScope),
  allowForSession: Schema.optional(Schema.Boolean),
  userOnly: Schema.optional(Schema.Boolean),
  serviceTool: Schema.optional(ServiceToolCall),
})
export type ApprovalRequest = typeof ApprovalRequest.Type

export const ApprovalDecision = Schema.Literals(["allow", "allow_for_session", "deny"])
export type ApprovalDecision = typeof ApprovalDecision.Type

export const UserApprovalDecision = Schema.Literals([...ApprovalDecision.literals, "allow_always"])
export type UserApprovalDecision = typeof UserApprovalDecision.Type

const QuestionOption = Schema.Struct({ label: Schema.String, description: Schema.String })
type QuestionOption = typeof QuestionOption.Type

export const Question = Schema.Struct({
  id: Schema.String,
  header: Schema.String,
  question: Schema.String,
  options: Schema.Array(QuestionOption),
  multiSelect: Schema.Boolean,
  allowsText: Schema.Boolean,
  secret: Schema.Boolean,
})
export type Question = typeof Question.Type

export const QuestionRequest = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  provider: ProviderId,
  questions: Schema.Array(Question),
})
export type QuestionRequest = typeof QuestionRequest.Type

export const QuestionAnswers = Schema.Record(Schema.String, Schema.Array(Schema.String))
export type QuestionAnswers = typeof QuestionAnswers.Type

export const SecretRequest = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  name: Schema.String,
  description: Schema.String,
})
export type SecretRequest = typeof SecretRequest.Type

export const ContextWindow = Schema.Struct({ usedTokens: Schema.Number, maxTokens: Schema.Number })
export type ContextWindow = typeof ContextWindow.Type

export const ContextBreakdown = Schema.Struct({
  usedTokens: Schema.Number,
  maxTokens: Schema.Number,
  categories: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      tokens: Schema.Number,
      kind: Schema.Literals(["used", "free", "buffer"]),
    }),
  ),
})
export type ContextBreakdown = typeof ContextBreakdown.Type

export const TokenUsage = Schema.Struct({
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  costUsd: Schema.optional(Schema.Number),
  context: Schema.optional(ContextWindow),
})
export type TokenUsage = typeof TokenUsage.Type

export const ModelUsage = Schema.Struct({
  model: Schema.String,
  inputTokens: Schema.Number,
  cacheWriteTokens: Schema.Number,
  cacheReadTokens: Schema.Number,
  outputTokens: Schema.Number,
})
export type ModelUsage = typeof ModelUsage.Type

export const ThreadUsage = Schema.Struct({
  models: Schema.Array(ModelUsage),
  transcripts: Schema.Number,
})
export type ThreadUsage = typeof ThreadUsage.Type

export const AccountLimits = Schema.Struct({
  provider: ProviderId,
  accountId: Schema.NullOr(Schema.String),
  limits: Schema.NullOr(PlanLimits),
})
export type AccountLimits = typeof AccountLimits.Type

export const SubagentStatus = Schema.Literals(["running", "completed", "failed", "stopped"])
export type SubagentStatus = typeof SubagentStatus.Type

export const Subagent = Schema.Struct({
  id: Schema.String,
  provider: Schema.optionalKey(ProviderId),
  model: Schema.optionalKey(Schema.String),
  effort: Schema.optionalKey(Schema.String),
  label: Schema.String,
  callId: Schema.NullOr(Schema.String),
  status: SubagentStatus,
  summary: Schema.NullOr(Schema.String),
  lastTool: Schema.NullOr(Schema.String),
  toolUses: Schema.NullOr(Schema.Number),
  tokens: Schema.NullOr(Schema.Number),
  startedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
})
export type Subagent = typeof Subagent.Type

export const BackgroundTaskKind = Schema.Literals(["shell", "workflow", "wakeup", "other"])
export type BackgroundTaskKind = typeof BackgroundTaskKind.Type

export const BackgroundTask = Schema.Struct({
  id: Schema.String,
  kind: BackgroundTaskKind,
  label: Schema.String,
  startedAt: Schema.String,
  firesAt: Schema.optional(Schema.String),
})
export type BackgroundTask = typeof BackgroundTask.Type

export const Compaction = Schema.Union([
  Schema.Struct({ status: Schema.Literal("running") }),
  Schema.Struct({
    status: Schema.Literal("done"),
    trigger: Schema.Literals(["manual", "auto"]),
    preTokens: Schema.NullOr(Schema.Number),
    postTokens: Schema.NullOr(Schema.Number),
  }),
  Schema.Struct({ status: Schema.Literal("failed"), message: Schema.NullOr(Schema.String) }),
])
export type Compaction = typeof Compaction.Type

export const ForkPoint = Schema.Struct({
  sessionId: Schema.String,
  checkpoint: Schema.String,
  owner: Schema.optional(Schema.Struct({ provider: ProviderId, accountId: Schema.NullOr(Schema.String) })),
})
export type ForkPoint = typeof ForkPoint.Type

export const AgentEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("session_bound"), providerSessionId: Schema.String }),
  Schema.Struct({ type: Schema.Literal("text_delta"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("reasoning_delta"), text: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("tool_call_started"),
    callId: Schema.String,
    name: Schema.String,
    input: Schema.Unknown,
    parentCallId: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("tool_call_finished"),
    callId: Schema.String,
    output: Schema.Unknown,
    fullOutputBytes: Schema.optional(Schema.Number),
    isError: Schema.Boolean,
    denied: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({
    type: Schema.Literal("file_changed"),
    path: Schema.String,
    diff: Schema.optional(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("approval_requested"), request: ApprovalRequest }),
  Schema.Struct({ type: Schema.Literal("approval_resolved"), requestId: Schema.String }),
  Schema.Struct({ type: Schema.Literal("question_requested"), request: QuestionRequest }),
  Schema.Struct({ type: Schema.Literal("question_resolved"), requestId: Schema.String }),
  Schema.Struct({ type: Schema.Literal("questions_posted"), text: Schema.String, questions: Schema.Array(Question) }),
  Schema.Struct({ type: Schema.Literal("subagent_updated"), subagent: Subagent }),
  Schema.Struct({ type: Schema.Literal("compaction_updated"), compaction: Compaction }),
  Schema.Struct({ type: Schema.Literal("secret_requested"), request: SecretRequest }),
  Schema.Struct({ type: Schema.Literal("secret_resolved"), requestId: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("turn_completed"),
    usage: Schema.optional(TokenUsage),
    forkPoint: Schema.optional(ForkPoint),
  }),
  Schema.Struct({
    type: Schema.Literal("turn_failed"),
    message: Schema.String,
    stopped: Schema.optional(Schema.Boolean),
    signedOut: Schema.optional(Schema.Boolean),
    loginCommand: Schema.optional(Schema.String),
    sessionLost: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({ type: Schema.Literal("turn_limited"), limit: UsageLimit }),
])
export type AgentEvent = typeof AgentEvent.Type

export interface RunTurnInput {
  readonly threadId: string
  readonly prompt: string
  readonly attachments: ReadonlyArray<Attachment>
  readonly cwd: string
  readonly tmpDirectory: string | null
  readonly model: string
  readonly effort: string | null
  readonly fastMode: boolean
  readonly autoCompactTokens: number | null
  readonly accessMode: AccessMode
  readonly resumeSessionId: string | null
  readonly forkAt: string | null
  readonly home: AccountHome | null
  readonly mcpServer: McpConnection
  readonly services: ReadonlyArray<ServiceConnection>
  readonly instructions: string
  readonly coordinator?: boolean | undefined
  readonly unreadablePaths: ReadonlyArray<string>
  readonly onOpen?: Effect.Effect<void>
  readonly onWithdrawn?: Effect.Effect<void>
}

export interface McpConnection {
  readonly url: string
  readonly headers: { readonly authorization: string }
}

export interface ServiceConnection {
  readonly name: string
  readonly version: string
  readonly connection: McpConnection
}

export const RUN_AGENT_TOOL = "run_agent"

export const WAIT_AGENT_TOOL = "wait_agent"

export const WAIT_CALL_TOOL = "wait_call"

export const stillRunning = (tool: string, callId: string) =>
  `${tool} is still running. Call ${WAIT_CALL_TOOL} with callId "${callId}" to keep waiting for its result. Do not call ${tool} again, and do not end your turn before it answers, because the call stops when the turn ends.`

export const stillWaiting = (tool: string, callId: string) =>
  `${tool} is waiting for the user's approval and has not run. Call ${WAIT_CALL_TOOL} with callId "${callId}" to keep waiting for the answer. Do not call ${tool} again, and do not end your turn before it answers, because the question goes away when the turn ends.`

export const isStillRunning = (result: string) => /^\w+ is still running\. Call wait_call with callId "/.test(result)

export const RUN_SCRIPT_TOOL = "run_script"

export const RUN_SCRIPT_TIMEOUT_MINUTES = 4.5

export const SEND_FILES_TOOL = "send_files"

const ASKS_EVERY_TIME: ReadonlySet<string> = new Set([RUN_SCRIPT_TOOL, SEND_FILES_TOOL])

export const grantsForSession = (toolName: string) => !ASKS_EVERY_TIME.has(ownToolName(toolName) ?? "")

export const sessionDecision = (toolName: string, decision: ApprovalDecision): ApprovalDecision =>
  decision === "allow_for_session" && !grantsForSession(toolName) ? "allow" : decision

export const isRunAgentTool = (name: string) => ownToolName(name) === RUN_AGENT_TOOL

export const PUBLISH_ARTIFACT_TOOL = "publish_artifact"

export const PUBLISH_DOCUMENT_TOOL = "publish_document"

export const PUBLISH_WHITEBOARD_TOOL = "publish_whiteboard"

export const PUBLISH_SHEET_TOOL = "publish_sheet"

const kindOfPublishTool = new Map<string, ArtifactKind>([
  [PUBLISH_ARTIFACT_TOOL, "page"],
  [PUBLISH_DOCUMENT_TOOL, "document"],
  [PUBLISH_WHITEBOARD_TOOL, "whiteboard"],
  [PUBLISH_SHEET_TOOL, "sheet"],
])

export const publishedKind = (name: string) => kindOfPublishTool.get(ownToolName(name)) ?? null

export const isPublishArtifactTool = (name: string) => publishedKind(name) !== null

export const isPublishDocumentTool = (name: string) => publishedKind(name) === "document"

export const publishedArtifact = (result: string): { id: string; version: number } | null => {
  const [, id, version] =
    /^Published (?:artifact|document|whiteboard|sheet) ([a-z0-9][a-z0-9-]*) version (\d+)/.exec(result) ?? []
  return id === undefined ? null : { id, version: Number(version) }
}

export const publishedArtifactId = (result: string) => publishedArtifact(result)?.id ?? null

export const publishedTitle = (result: string) =>
  /^Published (?:artifact|document|whiteboard|sheet) [a-z0-9][a-z0-9-]* version \d+: "(.*)"\./.exec(result)?.[1] ?? null

const textOfBlock = (block: unknown) =>
  typeof block === "object" && block !== null && Reflect.get(block, "type") === "text"
    ? String(Reflect.get(block, "text"))
    : ""

export const outputBlocks = (output: unknown): unknown =>
  Predicate.isObject(output) && Array.isArray(Reflect.get(output, "content")) ? Reflect.get(output, "content") : output

export const outputText = (output: unknown): string => {
  const blocks = outputBlocks(output)
  return typeof blocks === "string"
    ? blocks
    : Array.isArray(blocks)
      ? blocks.map(textOfBlock).filter(Boolean).join("\n")
      : JSON.stringify(blocks)
}

export const SHARE_FILE_TOOL = "share_file"

export const isShareFileTool = (name: string) => ownToolName(name) === SHARE_FILE_TOOL

export interface SharedFile {
  readonly name: string
  readonly bytes: number
  readonly path: string
}

export const sharedFileResult = ({ name, bytes, path }: SharedFile) =>
  `Shared "${name}" (${bytes} bytes). HinaCode keeps a copy at: ${path}`

export const sharedFileIn = (result: string): SharedFile | null => {
  const [, name, bytes, path] =
    /^Shared "([^"\n]+)" \((\d+) bytes\)\. HinaCode keeps a copy at: (.+)$/m.exec(result) ?? []
  return name === undefined || path === undefined ? null : { name, bytes: Number(bytes), path }
}

export const tooLargeToShare = (path: string, limit: string) =>
  `${path} is larger than ${limit}, the most a shared file can be.`

const CREATE_THREAD_TOOL = "create_thread"

const VM_HAND_OVER_TOOL = "vm_hand_over"

export const isVmHandOverTool = (name: string) => ownToolName(name) === VM_HAND_OVER_TOOL

export const isCreateThreadTool = (name: string) => ownToolName(name) === CREATE_THREAD_TOOL

export const createdThreadId = (result: string) => /^Created thread ([\w-]+)/.exec(result)?.[1] ?? null

const SEND_TO_THREAD_TOOL = "send_to_thread"

export const isSendToThreadTool = (name: string) => ownToolName(name) === SEND_TO_THREAD_TOOL

const WRITE_PROJECT_NOTE_TOOL = "write_project_note"

export const isWriteProjectNoteTool = (name: string) => ownToolName(name) === WRITE_PROJECT_NOTE_TOOL

const SAVE_ROUTINE_TOOL = "save_routine"

export const isSaveRoutineTool = (name: string) => ownToolName(name) === SAVE_ROUTINE_TOOL

export const createdRoutineId = (result: string) =>
  /^Created routine ".*" with id ([\w-]+)\. /s.exec(result)?.[1] ?? null

export const toolArgument = (input: unknown, key: string): unknown => {
  if (!Predicate.isObject(input)) return undefined
  const record = input as Record<string, unknown>
  return key in record ? record[key] : toolArgument(record["arguments"], key)
}

export const textArgument = (input: unknown, key: string): string | null => {
  const value = toolArgument(input, key)
  return typeof value === "string" && value !== "" ? value : null
}

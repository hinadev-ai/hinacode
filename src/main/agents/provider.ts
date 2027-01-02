import type { AttachmentSource } from "../services/Attachments.ts"
import { type Effect, Schema, type Stream } from "effect"
import type { AccessMode, Attachment, ExternalSession, Message } from "../../shared/domain.ts"
import type { PlanLimits } from "../../shared/limits.ts"
import type {
  AccountHome,
  AgentAccount,
  AgentCommand,
  AgentEvent,
  ApprovalDecision,
  BackgroundTask,
  Subagent,
  ContextBreakdown,
  ModelInfo,
  ProviderId,
  QuestionAnswers,
  RunTurnInput,
  ThreadUsage,
} from "../../shared/agent.ts"

export class AgentError extends Schema.TaggedError<AgentError>()("AgentError", {
  provider: Schema.String,
  message: Schema.String,
  loginCommand: Schema.optional(Schema.String),
  threadBusy: Schema.optional(Schema.Boolean),
}) {}

export const interruptedTurn: Extract<AgentEvent, { type: "turn_failed" }> = {
  type: "turn_failed",
  message: "Turn interrupted",
}

export const subagentSessionId = (threadId: string, agentId: string) => `${threadId}:agent:${agentId}`

export const threadOfSession = (sessionId: string) => sessionId.split(":agent:")[0] ?? sessionId

export type SteerPriority = "now" | "next"

export interface Wake {
  readonly threadId: string
  readonly sessionId: string
  readonly events: Stream.Stream<AgentEvent, AgentError>
  readonly discard: Effect.Effect<void>
}

export interface BackgroundTasksChange {
  readonly threadId: string
  readonly tasks: ReadonlyArray<BackgroundTask>
}

export interface SubagentChange {
  readonly threadId: string
  readonly subagent: Subagent
}

export type NativeSession = Pick<ExternalSession, "sessionId" | "title" | "preview" | "branch" | "updatedAt">

export type ImportedMessage = Pick<Message, "role" | "parts" | "createdAt" | "completedAt" | "forkPoint"> & {
  readonly images?: ReadonlyArray<AttachmentSource>
}

export interface SessionHistory {
  readonly title: string | null
  readonly model: string | null
  readonly messages: ReadonlyArray<ImportedMessage> | null
}

export const LISTED_SESSIONS = 50

export type SessionInput = Omit<RunTurnInput, "prompt" | "attachments" | "onOpen" | "onWithdrawn">

export interface AgentProvider {
  readonly id: ProviderId
  readonly listModels: Effect.Effect<ReadonlyArray<ModelInfo>, AgentError>
  readonly account: (home: AccountHome | null) => Effect.Effect<AgentAccount, AgentError>
  readonly planLimits: (home: AccountHome | null) => Effect.Effect<PlanLimits | null, AgentError>
  readonly usage: (sessionId: string, home: AccountHome | null) => Effect.Effect<ThreadUsage | null, AgentError>
  readonly copySession?: (
    sessionId: string,
    from: AccountHome | null,
    to: AccountHome | null,
  ) => Effect.Effect<void, AgentError>
  readonly listSessions?: (
    cwd: string,
    home: AccountHome | null,
  ) => Effect.Effect<ReadonlyArray<NativeSession>, AgentError>
  readonly readSession?: (
    sessionId: string,
    cwd: string,
    home: AccountHome | null,
  ) => Effect.Effect<SessionHistory, AgentError>
  readonly listCommands: (input: {
    readonly threadId: string
    readonly cwd: string
    readonly home: AccountHome | null
  }) => Effect.Effect<ReadonlyArray<AgentCommand>, AgentError>
  readonly runTurn: (input: RunTurnInput) => Stream.Stream<AgentEvent, AgentError>
  readonly warm?: (input: SessionInput) => Effect.Effect<void, AgentError>
  readonly wakes?: Stream.Stream<Wake>
  readonly steer?: (
    threadId: string,
    text: string,
    attachments: ReadonlyArray<Attachment>,
    priority: SteerPriority,
    onWithdrawn?: Effect.Effect<void>,
  ) => Effect.Effect<boolean, AgentError>
  readonly interrupt: (threadId: string) => Effect.Effect<void>
  readonly closeSession?: (threadId: string, home: AccountHome | null) => Effect.Effect<void, AgentError>
  readonly backgroundTasks?: {
    readonly changes: Stream.Stream<BackgroundTasksChange>
    readonly stop: (threadId: string, taskId: string) => Effect.Effect<void, AgentError>
    readonly moveCommand?: (threadId: string, callId: string) => Effect.Effect<boolean, AgentError>
  }
  readonly contextBreakdown?: (threadId: string) => Effect.Effect<ContextBreakdown | null, AgentError>
  readonly subagentChanges?: Stream.Stream<SubagentChange>
  readonly stopSubagent?: (threadId: string, subagentId: string) => Effect.Effect<void, AgentError>
  readonly respondApproval: (requestId: string, decision: ApprovalDecision, note?: string) => Effect.Effect<boolean>
  readonly respondQuestion: (requestId: string, answers: QuestionAnswers) => Effect.Effect<boolean>
  readonly setAccessMode: (threadId: string, accessMode: AccessMode) => Effect.Effect<void, AgentError>
}

// FIXME: Muse and Antigravity give up on an MCP tool call on their own and document no session setting for it
export const MCP_TOOL_TIMEOUT_SECONDS: Readonly<Record<ProviderId, number>> = {
  claude: 3600,
  codex: 3600,
  muse: 300,
  opencode: 3600,
  magpie: 3600,
  pi: 3600,
  antigravity: 180,
  sakana: 3600,
  grok: 3600,
}

export const tmpEnv = (tmpDirectory: string | null) =>
  tmpDirectory === null ? {} : { TMPDIR: tmpDirectory, TMP: tmpDirectory, TEMP: tmpDirectory }

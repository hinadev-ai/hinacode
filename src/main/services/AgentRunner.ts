import { randomUUID } from "node:crypto"
import { join } from "node:path"
import {
  Cache,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  FileSystem,
  Layer,
  Option,
  type PlatformError,
  Predicate,
  Record,
  type Schema,
  Semaphore,
  Stream,
} from "effect"
import { SqlClient } from "effect/sql"
import { isStopped, senderMayNotStart } from "../../shared/threadLifecycle.ts"
import { pipelineIdOf, pipelineStageRunIdOf } from "../../shared/pipeline.ts"
import { messageText } from "../../shared/turns.ts"
import { isPeerMessageId, parsePeerMessage, peerMessageSender } from "../../shared/peerMessage.ts"
import { type RpcResponse, type TranscriptPush, transcriptThreadId } from "../../shared/contract.ts"
import type {
  AccountHome,
  AccountLimits,
  AgentCommand,
  AgentEvent,
  ApprovalRequest,
  ModelInfo,
  ProviderId,
  QuestionAnswers,
  QuestionRequest,
  Subagent,
  BackgroundTask,
  ContextBreakdown,
  SecretRequest,
  ServiceToolCall,
  ThreadUsage,
  UserApprovalDecision,
} from "../../shared/agent.ts"
import { WAIT_AGENT_TOOL } from "../../shared/agent.ts"
import type {
  AccessMode,
  Attachment,
  ExperimentalSettings,
  Message,
  Project,
  QueuedMessage,
  RaceContender,
  RaceWinnerResult,
  RewindFilesMode,
  RewoundTurn,
  ScheduledMessage,
  Thread,
  ThreadReset,
  WorkspaceChoice,
} from "../../shared/domain.ts"
import {
  authorThreadIdOf,
  enabledProviders,
  INSTRUCTIONS_FILE,
  MEMORY_FILE,
  isThreadBusy,
  spawnsSubagent,
} from "../../shared/domain.ts"
import { previewPush } from "../../shared/compactTranscript.ts"
import { failRunningParts, foldTranscript } from "../../shared/foldEvent.ts"
import { resumeGraceMs } from "../../shared/limits.ts"
import { expandArtifactSkill } from "../agents/artifactSkills.ts"
import { ClaudeProvider } from "../agents/claude/index.ts"
import { CodexProvider } from "../agents/codex/index.ts"
import { expandDocumentCommand, withDocumentCommand } from "../agents/document.ts"
import { handoffPrompt } from "../agents/handoff.ts"
import { latestForkPoint, sidechatPrompt, unseenSince } from "../agents/sidechat.ts"
import { projectInstructions, type ProjectRole } from "../agents/projectInstructions.ts"
import { agentInstructions, type AgentEnvironment } from "../agents/instructions.ts"
import { pickedSubagentModel, spawningCallId, subagentChoices } from "../agents/runAgent.ts"
import { subagentReport } from "../agents/subagentReport.ts"
import { providerInfo } from "../../shared/providers.ts"
import { MuseProvider } from "../agents/muse/index.ts"
import { MagpieProvider } from "../agents/magpie/index.ts"
import { OpencodeProvider } from "../agents/opencode/index.ts"
import { AntigravityProvider } from "../agents/antigravity/index.ts"
import { SakanaProvider } from "../agents/sakana/index.ts"
import { GrokProvider } from "../agents/grok/index.ts"
import { PiProvider } from "../agents/pi/index.ts"
import { connectionOf } from "../mcp/callLimit.ts"
import { McpCredentials } from "../mcp/credentials.ts"
import { servicePath } from "../mcp/servicePath.ts"
import {
  AgentError,
  type AgentProvider,
  interruptedTurn,
  type SessionInput,
  type SteerPriority,
  type SubagentChange,
  subagentSessionId,
  type Wake,
} from "../agents/provider.ts"
import { Events } from "./Events.ts"
import { nowIso } from "./clock.ts"
import { type Deadline, earliest, runAtDeadlines } from "./deadlines.ts"
import { makeDeltaCoalescer } from "./coalesceDeltas.ts"
import {
  type BotChatPendingError,
  type CheckpointExpiredError,
  type FolderMissingError,
  NotFoundError,
  AccountInUseError,
  type PersistenceError,
  persistence,
  type PullRequestElsewhereError,
  type RootBusyError,
  type SecretReferenceError,
  ThreadBusyError,
  ThreadStartedError,
  type WorktreeBusyError,
  type WorktreesChangingError,
  type WorktreeUnreachableError,
  type BranchTakenError,
  WorkspaceSharedError,
  UserOnlyApprovalError,
} from "./errors.ts"
import { Git, type CommandError } from "./Git.ts"
import type { GitHubError, PullRequestUrlInvalidError } from "./GitHub.ts"
import { isValidReplaceAllTodoCall, Messages, type ToolCallRef } from "./Messages.ts"
import { currentTodos as extractCurrentTodos, type Todo } from "../../shared/todos.ts"
import { touchesPullRequest } from "./pullRequestCommand.ts"
import { PullRequests } from "./PullRequests.ts"
import { Attachments, extensionForMime } from "./Attachments.ts"
import { BOAT_API_KEY_SECRET } from "./boat/Boat.ts"
import { Environments } from "./Environments.ts"
import { Scratch } from "./Scratch.ts"
import { Secrets } from "./Secrets.ts"
import { SECRET_PATH } from "../mcp/secretRoute.ts"
import { ThreadSecrets } from "./ThreadSecrets.ts"
import { Settings } from "./Settings.ts"
import { ThreadNaming } from "./ThreadNaming.ts"
import { asksUserAboutFolders } from "./folderReach.ts"
import { Projects } from "./Projects.ts"
import { Threads, type UpdateThread } from "./Threads.ts"
import { RemoteServices } from "./remoteServices/RemoteServices.ts"
import { SourceControl } from "./SourceControl.ts"
import { Worktrees } from "./Worktrees.ts"
import { AgentAccounts } from "./AgentAccounts.ts"
import { type ActiveWorkspace, makeActiveWorkspace } from "./workspace.ts"
import { concernsWaiting, initialTurnState, step, type TurnEffect } from "./turnState.ts"
import { inCloudSandbox } from "./sandboxes/inCloudSandbox.ts"
import type { LowMemory } from "./sandboxes/Placement.ts"

const PERSIST_INTERVAL_MS = 500
const RUN_AGENT_WAIT = Duration.minutes(4)
const RESET_STOP_GRACE = Duration.seconds(5)
const PERSIST_BYTES_PER_SECOND = 256 * 1024
export const CONTINUE_PROMPT = "HinaCode stopped before your last turn finished. Continue where you left off."
const interruptedSend = () => new AgentError({ provider: "hinacode", message: "Message send interrupted" })

interface AgentRequest {
  readonly provider: ProviderId
  readonly description: string
  readonly prompt: string
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly background?: boolean | undefined
}

interface QueueOptions {
  readonly fromUser?: boolean | undefined
  readonly workspace?: WorkspaceChoice | undefined
  readonly messageId?: string | undefined
  readonly lowMemory?: StartOptions["lowMemory"]
  readonly when?: Effect.Effect<boolean, PersistenceError> | undefined
}

interface StopPress {
  readonly by: string
  readonly at: number
}

interface PendingSend {
  readonly stop: Deferred.Deferred<void>
  pressed?: StopPress
  queuedBehind?: boolean
}

interface StartOptions {
  readonly messageId?: string | undefined
  readonly lowMemory?: Effect.Effect<LowMemory | null, PersistenceError | NotFoundError> | undefined
}

interface SendOptions extends StartOptions {
  readonly workspace?: WorkspaceChoice | undefined
  readonly workspaceIfUnstarted?: boolean | undefined
  readonly onlyIfLimited?: boolean | undefined
  readonly scheduledId?: string | undefined
}

export type SendError =
  | AgentError
  | FolderMissingError
  | PersistenceError
  | NotFoundError
  | CommandError
  | ThreadStartedError
  | GitHubError
  | Schema.SchemaError
  | PullRequestElsewhereError
  | PullRequestUrlInvalidError
  | RootBusyError
  | WorktreesChangingError
  | WorktreeUnreachableError
  | BranchTakenError

export type RewindError =
  | AgentError
  | PersistenceError
  | NotFoundError
  | FolderMissingError
  | CommandError
  | PlatformError.PlatformError
  | ThreadBusyError
  | WorkspaceSharedError
  | CheckpointExpiredError

export type ResetError = AgentError | PersistenceError | NotFoundError | ThreadBusyError

const resumeAt = (thread: Thread): Deadline => {
  const reset = thread.usageLimit?.reset
  if (thread.status !== "limited" || reset?.autoResume !== true) return undefined
  return Date.parse(reset.at) + resumeGraceMs
}

const resumeIsDue = (thread: Thread, now: string) => (resumeAt(thread) ?? Infinity) <= Date.parse(now)

const deliveryAt = (message: ScheduledMessage): Deadline =>
  message.failure === undefined ? Date.parse(message.sendAt) : undefined

const isDue = (message: ScheduledMessage, now: string) => (deliveryAt(message) ?? Infinity) <= Date.parse(now)

const nextDeadline = (thread: Thread) => earliest([resumeAt(thread), ...thread.scheduled.map(deliveryAt)])

const bySendAt = (messages: ReadonlyArray<ScheduledMessage>) =>
  messages.toSorted((a, b) => Date.parse(a.sendAt) - Date.parse(b.sendAt))

interface ScheduleInput {
  readonly threadId: string
  readonly text: string
  readonly attachments: ReadonlyArray<Attachment>
  readonly workspace?: WorkspaceChoice | undefined
  readonly sendAt: string
  readonly by?: string | undefined
  readonly messageId?: string | undefined
}

export interface UserQuestion {
  readonly title: string
  readonly detail: string
  readonly serviceTool?: ServiceToolCall
}

export interface UserAnswer {
  readonly allowed: boolean
  readonly always: boolean
  readonly note: string | undefined
}

const unanswered = () => new AgentError({ provider: "hinacode", message: "The turn ended before the user answered." })

export class AgentRunner extends Context.Service<
  AgentRunner,
  {
    readonly send: (
      threadId: string,
      prompt: string,
      attachments: ReadonlyArray<Attachment>,
      options?: SendOptions,
    ) => Effect.Effect<void, SendError>
    readonly steer: (
      threadId: string,
      text: string,
      attachments: ReadonlyArray<Attachment>,
      options?: StartOptions,
    ) => Effect.Effect<void, SendError>
    readonly queue: (
      threadId: string,
      text: string,
      attachments: ReadonlyArray<Attachment>,
      options?: QueueOptions,
    ) => Effect.Effect<boolean, SendError>
    readonly unqueue: (
      threadId: string,
      id: string,
    ) => Effect.Effect<QueuedMessage | null, PersistenceError | NotFoundError | ThreadStartedError>
    readonly schedule: (input: ScheduleInput) => Effect.Effect<void, PersistenceError | NotFoundError>
    readonly reschedule: (
      threadId: string,
      id: string,
      sendAt: string,
    ) => Effect.Effect<void, PersistenceError | NotFoundError>
    readonly unschedule: (
      threadId: string,
      id: string,
    ) => Effect.Effect<ScheduledMessage | null, PersistenceError | NotFoundError>
    readonly sendDueSchedules: Effect.Effect<void, PersistenceError>
    readonly steerWhen: (input: {
      readonly threadId: string
      readonly text: string
      readonly attachments: ReadonlyArray<Attachment>
      readonly messageId?: string | undefined
      readonly lowMemory?: StartOptions["lowMemory"]
      readonly when: Effect.Effect<boolean, PersistenceError>
      readonly priority?: SteerPriority | undefined
      readonly fromUser?: boolean | undefined
      readonly orQueue?: boolean
    }) => Effect.Effect<boolean, SendError>
    readonly interrupt: (threadId: string, by?: string) => Effect.Effect<void>
    readonly stop: (threadId: string) => Effect.Effect<void>
    readonly abort: (threadId: string, message: string) => Effect.Effect<void>
    readonly isBusy: (threadId: string) => Effect.Effect<boolean>
    readonly isStopping: (threadId: string) => Effect.Effect<boolean>
    readonly release: <A, E>(threadId: string, whileIdle: Effect.Effect<A, E>) => Effect.Effect<Option.Option<A>, E>
    readonly turnEnded: (threadId: string) => Effect.Effect<void>
    readonly warm: (threadId: string) => Effect.Effect<void>
    readonly resumeAtReset: (
      threadId: string,
      enabled: boolean,
    ) => Effect.Effect<Thread, AgentError | PersistenceError | NotFoundError | ThreadStartedError>
    readonly continueInterrupted: (
      threadId: string,
      options?: { readonly messageId?: string },
    ) => Effect.Effect<void, SendError>
    readonly switchAccount: (
      threadId: string,
      accountId: string | null,
      options: { readonly resend: boolean },
    ) => Effect.Effect<Thread, SendError>
    readonly removeAccount: (accountId: string) => Effect.Effect<void, SendError | AccountInUseError>
    readonly switchAgent: (input: UpdateThread & { readonly provider: ProviderId }) => Effect.Effect<Thread, SendError>
    readonly rewind: (input: {
      readonly threadId: string
      readonly messageId: string
      readonly files: RewindFilesMode
    }) => Effect.Effect<RewoundTurn, RewindError>
    readonly reset: (threadId: string) => Effect.Effect<ThreadReset, ResetError>
    readonly race: (input: {
      readonly threadId: string
      readonly prompt: string
      readonly attachments: ReadonlyArray<Attachment>
      readonly workspace?: WorkspaceChoice | undefined
      readonly contenders: ReadonlyArray<RaceContender>
      readonly lowMemory?: StartOptions["lowMemory"]
    }) => Effect.Effect<ReadonlyArray<Thread>, SendError | ThreadBusyError>
    readonly pickRaceWinner: (
      threadId: string,
    ) => Effect.Effect<
      RaceWinnerResult,
      PersistenceError | NotFoundError | CommandError | WorktreeBusyError | ThreadBusyError | BotChatPendingError
    >
    readonly setAccessMode: (threadId: string, accessMode: AccessMode) => Effect.Effect<void, AgentError>
    readonly respondApproval: (
      requestId: string,
      decision: UserApprovalDecision,
      note?: string,
      byUser?: boolean,
    ) => Effect.Effect<void, PersistenceError | NotFoundError | UserOnlyApprovalError>
    readonly askUser: (
      threadId: string,
      ask: UserQuestion,
    ) => Effect.Effect<UserAnswer, AgentError | PersistenceError | NotFoundError>
    readonly askedIn: (requestId: string) => Effect.Effect<string | null>
    readonly respondQuestion: (requestId: string, answers: QuestionAnswers) => Effect.Effect<boolean>
    readonly requestSecret: (
      threadId: string,
      name: string,
      description: string,
    ) => Effect.Effect<Option.Option<string>, AgentError | PersistenceError | NotFoundError | ThreadStartedError>
    readonly respondSecret: (
      requestId: string,
      value: string | null,
    ) => Effect.Effect<void, PersistenceError | NotFoundError | SecretReferenceError>
    readonly saveSecret: (
      threadId: string,
      name: string,
      value: string,
    ) => Effect.Effect<void, PersistenceError | NotFoundError | SecretReferenceError>
    readonly transcript: (threadId: string) => Effect.Effect<RpcResponse<"threads.transcript">, PersistenceError>
    readonly todos: (threadId: string) => Effect.Effect<ReadonlyArray<Todo>, PersistenceError>
    readonly toolOutput: (call: ToolCallRef) => Effect.Effect<unknown, PersistenceError | NotFoundError>
    readonly listModels: (provider: ProviderId) => Effect.Effect<ReadonlyArray<ModelInfo>, AgentError>
    readonly limits: Effect.Effect<ReadonlyArray<AccountLimits>, PersistenceError>
    readonly refreshLimits: (target?: {
      readonly provider?: ProviderId
      readonly accountId?: string | null
    }) => Effect.Effect<ReadonlyArray<AccountLimits>, PersistenceError>
    readonly usage: (
      threadId: string,
    ) => Effect.Effect<ThreadUsage | null, AgentError | PersistenceError | NotFoundError>
    readonly contextBreakdown: (
      threadId: string,
    ) => Effect.Effect<ContextBreakdown | null, AgentError | PersistenceError | NotFoundError>
    readonly subagents: (threadId: string) => Effect.Effect<ReadonlyArray<Subagent>>
    readonly runAgent: (
      threadId: string,
      request: AgentRequest,
    ) => Effect.Effect<string, AgentError | PersistenceError | NotFoundError | FolderMissingError>
    readonly waitForAgent: (
      threadId: string,
      agentId: string,
    ) => Effect.Effect<string, AgentError | PersistenceError | NotFoundError>
    readonly stopSubagent: (
      threadId: string,
      subagentId: string,
    ) => Effect.Effect<void, AgentError | PersistenceError | NotFoundError>
    readonly backgroundTasks: (threadId: string) => Effect.Effect<ReadonlyArray<BackgroundTask>>
    readonly stopBackgroundTask: (
      threadId: string,
      taskId: string,
    ) => Effect.Effect<void, AgentError | PersistenceError | NotFoundError>
    readonly moveCommandToBackground: (
      threadId: string,
      callId: string,
    ) => Effect.Effect<boolean, AgentError | PersistenceError | NotFoundError>
    readonly listCommands: (
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<AgentCommand>, AgentError | PersistenceError | NotFoundError | FolderMissingError>
    readonly listProjectCommands: (
      projectId: string,
      provider: ProviderId,
    ) => Effect.Effect<ReadonlyArray<AgentCommand>, AgentError | PersistenceError | NotFoundError>
  }
>()("hinacode/AgentRunner") {}

const userMessage = (
  threadId: string,
  text: string,
  attachments: ReadonlyArray<Attachment>,
  now: string,
  id: string = randomUUID(),
  hasCheckpoint = false,
): Message => ({
  id,
  threadId,
  role: "user",
  parts: [
    ...(text === "" ? [] : [{ type: "text" as const, text }]),
    ...attachments.map((attachment) => ({ type: "attachment" as const, attachment })),
  ],
  createdAt: now,
  completedAt: now,
  usage: null,
  forkPoint: null,
  ...(hasCheckpoint ? { hasCheckpoint: true } : {}),
})

const lowMemoryMessage = (threadId: string, now: string, availableBytes: number): Message => ({
  ...openAssistantMessage(threadId, now),
  parts: [
    {
      type: "text",
      text: `This machine is low on memory, with ${(availableBytes / 1024 ** 3).toFixed(1)} GB free. This thread may be slow or get stopped.`,
      lowMemory: { availableBytes },
    },
  ],
  completedAt: now,
})

const openAssistantMessage = (threadId: string, now: string): Message => ({
  id: randomUUID(),
  threadId,
  role: "assistant",
  parts: [],
  createdAt: now,
  completedAt: null,
  usage: null,
  forkPoint: null,
})

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

const savedImage = (threadId: string, attachments: typeof Attachments.Service, record: Record<string, unknown>) => {
  const source = Predicate.isObject(record["source"]) ? (record["source"] as Record<string, unknown>) : record
  const mimeType = source["mimeType"] ?? source["media_type"]
  const data = source["data"]
  if (typeof mimeType !== "string" || typeof data !== "string") return Effect.succeed({ type: "image", mimeType })
  const name = `image${extensionForMime(mimeType)}`
  return attachments.stage(threadId, { dataUrl: `data:${mimeType};base64,${data}`, name }).pipe(
    Effect.map((attachment) => ({ type: "image", mimeType, attachment })),
    Effect.orElseSucceed(() => ({ type: "image", mimeType })),
  )
}

const withImagesSaved = (
  threadId: string,
  attachments: typeof Attachments.Service,
  value: unknown,
): Effect.Effect<unknown> => {
  if (Array.isArray(value)) return Effect.forEach(value, (item) => withImagesSaved(threadId, attachments, item))
  if (!Predicate.isObject(value)) return Effect.succeed(value)
  const record = value as Record<string, unknown>
  if (record["type"] === "image") return savedImage(threadId, attachments, record)
  return Effect.forEach(Object.entries(record), ([key, nested]) =>
    Effect.map(withImagesSaved(threadId, attachments, nested), (saved) => [key, saved] as const),
  ).pipe(Effect.map((entries) => Object.fromEntries(entries)))
}

type TurnEnvironment = AgentEnvironment & { readonly unreadablePaths: ReadonlyArray<string> }

const replaceLast = (messages: ReadonlyArray<Message>, message: Message) => [...messages.slice(0, -1), message]

const make = Effect.gen(function* () {
  const scope = yield* Effect.scope
  const threads = yield* Threads
  const worktrees = yield* Worktrees
  const scratch = yield* Scratch
  const secrets = yield* Secrets
  const threadSecrets = yield* ThreadSecrets
  const attachments = yield* Attachments
  const git = yield* Git
  const pullRequests = yield* PullRequests
  const sourceControl = yield* SourceControl
  const messages = yield* Messages
  const sql = yield* SqlClient.SqlClient
  const push = yield* Events
  const mcp = yield* McpCredentials
  const remoteServices = yield* RemoteServices
  const settings = yield* Settings
  const environments = yield* Effect.serviceOption(Environments)
  const naming = yield* ThreadNaming
  const accounts = yield* AgentAccounts
  const projects = yield* Projects
  const fs = yield* FileSystem.FileSystem
  const activeWorkspace = yield* makeActiveWorkspace
  const restoreWorkspace = (threadId: string) =>
    threads.get(threadId).pipe(
      Effect.flatMap(({ worktreeId, status }) =>
        worktreeId === null || status === "archived" ? Effect.void : Effect.asVoid(worktrees.restore(worktreeId)),
      ),
      Effect.andThen(activeWorkspace(threadId)),
    )
  const restoredWorkspace = (threadId: string) =>
    activeWorkspace(threadId).pipe(
      Effect.catchTag("FolderMissingError", () => Effect.succeed(null)),
      Effect.flatMap((workspace) =>
        workspace === null || workspace.worktreeRemoved ? restoreWorkspace(threadId) : Effect.succeed(workspace),
      ),
    )

  const providers: Record<ProviderId, AgentProvider> = {
    claude: yield* ClaudeProvider,
    codex: yield* CodexProvider,
    muse: yield* MuseProvider,
    opencode: yield* OpencodeProvider,
    magpie: yield* MagpieProvider,
    pi: yield* PiProvider,
    antigravity: yield* AntigravityProvider,
    sakana: yield* SakanaProvider,
    grok: yield* GrokProvider,
  }

  const listedModels = (provider: AgentProvider) =>
    provider.listModels.pipe(
      Effect.timeout(Duration.seconds(3)),
      Effect.orElseSucceed(() => null),
    )

  const deviceHubName = (hub: string | null) =>
    hub === null || Option.isNone(environments)
      ? Effect.succeed(hub)
      : environments.value.list.pipe(
          Effect.map(({ clouds }) => clouds.find((each) => each.id === hub)?.name ?? hub),
          Effect.orElseSucceed(() => hub),
        )

  const readOrNull = (path: string) => fs.readFileString(path).pipe(Effect.orElseSucceed(() => null))

  const projectBrief = ({ name, rootPath }: Project) =>
    Effect.all(
      {
        name: Effect.succeed(name),
        instructions: readOrNull(join(rootPath, INSTRUCTIONS_FILE)),
        memory: readOrNull(join(rootPath, MEMORY_FILE)),
      },
      { concurrency: "unbounded" },
    )

  const owningProject = (thread: Pick<Thread, "projectId" | "createdBy" | "ownerProjectId">) =>
    Effect.gen(function* () {
      const own = yield* projects.get(thread.projectId)
      if (own.kind === "bot") return { role: "coordinator" as const, project: own }
      if (thread.ownerProjectId !== undefined) {
        if (thread.ownerProjectId === null || thread.ownerProjectId === thread.projectId) return null
        const owner = yield* projects
          .get(thread.ownerProjectId)
          .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))
        return owner !== null && owner.kind === "bot" ? { role: "thread" as const, project: owner } : null
      }
      const creatorId = authorThreadIdOf(thread)
      if (creatorId === null) return null
      const project = yield* projects.get((yield* threads.get(creatorId)).projectId)
      return project.kind === "bot" ? { role: "thread" as const, project } : null
    }).pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))

  const isSandboxed = inCloudSandbox()

  const hasCloudSandboxes = Effect.gen(function* () {
    if (process.env["BOAT_API_KEY"] || process.env["BOAT_ID"]) return true
    const stored = yield* secrets.get(BOAT_API_KEY_SECRET).pipe(Effect.orElseSucceed(() => Option.none<string>()))
    return Option.isSome(stored) && stored.value.length > 0
  })

  const projectRole = (
    thread: Pick<Thread, "projectId" | "createdBy" | "ownerProjectId" | "projectBrief">,
  ): Effect.Effect<ProjectRole | null, PersistenceError> =>
    Effect.gen(function* () {
      const owner = yield* owningProject(thread)
      if (owner === null) {
        const portable = thread.projectBrief ?? null
        return portable === null ? null : { role: "thread", brief: portable, inCloudSandbox: isSandboxed }
      }
      const brief = yield* projectBrief(owner.project)
      if (owner.role === "thread") return { role: "thread", brief, inCloudSandbox: isSandboxed }
      const [all, sandboxesEnabled] = yield* Effect.all([projects.listWithRepositories, hasCloudSandboxes])
      return {
        role: "coordinator",
        brief,
        placement: owner.project.placement,
        sandboxesEnabled,
        folders: all.filter(({ id }) => owner.project.folderIds.includes(id)),
      }
    })

  const subagentInstructions = (
    experimental: ExperimentalSettings,
    environment: AgentEnvironment,
    project: ProjectRole | null = null,
  ) =>
    Effect.gen(function* () {
      const settingsValue = yield* settings.get
      const enabled = enabledProviders(settingsValue)
      const listed = yield* Effect.all(
        Record.map(providers, (provider, id) => (enabled.includes(id) ? listedModels(provider) : Effect.succeed(null))),
        { concurrency: "unbounded" },
      )
      return agentInstructions(
        experimental,
        environment,
        subagentChoices(listed, settingsValue.modelPresets, enabled),
        yield* deviceHubName(experimental.devicesOn),
        project === null ? null : projectInstructions(project),
      )
    })

  type LimitsKey = Pick<AccountLimits, "provider" | "accountId">
  const cachedLimits = yield* Cache.make({
    lookup: (key: string) => {
      const { provider, accountId } = JSON.parse(key) as LimitsKey
      return accounts.home(accountId).pipe(
        Effect.flatMap(providers[provider].planLimits),
        Effect.orElseSucceed(() => null),
        Effect.map((limits): AccountLimits => ({ provider, accountId, limits })),
      )
    },
    capacity: 64,
    timeToLive: Duration.minutes(1),
  })

  const readAllLimits = Effect.gen(function* () {
    const added = yield* accounts.list
    const keys = Object.values(providers).flatMap(({ id }): ReadonlyArray<LimitsKey> => [
      { provider: id, accountId: null },
      ...added.filter((account) => account.provider === id).map((account) => ({ provider: id, accountId: account.id })),
    ])
    return yield* Effect.forEach(keys, (key) => Cache.get(cachedLimits, JSON.stringify(key)), {
      concurrency: "unbounded",
    })
  })

  const turns = yield* FiberMap.make<string>()
  const deliveries = yield* FiberMap.make<string>()
  const busyThreads = new Set<string>()
  interface PendingWake {
    isLifted: boolean
    stoppedBy?: { readonly by: string; readonly at: number }
    readonly settled: Deferred.Deferred<void>
  }
  const wakeStoppedBy = (waking: PendingWake) => waking.stoppedBy
  const wakingThreads = new Map<string, Set<PendingWake>>()
  const stoppingThreads = new Map<string, { by: string; at: number; count: number }>()
  const addWaking = (threadId: string, waking: PendingWake) => {
    const activeStop = stoppingThreads.get(threadId)
    if (activeStop !== undefined) {
      waking.isLifted = false
      waking.stoppedBy = { by: activeStop.by, at: activeStop.at }
    }
    let set = wakingThreads.get(threadId)
    if (set === undefined) {
      set = new Set()
      wakingThreads.set(threadId, set)
    }
    set.add(waking)
  }
  const removeWaking = (threadId: string, waking: PendingWake) => {
    const set = wakingThreads.get(threadId)
    if (set === undefined) return
    set.delete(waking)
    if (set.size === 0) wakingThreads.delete(threadId)
  }
  const markWakingStopped = (threadId: string, by: string, press: { readonly by: string; readonly at: number }) => {
    const set = wakingThreads.get(threadId)
    if (set === undefined) return
    for (const waking of set) {
      waking.isLifted = false
      if (by === "user" || waking.stoppedBy === undefined) waking.stoppedBy = press
    }
  }
  const warnedShortages = new Map<string, number>()
  const queuedLowMemory = new Map<string, StartOptions["lowMemory"]>()
  const pendingSends = new Map<string, PendingSend>()
  const pendingScheduledSends = new Map<string, Deferred.Deferred<void>>()
  const activeTurns = new Map<string, ReturnType<typeof makeTurn>>()
  const approvals = new Map<string, ApprovalRequest>()
  const userApprovals = new Map<
    string,
    { readonly threadId: string; readonly answer: Deferred.Deferred<UserAnswer, AgentError> }
  >()
  const deniedCalls = new Set<string>()
  const questions = new Map<string, QuestionRequest>()
  const secretRequests = new Map<
    string,
    { readonly request: SecretRequest; readonly answer: Deferred.Deferred<Option.Option<string>, AgentError> }
  >()
  const threadLocks = new Map<string, Semaphore.Semaphore>()
  const raceLocks = new Map<string, Semaphore.Semaphore>()
  const subagents = new Map<string, Map<string, Subagent>>()
  const agentRuns = new Map<
    string,
    {
      readonly threadId: string
      readonly stop: Effect.Effect<void>
      readonly reply: Deferred.Deferred<string, AgentError | PersistenceError | NotFoundError>
    }
  >()
  const backgroundTasks = new Map<string, ReadonlyArray<BackgroundTask>>()
  const transcriptSeqs = new Map<string, number>()
  const lastResets = new Map<string, string>()
  const resetting = new Map<string, Deferred.Deferred<void>>()
  const warms = yield* FiberMap.make<string>()
  const namings = yield* FiberMap.make<string>()
  const titlesBeforeNaming = new Map<string, string>()

  const afterReset = (threadId: string): Effect.Effect<void> =>
    Effect.suspend(() => {
      const running = resetting.get(threadId)
      return running === undefined ? Effect.void : Effect.andThen(Deferred.await(running), afterReset(threadId))
    })

  yield* messages.closeInterrupted
  yield* threads.resetInterrupted

  const inTransaction = <A, E>(effect: Effect.Effect<A, E>) =>
    sql
      .withTransaction(effect)
      .pipe(Effect.catchTag("SqlError", (error) => Effect.fail(persistence("agentRunner.transaction")(error))))

  const updateThread = (input: Parameters<typeof threads.update>[0]) =>
    threads.update(input).pipe(Effect.tap((thread) => push.publish({ type: "thread.updated", thread })))

  const mayDeliver = (threadId: string, { id, text }: QueuedMessage) =>
    Effect.gen(function* () {
      if (!isPeerMessageId(id)) return true
      const senderId = peerMessageSender(id) ?? parsePeerMessage(text)?.fromProjectId ?? null
      return senderId !== null && (yield* projects.exchangeMessages(senderId, (yield* threads.get(threadId)).projectId))
    })

  const nextQueued = (threadId: string) =>
    Effect.gen(function* () {
      const { queue } = yield* threads.get(threadId)
      const unsent = yield* Effect.filter(queue, (queued) => Effect.map(messages.has(queued.id), (sent) => !sent))
      if (unsent.length < queue.length) yield* updateThread({ id: threadId, queue: unsent })
      for (const queued of unsent) if (yield* mayDeliver(threadId, queued)) return queued
      return undefined
    })

  const isReady = (threadId: string, id: string) =>
    threads.get(threadId).pipe(
      Effect.flatMap(({ queue }) => {
        const message = queue.find((queued) => queued.id === id)
        return message === undefined ? Effect.succeed(false) : mayDeliver(threadId, message)
      }),
      Effect.catchTag("NotFoundError", () => Effect.succeed(false)),
    )

  const removeScheduled = (threadId: string, id: string) =>
    Effect.gen(function* () {
      const thread = yield* threads.get(threadId)
      if (!thread.scheduled.some((message) => message.id === id)) return
      yield* updateThread({ id: threadId, scheduled: thread.scheduled.filter((message) => message.id !== id) })
    })

  const waitsOnUser = (threadId: string) =>
    [...approvals.values(), ...questions.values(), ...[...secretRequests.values()].map(({ request }) => request)].some(
      (request) => request.threadId === threadId,
    )

  const isBusy = (threadId: string) =>
    busyThreads.has(threadId) || activeTurns.has(threadId) || pendingSends.has(threadId)

  const exclusive =
    (threadId: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) => {
      let lock = threadLocks.get(threadId)
      if (lock === undefined) threadLocks.set(threadId, (lock = Semaphore.makeUnsafe(1)))
      return Semaphore.withPermit(lock, effect)
    }

  const exclusiveRace =
    (raceId: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) => {
      let lock = raceLocks.get(raceId)
      if (lock === undefined) raceLocks.set(raceId, (lock = Semaphore.makeUnsafe(1)))
      return Semaphore.withPermit(lock, effect)
    }

  const respondApproval = (requestId: string, decision: UserApprovalDecision, note?: string, byUser = false) =>
    Effect.suspend((): Effect.Effect<void, PersistenceError | NotFoundError | UserOnlyApprovalError> => {
      const request = approvals.get(requestId)
      if (request === undefined) return Effect.void
      const text = note?.trim() || undefined
      const asked = userApprovals.get(requestId)
      if (asked !== undefined) {
        if (decision !== "deny" && !byUser) return Effect.fail(new UserOnlyApprovalError({ requestId }))
        const always = decision === "allow_always" && request.serviceTool !== undefined
        return Effect.asVoid(Deferred.succeed(asked.answer, { allowed: decision !== "deny", always, note: text }))
      }
      return Effect.gen(function* () {
        if (decision === "deny" && request.callId !== undefined) deniedCalls.add(request.callId)
        const providerDecision = decision === "allow_always" ? "allow" : decision
        const delivered = yield* providers[request.provider].respondApproval(requestId, providerDecision, text)
        if (text === undefined || delivered) return
        const steers = activeTurns.get(request.threadId)?.provider.steer !== undefined
        const { queue } = yield* threads.get(request.threadId)
        yield* updateThread({
          id: request.threadId,
          queue: [{ id: randomUUID(), text, attachments: [], ...(steers && { steer: true as const }) }, ...queue],
        })
      }).pipe(exclusive(request.threadId))
    })

  const listSubagents = (threadId: string) => [...(subagents.get(threadId)?.values() ?? [])].toReversed()

  const updateSubagent = (threadId: string, subagent: Subagent) => {
    if (subagent.startedAt <= (lastResets.get(threadId) ?? "")) return Effect.void
    let byId = subagents.get(threadId)
    if (byId === undefined) subagents.set(threadId, (byId = new Map()))
    byId.set(subagent.id, subagent)
    return push.publish({ type: "thread.subagents", threadId, subagents: listSubagents(threadId) })
  }

  const markSubagentsStopped = (threadId: string) =>
    Effect.gen(function* () {
      const byId = subagents.get(threadId)
      const running = [...(byId?.values() ?? [])].filter((subagent) => subagent.status === "running")
      if (byId === undefined || running.length === 0) return
      const endedAt = yield* nowIso
      for (const subagent of running) byId.set(subagent.id, { ...subagent, status: "stopped", endedAt })
      yield* push.publish({ type: "thread.subagents", threadId, subagents: listSubagents(threadId) })
    })

  const closeProviderSession = (thread: Thread) =>
    Effect.gen(function* () {
      yield* FiberMap.remove(warms, thread.id)
      const close = providers[thread.provider].closeSession
      if (close !== undefined) yield* close(thread.id, yield* accounts.home(thread.accountId))
      yield* markSubagentsStopped(thread.id)
    })

  const stopAgentRuns = (threadId: string) =>
    Effect.forEach(
      [...agentRuns].filter(([, run]) => run.threadId === threadId),
      ([id, run]) =>
        Effect.andThen(
          Effect.sync(() => agentRuns.delete(id)),
          Effect.flatMap(Deferred.isDone(run.reply), (done) => (done ? Effect.void : run.stop)),
        ),
      { discard: true },
    )

  const waitForAgent = (threadId: string, agentId: string) =>
    Effect.suspend(() => {
      const run = agentRuns.get(agentId)
      if (run?.threadId !== threadId) {
        return Effect.fail(
          new AgentError({ provider: "hinacode", message: `No agent ${agentId} runs in this thread's turn.` }),
        )
      }
      return Deferred.await(run.reply).pipe(
        Effect.timeoutOption(RUN_AGENT_WAIT),
        Effect.map(
          Option.getOrElse(
            () =>
              `The agent is still running. Call ${WAIT_AGENT_TOOL} with agentId "${agentId}" to keep waiting for its reply.`,
          ),
        ),
      )
    })

  const publishTranscript = (event: DistributiveOmit<TranscriptPush, "seq">, { whole = false } = {}) => {
    const threadId = transcriptThreadId(event)
    const seq = (transcriptSeqs.get(threadId) ?? 0) + 1
    transcriptSeqs.set(threadId, seq)
    const numbered = { ...event, seq }
    return push.publish(whole ? numbered : previewPush(numbered))
  }

  const gitOutput = (cwd: string, args: ReadonlyArray<string>) =>
    git.run(cwd, args).pipe(
      Effect.map((out) => out.trim()),
      Effect.option,
    )

  const openSecrets = (thread: Thread) =>
    Effect.gen(function* () {
      const { url } = yield* mcp.connectionFor(thread.id)
      const token = yield* threadSecrets.grant(thread.id)
      yield* scratch.writeSecretCommand(thread, { url: new URL(SECRET_PATH, url).href, token })
    }).pipe(Effect.catch((error) => Effect.logWarning("secret command could not be written", thread.id, error)))

  const closeSecrets = (threadId: string) =>
    Effect.andThen(threadSecrets.revoke(threadId), scratch.removeSecretCommand(threadId))

  const readEnvironment = (thread: Thread, { cwd, rootPath }: ActiveWorkspace) =>
    Effect.all(
      [
        gitOutput(cwd, ["branch", "--show-current"]),
        gitOutput(cwd, ["remote", "get-url", "origin"]),
        scratch.ensure(thread),
        scratch.ensureTmp(thread.id),
        scratch.unreadableBy(thread.id),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Effect.map(([branch, remote, scratchDirectory, tmpDirectory, unreadablePaths]): TurnEnvironment => ({
        gitRepository: Option.isSome(branch),
        branch: Option.getOrNull(branch) || null,
        cwd,
        rootPath,
        remote: Option.getOrNull(remote) || null,
        platform: process.platform,
        scratchDirectory,
        tmpDirectory,
        unreadablePaths,
      })),
    )

  const serviceConnections = (threadId: string, provider: ProviderId) =>
    Effect.gen(function* () {
      const services = yield* remoteServices.forAgents.pipe(
        Effect.catch((error) => Effect.as(Effect.logWarning("could not read the remote services", error), [])),
      )
      const connection = yield* mcp.connectionFor(threadId)
      return services.map(({ name, version }) => ({
        name,
        version,
        connection: connectionOf(provider, {
          ...connection,
          url: new URL(servicePath(name), connection.url).href,
        }),
      }))
    })

  const sessionInput = (
    thread: Thread,
    provider: AgentProvider,
    cwd: string,
    home: AccountHome | null,
    environment: TurnEnvironment,
  ) =>
    Effect.gen(function* () {
      const [mcpServer, { experimental, autoCompactTokens }] = yield* Effect.all([
        Effect.map(mcp.connectionFor(thread.id), (connection) => connectionOf(provider.id, connection)),
        settings.get,
      ])
      const project = yield* projectRole(thread)
      const services = yield* serviceConnections(thread.id, provider.id)
      const input: SessionInput = {
        threadId: thread.id,
        cwd,
        tmpDirectory: environment.tmpDirectory,
        model: thread.model,
        effort: thread.effort,
        fastMode: thread.fastMode,
        autoCompactTokens: autoCompactTokens[provider.id],
        accessMode: thread.accessMode,
        resumeSessionId: thread.providerSessionId ?? thread.forkedFrom?.sessionId ?? null,
        forkAt: thread.providerSessionId === null ? (thread.forkedFrom?.checkpoint ?? null) : null,
        home,
        mcpServer,
        services,
        coordinator: project?.role === "coordinator",
        instructions: yield* subagentInstructions(experimental, environment, project),
        unreadablePaths: environment.unreadablePaths,
      }
      return input
    })

  const refreshPullRequests = (thread: Thread, { branch }: { readonly branch: boolean }) =>
    Effect.gen(function* () {
      const linked = (yield* pullRequests.list(thread.id)).map((link) => link.url)
      yield* Effect.forEach(linked, sourceControl.refresh, { concurrency: "unbounded", discard: true })
      if (!branch || thread.worktreeId === null) return
      const pullRequest = yield* worktrees.pullRequest(thread.worktreeId)
      if (pullRequest !== null && !linked.includes(pullRequest.url)) yield* sourceControl.refresh(pullRequest.url)
    }).pipe(Effect.ignore, Effect.forkIn(scope), Effect.asVoid)

  const insertMessage = (message: Message) =>
    messages.insert(message).pipe(Effect.andThen(publishTranscript({ type: "message.created", message })))

  const makeTurn = (
    thread: Thread,
    provider: AgentProvider,
    cwd: string,
    home: AccountHome | null,
    initial: Message,
    stop: Deferred.Deferred<void>,
    checkpointMessageId?: string,
    pipelineRunId: string | null = null,
    pipelineStageRunId: string | null = pipelineStageRunIdOf(checkpointMessageId),
  ) => {
    let turnMessages: ReadonlyArray<Message> = [initial]
    let state = initialTurnState(thread.providerSessionId)
    let persistedAt = Date.now()
    let persistedBytes = 0
    let abortMessage: string | undefined
    const resetBefore = lastResets.get(thread.id)
    const wasReset = () => lastResets.get(thread.id) !== resetBefore
    const dirty = new Map<string, Message>()
    const subagentCalls = new Set<string>()
    const pullRequestCalls = new Set<string>()

    const persist = Effect.suspend(() => {
      const changed = turnMessages.flatMap((message) => {
        const previous = dirty.get(message.id)
        return previous === undefined ? [] : [{ message, previous }]
      })
      dirty.clear()
      persistedAt = Date.now()
      const unsaved = new Map(changed.map(({ message, previous }) => [message.id, previous]))
      return Effect.forEach(changed, ({ message, previous }) =>
        messages.update(message, previous).pipe(Effect.tap(() => Effect.sync(() => unsaved.delete(message.id)))),
      ).pipe(
        Effect.tapError(() => Effect.sync(() => unsaved.forEach((previous, id) => dirty.set(id, previous)))),
        Effect.map((writes) => {
          persistedBytes = writes.reduce((total, { bytes }) => total + bytes, 0)
        }),
      )
    })

    const setTurnMessages = (next: ReadonlyArray<Message>) => {
      next.forEach((message, index) => {
        const saved = turnMessages[index]
        if (saved !== undefined && message !== saved && !dirty.has(message.id)) dirty.set(message.id, saved)
      })
      turnMessages = next
    }

    const apply = (event: AgentEvent) =>
      Effect.gen(function* () {
        if (wasReset()) return
        if (event.type === "tool_call_started" && spawnsSubagent(event)) subagentCalls.add(event.callId)
        if (event.type === "tool_call_started" && touchesPullRequest(event.input)) pullRequestCalls.add(event.callId)
        if (event.type === "tool_call_finished" && pullRequestCalls.delete(event.callId)) {
          yield* refreshPullRequests(thread, { branch: true })
        }
        const whole = event.type === "tool_call_finished" && subagentCalls.has(event.callId)
        yield* publishTranscript({ type: "thread.event", threadId: thread.id, event }, { whole })
        setTurnMessages(foldTranscript(turnMessages, event, yield* nowIso))

        if (event.type === "approval_requested") approvals.set(event.request.id, event.request)
        if (event.type === "approval_resolved") approvals.delete(event.requestId)
        if (event.type === "question_requested") questions.set(event.request.id, event.request)
        if (event.type === "question_resolved") questions.delete(event.requestId)
        const [after, effects] = step(state, event, { waitsOnUser: waitsOnUser(thread.id) })
        yield* Effect.forEach(effects, perform, { discard: true })
        state = after
        if (event.type === "turn_completed" || event.type === "turn_failed") {
          yield* refreshPullRequests(thread, { branch: false })
        }
        const interval = Math.max(PERSIST_INTERVAL_MS, (persistedBytes / PERSIST_BYTES_PER_SECOND) * 1000)
        if (dirty.size > 0 && Date.now() - persistedAt >= interval) yield* persist
      })

    const recordTurnEnd = threads
      .captureWorkingTree(cwd)
      .pipe(
        Effect.flatMap((tree) => threads.recordTurnEnd({ threadId: thread.id, tree, messageId: checkpointMessageId })),
      )

    const perform = (effect: TurnEffect) => {
      switch (effect.type) {
        case "bind_session":
          return updateThread({ id: thread.id, providerSessionId: effect.providerSessionId })
        case "drop_session":
          return updateThread({ id: thread.id, providerSessionId: null })
        case "set_status":
          return Effect.andThen(
            isThreadBusy(effect.status) ? Effect.void : Effect.andThen(Effect.uninterruptible(persist), recordTurnEnd),
            effect.status === "limited" && pipelineRunId !== null
              ? persistPipelineLimitedStatus(
                  thread.id,
                  pipelineRunId,
                  pipelineStageRunId,
                  effect.stop,
                  effect.usageLimit,
                )
              : effect.status === "idle" &&
                  effect.stop !== "failed" &&
                  effect.stop !== "stopped" &&
                  pipelineRunId !== null &&
                  pipelineStageRunId !== null
                ? persistPipelineStageFinished(
                    thread.id,
                    pipelineRunId,
                    pipelineStageRunId,
                    effect.stop,
                    effect.usageLimit,
                  )
                : updateThread({
                    id: thread.id,
                    status: effect.status,
                    stop: effect.stop,
                    ...(effect.usageLimit !== undefined && { usageLimit: effect.usageLimit }),
                  }),
          )
        case "fail_late":
          return updateThread({ id: thread.id, stop: "failed" })
        case "steer_held":
          return steerHeld
      }
    }

    const deltas = makeDeltaCoalescer({ apply, exclusive: exclusive(thread.id), scope })

    const handle = (received: AgentEvent) =>
      Effect.gen(function* () {
        if (wasReset()) return
        if (finishing && concernsWaiting(received)) return
        const event: AgentEvent =
          received.type === "tool_call_finished"
            ? {
                ...received,
                output: yield* withImagesSaved(thread.id, attachments, received.output),
                ...(deniedCalls.delete(received.callId) && received.isError && { denied: true as const }),
              }
            : received.type === "turn_completed" && received.forkPoint !== undefined
              ? {
                  ...received,
                  forkPoint: { ...received.forkPoint, owner: { provider: provider.id, accountId: thread.accountId } },
                }
              : received.type === "turn_failed" && (yield* Deferred.isDone(stop))
                ? abortMessage === undefined
                  ? { ...received, stopped: true }
                  : {
                      type: "turn_failed",
                      message: abortMessage,
                      ...(received.sessionLost && { sessionLost: true }),
                    }
                : received
        if (event.type === "subagent_updated") return yield* updateSubagent(thread.id, event.subagent)
        if (event.type === "approval_requested" && !event.request.userOnly) {
          const current = yield* threads.get(thread.id)
          const isAskedLater = asksUserAboutFolders(current, event.request).pipe(
            Effect.provideService(Projects, projects),
          )
          if (current.accessMode === "full" || (yield* isAskedLater)) {
            return yield* Effect.asVoid(providers[event.request.provider].respondApproval(event.request.id, "allow"))
          }
        }
        yield* deltas.offer(event)
      }).pipe(exclusive(thread.id))

    const steerHeld: Effect.Effect<void> = Effect.gen(function* () {
      if (provider.steer === undefined || waitsOnUser(thread.id)) return
      const held = (yield* threads.get(thread.id)).queue.filter((message) => message.steer)
      for (const message of held) {
        if (!(yield* mayDeliver(thread.id, message))) continue
        const dequeue = Effect.gen(function* () {
          const { queue } = yield* threads.get(thread.id)
          yield* updateThread({ id: thread.id, queue: queue.filter((queued) => queued.id !== message.id) })
        })
        yield* steerTurn(message.text, message.attachments, "next", message.id, dequeue)
      }
    }).pipe(Effect.catch((error) => Effect.logWarning("held message did not steer", error)))

    const steerOrHold = (
      text: string,
      attachments: ReadonlyArray<Attachment>,
      when: Effect.Effect<boolean, PersistenceError>,
      messageId: string,
      priority: SteerPriority,
    ) =>
      Effect.gen(function* () {
        if (finishing) return "finished" as const
        if (provider.steer === undefined || !(yield* when)) return false
        const stopping = Deferred.isDoneUnsafe(stop)
        if (!stopping && !waitsOnUser(thread.id)) {
          return (yield* steerTurn(text, attachments, priority, messageId)) ? true : ("refused" as const)
        }
        const { queue } = yield* threads.get(thread.id)
        const held = { id: messageId, text, attachments, ...(!stopping && { steer: true as const }) }
        yield* updateThread({ id: thread.id, queue: [...queue, held] })
        return true
      }).pipe(exclusive(thread.id))

    const steer = (
      text: string,
      attachments: ReadonlyArray<Attachment>,
      when: Effect.Effect<boolean, PersistenceError>,
      messageId: string,
      priority: SteerPriority,
    ): Effect.Effect<boolean | "finished", SendError> =>
      Effect.gen(function* () {
        let refused = false
        while (true) {
          const openedBefore = Deferred.isDoneUnsafe(opened)
          const steered = yield* steerOrHold(text, attachments, when, messageId, priority)
          if (steered === true || steered === false || (steered === "finished" && !refused)) return steered
          refused = true
          yield* steered === "refused" && !openedBefore
            ? Effect.raceFirst(Deferred.await(opened), Deferred.await(ended))
            : Deferred.await(ended)
          if (Deferred.isDoneUnsafe(ended)) return yield* afterRefusedTurn(text, attachments, when, messageId)
        }
      })

    const afterRefusedTurn = (
      text: string,
      attachments: ReadonlyArray<Attachment>,
      when: Effect.Effect<boolean, PersistenceError>,
      messageId: string,
    ) =>
      Effect.suspend((): Effect.Effect<boolean | "finished", PersistenceError | NotFoundError> =>
        state.outcome === "completed" && !Deferred.isDoneUnsafe(stop)
          ? Effect.succeed("finished" as const)
          : Effect.gen(function* () {
              if (wasReset() || !(yield* when)) return false
              const { queue } = yield* threads.get(thread.id)
              yield* updateThread({ id: thread.id, queue: [...queue, { id: messageId, text, attachments }] })
              return true
            }).pipe(exclusive(thread.id)),
      )

    const steerTurn = (
      text: string,
      attachments: ReadonlyArray<Attachment>,
      priority: SteerPriority,
      messageId: string,
      alsoOnRecord: Effect.Effect<void, PersistenceError | NotFoundError> = Effect.void,
    ) =>
      Effect.gen(function* () {
        if (provider.steer === undefined) return false
        yield* deltas.flush
        if (Deferred.isDoneUnsafe(stop)) return false
        const accepted = yield* provider.steer(
          thread.id,
          expandDocumentCommand(expandArtifactSkill(text)),
          attachments,
          priority,
          holdWithdrawn(messageId),
        )
        if (!accepted) return false
        const now = yield* nowIso
        yield* inTransaction(
          insertMessage(userMessage(thread.id, text, attachments, now, messageId)).pipe(Effect.andThen(alsoOnRecord)),
        )
        const current = turnMessages.at(-1)!
        const closed: Message = { ...current, completedAt: now }
        setTurnMessages(replaceLast(turnMessages, closed))
        yield* persist
        yield* publishTranscript({ type: "message.updated", message: closed })

        const next = openAssistantMessage(thread.id, now)
        yield* insertMessage(next)
        turnMessages = [...turnMessages, next]
        return true
      })

    const holdWithdrawn = (messageId: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (wasReset() || resetting.has(thread.id)) return
        yield* deltas.flush
        const transcript = yield* liveMessages(thread.id)
        const index = transcript.findIndex(({ id }) => id === messageId)
        const sent = transcript[index]
        if (sent === undefined) return
        const message: QueuedMessage = {
          id: messageId,
          text: messageText(sent),
          attachments: sent.parts.flatMap((part) => (part.type === "attachment" ? [part.attachment] : [])),
        }
        const later = transcript.slice(index + 1)
        const { queue } = yield* threads.get(thread.id)
        yield* inTransaction(
          messages.remove(message.id).pipe(Effect.andThen(updateThread({ id: thread.id, queue: [message, ...queue] }))),
        )
        yield* publishTranscript({
          type: "transcript.truncated",
          threadId: thread.id,
          beforeMessageId: message.id,
        })
        yield* Effect.forEach(later, (kept) => publishTranscript({ type: "message.created", message: kept }))
      }).pipe(
        exclusive(thread.id),
        Effect.catch((error) => Effect.logWarning("could not hold a withdrawn message", error)),
      )

    let next: QueuedMessage | undefined
    let finishing = false
    let cutByShutdown = false
    const opened = Deferred.makeUnsafe<void>()
    const ended = Deferred.makeUnsafe<void>()
    const withdraw = (event: AgentEvent) => publishTranscript({ type: "thread.event", threadId: thread.id, event })
    const finish = Effect.gen(function* () {
      finishing = true
      yield* closeSecrets(thread.id)
      yield* deltas.flush
      for (const [id, request] of approvals) {
        if (request.threadId !== thread.id) continue
        approvals.delete(id)
        yield* withdraw({ type: "approval_resolved", requestId: id })
      }
      for (const [id, { threadId, answer }] of userApprovals) {
        if (threadId !== thread.id) continue
        userApprovals.delete(id)
        yield* Deferred.fail(answer, unanswered())
      }
      for (const [id, request] of questions) {
        if (request.threadId !== thread.id) continue
        questions.delete(id)
        yield* withdraw({ type: "question_resolved", requestId: id })
      }
      for (const [id, { request, answer }] of secretRequests) {
        if (request.threadId !== thread.id) continue
        secretRequests.delete(id)
        yield* withdraw({ type: "secret_resolved", requestId: id })
        yield* Deferred.fail(answer, unanswered())
      }
      yield* stopAgentRuns(thread.id)
      if (provider.subagentChanges === undefined) yield* markSubagentsStopped(thread.id)
      const last = turnMessages.at(-1)!
      const closed: Message =
        last.completedAt === null ? { ...last, parts: failRunningParts(last.parts), completedAt: yield* nowIso } : last
      setTurnMessages(replaceLast(turnMessages, closed))
      yield* persist
      if (closed !== last) yield* publishTranscript({ type: "message.updated", message: closed })
      if (isThreadBusy(state.status)) {
        const interrupted = cutByShutdown && !(yield* Deferred.isDone(stop))
        yield* Effect.andThen(
          recordTurnEnd,
          updateThread({
            id: thread.id,
            ...(interrupted ? { status: "interrupted" } : { status: "idle", stop: "failed" }),
          }),
        )
      }
      if (state.outcome !== "completed" || (yield* Deferred.isDone(stop))) return
      if (isStopped(yield* threads.get(thread.id))) return
      const picked = yield* nextQueued(thread.id)
      if (!Deferred.isDoneUnsafe(stop)) next = picked
    }).pipe(
      Effect.catch((error) => Effect.logError("failed to finish turn", error)),
      Effect.ensuring(
        Effect.sync(() => {
          if (next === undefined) busyThreads.delete(thread.id)
          activeTurns.delete(thread.id)
          Deferred.doneUnsafe(ended, Effect.void)
        }),
      ),
      exclusive(thread.id),
      Effect.andThen(
        Effect.suspend(() => (next === undefined ? Effect.void : Effect.forkDetach(startQueued(thread.id, next)))),
      ),
    )

    const follow = (events: Stream.Stream<AgentEvent, AgentError | PersistenceError>) =>
      openSecrets(thread).pipe(
        Effect.andThen(Stream.runForEach(events, handle)),
        Effect.andThen(
          Effect.suspend(() =>
            isThreadBusy(state.status) && Deferred.isDoneUnsafe(stop) ? handle(interruptedTurn) : Effect.void,
          ),
        ),
        Effect.catchTag("AgentError", ({ message, loginCommand }) =>
          handle({
            type: "turn_failed",
            message,
            ...(loginCommand !== undefined && { signedOut: true, loginCommand }),
          }),
        ),
        Effect.catch((error) => Effect.logError("turn bookkeeping failed", error)),
        Effect.onInterrupt(() => Effect.sync(() => (cutByShutdown = true))),
        Effect.ensuring(finish),
      )

    const run = (prompt: string, attachments: ReadonlyArray<Attachment>, environment: TurnEnvironment) =>
      follow(
        Stream.unwrap(
          Effect.gen(function* () {
            const input = yield* sessionInput(thread, provider, cwd, home, environment)
            if (yield* Deferred.isDone(stop)) {
              return Stream.succeed(interruptedTurn)
            }
            return provider.runTurn({
              ...input,
              prompt,
              attachments,
              onOpen: Deferred.succeed(opened, undefined),
              ...(checkpointMessageId !== undefined && { onWithdrawn: holdWithdrawn(checkpointMessageId) }),
            })
          }),
        ),
      )

    const interrupt = (message?: string) =>
      Effect.gen(function* () {
        abortMessage ??= message
        yield* Deferred.succeed(stop, undefined)
        yield* provider.interrupt(thread.id)
      })

    return {
      provider,
      steer,
      run,
      follow,
      handle,
      stop,
      interrupt,
      messages: () => turnMessages,
      isFinishing: () => finishing,
    }
  }

  const subagentModel = (request: AgentRequest, threadModel: string | null) =>
    Effect.gen(function* () {
      const { modelPresets, providerEnabled } = yield* settings.get
      if (!providerEnabled[request.provider]) {
        return yield* new AgentError({
          provider: request.provider,
          message: `${providerInfo[request.provider].name} is disabled in Settings.`,
        })
      }
      if (providerInfo[request.provider].subagentModels === "picked") {
        const listed = yield* providers[request.provider].listModels.pipe(Effect.orElseSucceed(() => null))
        const resolved = pickedSubagentModel({
          agent: providerInfo[request.provider].name,
          requested: request.model,
          threadModel,
          picked: modelPresets[request.provider],
          listed: (listed ?? []).map(({ id }) => id),
        })
        if (resolved.kind === "refused") {
          return yield* new AgentError({ provider: request.provider, message: resolved.message })
        }
        return resolved.model
      }
      const model = request.model ?? threadModel ?? (yield* providers[request.provider].listModels)[0]?.id
      if (model === undefined) {
        return yield* new AgentError({ provider: request.provider, message: "This agent lists no models." })
      }
      return model
    })

  const runAgent = (threadId: string, request: AgentRequest) =>
    Effect.gen(function* () {
      const turn = activeTurns.get(threadId)
      if (turn === undefined) {
        return yield* new AgentError({ provider: "hinacode", message: "Agents run only during this thread's turn." })
      }
      const thread = yield* threads.get(threadId)
      const provider = providers[request.provider]
      const sameProvider = request.provider === thread.provider
      const model = yield* subagentModel(request, sameProvider ? thread.model : null)
      const effort =
        request.effort ??
        (yield* provider.listModels.pipe(Effect.orElseSucceed(() => []))).find((listed) => listed.id === model)
          ?.defaultEffort
      const workspace = yield* activeWorkspace(threadId)
      const [home, environment, mcpServer, services, { experimental, autoCompactTokens }, startedAt] =
        yield* Effect.all([
          accounts.home(sameProvider ? thread.accountId : null),
          readEnvironment(thread, workspace),
          Effect.map(mcp.connectionFor(threadId), (connection) => connectionOf(request.provider, connection)),
          serviceConnections(threadId, request.provider),
          settings.get,
          nowIso,
        ])
      const instructions = yield* subagentInstructions(experimental, environment)

      const id = randomUUID()
      const sessionId = subagentSessionId(threadId, id)
      const callId = spawningCallId(turn.messages(), request.prompt) ?? sessionId
      let subagent: Subagent = {
        id,
        provider: request.provider,
        model,
        ...(effort && { effort }),
        label: request.description,
        callId,
        status: "running",
        summary: null,
        lastTool: null,
        toolUses: 0,
        tokens: null,
        startedAt,
        endedAt: null,
      }
      const update = (patch: Partial<Subagent>) => updateSubagent(threadId, (subagent = { ...subagent, ...patch }))

      let reply = ""
      let failure: string | null = null
      let stopped = false
      if (activeTurns.get(threadId) !== turn || turn.isFinishing()) {
        return yield* new AgentError({
          provider: "hinacode",
          message: "This thread's turn ended before the agent started.",
        })
      }
      const finalReply = Deferred.makeUnsafe<string, AgentError | PersistenceError | NotFoundError>()
      agentRuns.set(id, {
        threadId,
        stop: Effect.suspend(() => {
          stopped = true
          return provider.interrupt(sessionId)
        }),
        reply: finalReply,
      })
      yield* update({})

      const forward = (event: AgentEvent) => {
        switch (event.type) {
          case "text_delta":
            reply += event.text
            return Effect.void
          case "tool_call_started":
            reply = ""
            return Effect.andThen(
              turn.handle({ ...event, parentCallId: event.parentCallId ?? callId }),
              update({ toolUses: (subagent.toolUses ?? 0) + 1, lastTool: event.name }),
            )
          case "approval_requested":
            return turn.handle({ ...event, request: { ...event.request, threadId } })
          case "question_requested":
            return turn.handle({ ...event, request: { ...event.request, threadId } })
          case "tool_call_finished":
          case "file_changed":
          case "approval_resolved":
          case "question_resolved":
            return turn.handle(event)
          case "turn_completed":
            return event.usage === undefined
              ? Effect.void
              : update({ tokens: event.usage.inputTokens + event.usage.outputTokens })
          case "turn_failed":
            failure = event.message
            return Effect.void
          case "turn_limited":
            failure = "This agent hit its usage limit."
            return Effect.void
          default:
            return Effect.void
        }
      }

      const execution = provider
        .runTurn({
          threadId: sessionId,
          prompt: request.prompt,
          attachments: [],
          cwd: workspace.cwd,
          tmpDirectory: environment.tmpDirectory,
          model,
          effort: request.effort ?? null,
          fastMode: false,
          autoCompactTokens: autoCompactTokens[provider.id],
          accessMode: thread.accessMode,
          resumeSessionId: null,
          forkAt: null,
          home,
          mcpServer,
          services,
          instructions,
          unreadablePaths: environment.unreadablePaths,
        })
        .pipe(
          Stream.runForEach(forward),
          Effect.catchTag("AgentError", (error) => Effect.sync(() => (failure = error.message))),
          Effect.onInterrupt(() =>
            Effect.sync(() => (stopped = true)).pipe(Effect.andThen(provider.interrupt(sessionId))),
          ),
          Effect.ensuring(
            Effect.gen(function* () {
              const status = stopped ? "stopped" : failure === null ? "completed" : "failed"
              yield* update({ status, summary: failure ?? (reply.trim() || null), endedAt: yield* nowIso })
              yield* provider.closeSession?.(sessionId, home).pipe(Effect.ignore) ?? Effect.void
            }),
          ),
          Effect.andThen(
            Effect.suspend(() => {
              if (stopped) {
                return Effect.fail(
                  new AgentError({ provider: request.provider, message: "The user stopped this agent." }),
                )
              }
              if (failure !== null) return Effect.fail(new AgentError({ provider: request.provider, message: failure }))
              return Effect.succeed(reply.trim())
            }),
          ),
        )
      yield* Effect.forkIn(
        Effect.flatMap(Effect.exit(execution), (exit) => Deferred.done(finalReply, exit)),
        scope,
      )
      if (request.background === true) {
        return `The agent runs in the background. Call ${WAIT_AGENT_TOOL} with agentId "${id}" for its reply before you end your turn, because it stops when the turn ends.`
      }
      return yield* waitForAgent(threadId, id)
    })

  const liveMessages = (threadId: string) =>
    Effect.gen(function* () {
      const turnBeforeRead = activeTurns.get(threadId)
      const persisted = yield* messages.list(threadId)
      const turns = [turnBeforeRead, activeTurns.get(threadId)]
      const live = new Map(turns.flatMap((turn) => turn?.messages() ?? []).map((message) => [message.id, message]))
      return persisted.map((message) => live.get(message.id) ?? message)
    })

  const promptForSession = (thread: Thread, prompt: string) =>
    Effect.gen(function* () {
      if (thread.providerSessionId !== null) return prompt
      if (thread.sideOf !== null) {
        const unseen = unseenSince(yield* liveMessages(thread.sideOf), thread.forkedFrom)
        const history = yield* messages.list(thread.id)
        return sidechatPrompt({ history, unseen, prompt })
      }
      if (thread.forkedFrom !== null) return prompt
      const history = yield* messages.list(thread.id)
      if (!history.some(({ role }) => role === "user")) return prompt
      const lastSwitch = history.flatMap((message) => message.parts).findLast((part) => part.type === "agent_switch")
      const from = lastSwitch?.type === "agent_switch" ? lastSwitch.from : thread.provider
      return handoffPrompt({ messages: history, from, to: thread.provider, prompt })
    })

  const nameThreadWithPullRequestScope = (thread: Thread, prompt: string) =>
    Effect.gen(function* () {
      if ((yield* projects.get(thread.projectId)).kind === "bot") return
      const links = yield* pullRequests.list(thread.id)
      yield* naming.nameFromPrompt(thread, prompt, links.length === 0 ? "titleAndBranch" : "title")
    }).pipe(Effect.catch((error) => Effect.logWarning("thread naming failed", error)))

  const saveStop = (threadId: string, press: StopPress) =>
    threads.askStop(threadId, press.by, press.at).pipe(
      Effect.andThen(announce(threadId)),
      Effect.catch((error) => Effect.logWarning("could not save a pressed Stop", threadId, error)),
    )

  const liftStop = (threadId: string) =>
    Effect.suspend(() => {
      const turn = activeTurns.get(threadId)
      const waking = wakingThreads.get(threadId)
      if (waking !== undefined) {
        for (const pending of waking) if (pending.stoppedBy === undefined) pending.isLifted = true
      }
      return turn === undefined || Deferred.isDoneUnsafe(turn.stop) ? Effect.void : threads.liftStop(threadId)
    })

  const announce = (threadId: string) =>
    threads.get(threadId).pipe(
      Effect.flatMap((thread) => push.publish({ type: "thread.updated", thread })),
      Effect.ignore,
    )

  const startTurn = (
    threadId: string,
    prompt: string,
    attachments: ReadonlyArray<Attachment>,
    options: SendOptions,
    stop: Deferred.Deferred<void>,
    when: Effect.Effect<boolean, PersistenceError>,
    sentToWorktreeId: string | null,
    lowMemory: LowMemory | null,
  ) =>
    Effect.gen(function* () {
      const checkStopped = Deferred.isDone(stop).pipe(
        Effect.flatMap((stopped) => (stopped ? Effect.fail(interruptedSend()) : Effect.void)),
      )
      const pending = yield* Effect.gen(function* () {
        yield* checkStopped
        if (!(yield* when)) return null
        let thread = yield* threads.get(threadId)
        if (options.onlyIfLimited && thread.status !== "limited") return null
        if (thread.status === "draft") {
          thread = yield* threads.promoteDraft(threadId)
          yield* push.publish({ type: "thread.updated", thread })
        }
        const first = !(yield* threads.started(threadId))
        const unnamed =
          first &&
          ((yield* threads.workStartedAt(threadId)) === null || titlesBeforeNaming.get(threadId) === thread.title)
        if (first && thread.sideOf !== null) {
          const parent = yield* threads.get(thread.sideOf)
          const forkPoint = latestForkPoint(parent.provider, yield* liveMessages(parent.id))
          thread = yield* threads.rebaseSidechat(threadId, parent, forkPoint)
          yield* push.publish({ type: "thread.updated", thread })
        }
        if (options.workspace && (!options.workspaceIfUnstarted || (first && thread.worktreeId === null))) {
          const prepared = yield* threads.prepareWorkspace(threadId, options.workspace)
          thread = prepared.thread
          yield* push.publish({ type: "thread.updated", thread })
          if (prepared.pullRequestUrl !== null) yield* pullRequests.link(threadId, prepared.pullRequestUrl)
        }
        return { first, unnamed, worktreeId: thread.worktreeId }
      }).pipe(exclusive(threadId))
      if (pending === null) return false

      if (pending.worktreeId !== null) {
        yield* unlessStopped(stop, worktrees.whenPrepared(pending.worktreeId))
      }

      return yield* Effect.gen(function* () {
        const admitted = yield* worktrees.exclusive(
          Effect.gen(function* () {
            yield* checkStopped
            if (!(yield* when)) return null
            const thread = yield* threads.get(threadId)
            if (options.onlyIfLimited && thread.status !== "limited") return null
            if (thread.status === "archived") {
              return yield* new AgentError({ provider: "hinacode", message: "Cannot send to an archived thread" })
            }
            const provider = providers[thread.provider]
            const home = yield* accounts.home(thread.accountId)
            const workspace = yield* activeWorkspace(threadId)
            const { cwd, worktreeId } = workspace
            if (sentToWorktreeId !== null && worktreeId !== sentToWorktreeId) {
              return yield* new AgentError({
                provider: "hinacode",
                message: "This thread's worktree was removed before the turn started",
              })
            }
            const [tree, environment] = yield* Effect.all(
              [threads.captureWorkingTree(cwd), readEnvironment(thread, workspace)],
              {
                concurrency: "unbounded",
              },
            )
            yield* checkStopped
            if (!(yield* when)) return null
            yield* threads.recordTurnBase({ threadId, tree })
            const agentPrompt = yield* promptForSession(thread, expandDocumentCommand(expandArtifactSkill(prompt)))
            const now = yield* nowIso
            const user = userMessage(
              threadId,
              prompt,
              attachments,
              now,
              options.messageId ?? options.scheduledId,
              tree !== null,
            )
            const warns = lowMemory !== null && (pending.first || warnedShortages.get(threadId) !== lowMemory.shortage)
            const warning = warns ? lowMemoryMessage(threadId, now, lowMemory.availableBytes) : null
            const assistant = openAssistantMessage(threadId, now)
            const running = yield* inTransaction(
              Effect.gen(function* () {
                yield* messages.insert(user)
                if (tree !== null) yield* threads.recordTurnCheckpoint({ threadId, messageId: user.id, baseTree: tree })
                if (options.scheduledId !== undefined) yield* removeScheduled(threadId, options.scheduledId)
                if (warning !== null) yield* messages.insert(warning)
                yield* messages.insert(assistant)
                const { queue } = yield* threads.get(threadId)
                return yield* threads.update({
                  id: threadId,
                  status: "running",
                  queue: queue.filter((queued) => queued.id !== user.id),
                })
              }),
            )
            yield* publishTranscript({ type: "message.created", message: user })
            if (warning !== null) yield* publishTranscript({ type: "message.created", message: warning })
            if (warns) warnedShortages.set(threadId, lowMemory.shortage)
            queuedLowMemory.delete(user.id)
            yield* publishTranscript({ type: "message.created", message: assistant })
            yield* push.publish({ type: "thread.updated", thread: running })
            const pipelineRunId = pipelineIdOf(thread.createdBy) !== null ? yield* activePipelineRunId(thread.id) : null
            return {
              thread,
              environment,
              agentPrompt,
              turn: makeTurn(thread, provider, cwd, home, assistant, stop, user.id, pipelineRunId),
            }
          }),
        )
        if (admitted === null) return false
        const { thread: currentThread, environment, agentPrompt, turn } = admitted
        activeTurns.set(threadId, turn)
        const pressed = pendingSends.get(threadId)?.pressed
        pendingSends.delete(threadId)
        if (pressed !== undefined) yield* saveStop(threadId, pressed)
        if (options.scheduledId !== undefined) pendingScheduledSends.delete(options.scheduledId)
        yield* FiberMap.run(turns, threadId, turn.run(agentPrompt, attachments, environment))
        if (
          pending.unnamed &&
          currentThread.createdBy === "user" &&
          currentThread.sideOf === null &&
          prompt.trim() !== ""
        ) {
          titlesBeforeNaming.set(threadId, currentThread.title)
          yield* FiberMap.run(
            namings,
            threadId,
            nameThreadWithPullRequestScope(currentThread, prompt).pipe(
              Effect.andThen(Effect.sync(() => titlesBeforeNaming.delete(threadId))),
            ),
          )
        }
        return true
      }).pipe(exclusive(threadId))
    })

  const releaseSend = (threadId: string, pending: PendingSend, started: boolean) =>
    Effect.gen(function* () {
      if (!started && pending.pressed !== undefined) {
        yield* threads
          .stopBeforeStart(threadId, pending.pressed.by, pending.pressed.at)
          .pipe(Effect.catch((error) => Effect.logWarning("could not save a pressed Stop", threadId, error)))
        yield* announce(threadId)
      }
      if (pendingSends.get(threadId) === pending) pendingSends.delete(threadId)
    })

  const unlessStopped = <A, E>(stop: Deferred.Deferred<void>, work: Effect.Effect<A, E>) =>
    Effect.raceFirst(work, Effect.andThen(Deferred.await(stop), Effect.fail(interruptedSend()))).pipe(
      Effect.tap(() => (Deferred.isDoneUnsafe(stop) ? Effect.fail(interruptedSend()) : Effect.void)),
    )

  const startClaimed = (
    threadId: string,
    prompt: string,
    attachments: ReadonlyArray<Attachment>,
    options: SendOptions,
    when: Effect.Effect<boolean, PersistenceError>,
    stop = Deferred.makeUnsafe<void>(),
  ): Effect.Effect<boolean, SendError> =>
    Effect.gen(function* () {
      const pending: PendingSend = { stop }
      pendingSends.set(threadId, pending)
      if (options.scheduledId !== undefined) pendingScheduledSends.set(options.scheduledId, stop)
      const release = (started: boolean) =>
        Effect.gen(function* () {
          yield* releaseSend(threadId, pending, started)
          if (options.scheduledId !== undefined) pendingScheduledSends.delete(options.scheduledId)
          if (started) return
          busyThreads.delete(threadId)
          if (pending.queuedBehind === true && pending.pressed === undefined) yield* startNextQueued(threadId)
        })
      return yield* Effect.gen(function* () {
        const lowMemory = yield* unlessStopped(stop, options.lowMemory ?? Effect.succeed(null))
        const { worktreeId } = yield* restoredWorkspace(threadId)
        return yield* startTurn(threadId, prompt, attachments, options, stop, when, worktreeId, lowMemory)
      }).pipe(Effect.onExit((exit) => release(Exit.isSuccess(exit) && exit.value)))
    })

  const sendWhen = (
    threadId: string,
    prompt: string,
    attachments: ReadonlyArray<Attachment>,
    options: SendOptions,
    when: Effect.Effect<boolean, PersistenceError>,
  ): Effect.Effect<boolean, SendError> =>
    Effect.gen(function* () {
      yield* afterReset(threadId)
      if (busyThreads.has(threadId)) {
        return yield* new AgentError({
          provider: "hinacode",
          message: "A turn is already running on this thread",
          threadBusy: true,
        })
      }
      busyThreads.add(threadId)
      return yield* startClaimed(threadId, prompt, attachments, options, when)
    })

  const send = (threadId: string, prompt: string, attachments: ReadonlyArray<Attachment>, options: SendOptions = {}) =>
    sendWhen(threadId, prompt, attachments, options, Effect.succeed(true)).pipe(Effect.asVoid)

  const queue = (
    threadId: string,
    text: string,
    attachments: ReadonlyArray<Attachment>,
    { messageId = randomUUID(), when = Effect.succeed(true), workspace, lowMemory }: QueueOptions = {},
  ) =>
    Effect.gen(function* () {
      yield* afterReset(threadId)
      const queued = yield* Effect.gen(function* () {
        if (!busyThreads.has(threadId)) return "send" as const
        const starting = pendingSends.get(threadId)
        if (starting !== undefined) starting.queuedBehind = true
        if (!(yield* when)) return "declined" as const
        const thread = yield* threads.get(threadId)
        yield* updateThread({ id: threadId, queue: [...thread.queue, { id: messageId, text, attachments }] })
        if (lowMemory !== undefined) queuedLowMemory.set(messageId, lowMemory)
        return "queued" as const
      }).pipe(exclusive(threadId))
      if (queued === "send")
        return yield* sendWhen(threadId, text, attachments, { messageId, workspace, lowMemory }, when)
      return queued === "queued"
    })

  const unqueue = (threadId: string, id: string) =>
    Effect.gen(function* () {
      const thread = yield* threads.get(threadId)
      const message = thread.queue.find((queued) => queued.id === id)
      if (message === undefined) return null
      yield* updateThread({ id: threadId, queue: thread.queue.filter((queued) => queued.id !== id) })
      queuedLowMemory.delete(id)
      return message
    }).pipe(exclusive(threadId))

  const startQueued = (threadId: string, message: QueuedMessage): Effect.Effect<void> =>
    Effect.suspend(() => {
      const stop = Deferred.makeUnsafe<void>()
      return startClaimed(
        threadId,
        message.text,
        message.attachments,
        { messageId: message.id, lowMemory: queuedLowMemory.get(message.id) },
        isReady(threadId, message.id),
        stop,
      ).pipe(
        Effect.catch((error) => Effect.logWarning("queued message did not start", error).pipe(Effect.as(false))),
        Effect.flatMap((started) =>
          started || Deferred.isDoneUnsafe(stop) ? Effect.void : startNextQueued(threadId, message),
        ),
      )
    })

  const startNextQueued = (threadId: string, skipped?: QueuedMessage): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (busyThreads.has(threadId)) return undefined
      if (skipped !== undefined && (yield* isReady(threadId, skipped.id))) return undefined
      const next = yield* nextQueued(threadId)
      if (next === undefined) return undefined
      if (busyThreads.has(threadId)) {
        const starting = pendingSends.get(threadId)
        if (starting !== undefined) starting.queuedBehind = true
        return undefined
      }
      busyThreads.add(threadId)
      return next
    }).pipe(
      exclusive(threadId),
      Effect.flatMap((next) => (next === undefined ? Effect.void : Effect.forkDetach(startQueued(threadId, next)))),
      Effect.catch((cause) => Effect.logError("failed to start the next queued message", cause)),
    )

  const steerWhen: typeof AgentRunner.Service.steerWhen = (input) =>
    Effect.suspend(() => {
      const { threadId, text, attachments, when, messageId = randomUUID(), lowMemory, priority = "now" } = input
      if (resetting.has(threadId)) return Effect.andThen(afterReset(threadId), steerWhen({ ...input, messageId }))
      if (input.fromUser)
        return Effect.andThen(
          liftStop(threadId),
          steerWhen({
            ...input,
            messageId,
            fromUser: undefined,
            orQueue: input.orQueue || wakingThreads.has(threadId),
          }),
        )
      const turn = activeTurns.get(threadId)
      if (turn === undefined && !input.orQueue)
        return sendWhen(threadId, text, attachments, { messageId, lowMemory }, when)
      if (turn?.provider.steer !== undefined) {
        return Effect.flatMap(turn.steer(text, attachments, when, messageId, priority), (steered) =>
          steered === "finished" ? steerWhen({ ...input, messageId }) : Effect.succeed(steered),
        )
      }
      return queue(threadId, text, attachments, { messageId, when, lowMemory })
    })

  const activePipelineRunId = (threadId: string) =>
    sql<{ readonly id: string }>`
      SELECT id FROM pipeline_run
      WHERE thread_id = ${threadId} AND status IN ('queued', 'running', 'waiting_limit')
      LIMIT 1
    `.pipe(
      Effect.map((rows) => rows[0]?.id ?? null),
      Effect.mapError(persistence("agentRunner.activePipelineRunId")),
    )

  const hasActivePipelineRun = (threadId: string) => activePipelineRunId(threadId).pipe(Effect.map((id) => id !== null))

  const persistPipelineStageFinished = (
    threadId: string,
    pipelineRunId: string,
    pipelineStageRunId: string,
    stop: Parameters<typeof threads.update>[0]["stop"],
    usageLimit: Parameters<typeof threads.update>[0]["usageLimit"],
  ) =>
    Effect.gen(function* () {
      const updated = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const nextThread = yield* threads.update({
              id: threadId,
              status: "idle",
              stop,
              ...(usageLimit !== undefined && { usageLimit }),
            })
            const stopReason = nextThread.lastStop?.reason ?? null
            if (nextThread.status === "idle" && stopReason !== "failed" && stopReason !== "stopped") {
              yield* sql`
                UPDATE pipeline_stage_run
                SET summary = ${`Completed in thread ${threadId}`}
                WHERE id = ${pipelineStageRunId}
                  AND run_id = ${pipelineRunId}
                  AND stage_kind = 'agent'
                  AND status = 'running'
                  AND summary IS NULL
              `
            }
            return nextThread
          }),
        )
        .pipe(Effect.catchTag("SqlError", (cause) => Effect.fail(persistence("agentRunner.pipelineFinish")(cause))))
      yield* push.publish({ type: "thread.updated", thread: updated })
      return updated
    })

  const persistPipelineLimitedStatus = (
    threadId: string,
    pipelineRunId: string,
    pipelineStageRunId: string | null,
    stop: Parameters<typeof threads.update>[0]["stop"],
    usageLimit: Parameters<typeof threads.update>[0]["usageLimit"],
  ) =>
    Effect.gen(function* () {
      const now = yield* nowIso
      const updated = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql<{ readonly status: string }>`
              SELECT status FROM pipeline_run WHERE id = ${pipelineRunId}
            `
            const runStatus = rows[0]?.status ?? null
            const stillActive = runStatus === "queued" || runStatus === "running" || runStatus === "waiting_limit"
            const sanitizedLimit =
              usageLimit == null || usageLimit.reset === null
                ? usageLimit
                : stillActive
                  ? { ...usageLimit, reset: { ...usageLimit.reset, autoResume: false } }
                  : { ...usageLimit, reset: null }
            const nextThread = yield* threads.update({
              id: threadId,
              status: "limited",
              stop,
              ...(sanitizedLimit !== undefined && { usageLimit: sanitizedLimit }),
            })
            if (pipelineStageRunId !== null && (runStatus === "running" || runStatus === "waiting_limit")) {
              yield* sql`
                UPDATE pipeline_run
                SET status = 'waiting_limit', updated_at = ${now}
                WHERE id = ${pipelineRunId}
                  AND status IN ('running', 'waiting_limit')
                  AND EXISTS (
                    SELECT 1 FROM pipeline_stage_run
                    WHERE id = ${pipelineStageRunId}
                      AND run_id = pipeline_run.id
                      AND stage_index = pipeline_run.current_stage_index
                      AND stage_kind = 'agent'
                      AND status = 'running'
                  )
              `
            }
            return nextThread
          }),
        )
        .pipe(Effect.catchTag("SqlError", (cause) => Effect.fail(persistence("agentRunner.pipelineLimit")(cause))))
      yield* push.publish({ type: "thread.updated", thread: updated })
      return updated
    })

  const resumeAtReset = (threadId: string, enabled: boolean) =>
    Effect.gen(function* () {
      const updated = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const thread = yield* threads.get(threadId)
            const limit = thread.usageLimit
            if (thread.status !== "limited" || limit === null || limit.reset === null) {
              return yield* new AgentError({ provider: thread.provider, message: "This limit has no automatic reset" })
            }
            if (enabled && pipelineIdOf(thread.createdBy) !== null && (yield* hasActivePipelineRun(thread.id))) {
              return yield* new AgentError({
                provider: thread.provider,
                message: "Active pipeline runs manage their own limit recovery",
              })
            }
            return yield* threads.update({
              id: threadId,
              usageLimit: { ...limit, reset: { ...limit.reset, autoResume: enabled } },
            })
          }),
        )
        .pipe(Effect.catchTag("SqlError", (cause) => Effect.fail(persistence("agentRunner.resumeAtReset")(cause))))
      yield* push.publish({ type: "thread.updated", thread: updated })
      return updated
    }).pipe(exclusive(threadId))

  const isInterrupted = (threadId: string) =>
    threads.get(threadId).pipe(
      Effect.map(({ status }) => status === "interrupted"),
      Effect.catchTag("NotFoundError", () => Effect.succeed(false)),
    )

  const continueInterrupted = (threadId: string, options?: { readonly messageId?: string }) =>
    Effect.suspend(() =>
      busyThreads.has(threadId)
        ? Effect.void
        : sendWhen(threadId, CONTINUE_PROMPT, [], options ?? {}, isInterrupted(threadId)).pipe(Effect.asVoid),
    )

  const consumeDueResume = (threadId: string, now: string) =>
    Effect.gen(function* () {
      const thread = yield* threads.get(threadId)
      const limit = thread.usageLimit
      if (busyThreads.has(thread.id) || limit?.reset == null || !resumeIsDue(thread, now)) return
      if (pipelineIdOf(thread.createdBy) !== null && (yield* hasActivePipelineRun(thread.id))) {
        yield* updateThread({
          id: thread.id,
          usageLimit: { ...limit, reset: { ...limit.reset, autoResume: false } },
        })
        return
      }
      yield* updateThread({ id: thread.id, usageLimit: { ...limit, reset: { ...limit.reset, autoResume: false } } })
      return yield* lastPrompt(thread.id)
    }).pipe(exclusive(threadId))

  const lastPrompt = (threadId: string) =>
    messages.list(threadId).pipe(Effect.map((list) => list.findLast((message) => message.role === "user")))

  const resend = (threadId: string, prompt: Message) =>
    sendWhen(
      threadId,
      prompt.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
      prompt.parts.flatMap((part) => (part.type === "attachment" ? [part.attachment] : [])),
      {},
      wasSent(threadId, prompt.id),
    )

  const resumeDue = (list: ReadonlyArray<Thread>, now: string) =>
    Effect.gen(function* () {
      const due = list.filter((thread) => resumeIsDue(thread, now))
      for (const candidate of due) {
        yield* Effect.gen(function* () {
          const prompt = yield* consumeDueResume(candidate.id, now)
          if (prompt !== undefined) yield* resend(candidate.id, prompt)
        }).pipe(Effect.catch((error) => Effect.logWarning("automatic resume failed", error)))
      }
    })

  const schedule = ({ threadId, text, attachments, workspace, sendAt, by, messageId = randomUUID() }: ScheduleInput) =>
    Effect.gen(function* () {
      const thread = yield* threads.promoteDraft(threadId)
      const message: ScheduledMessage = {
        id: messageId,
        text,
        attachments,
        sendAt,
        ...(workspace && { workspace }),
        ...(by !== undefined && { by }),
      }
      yield* updateThread({ id: threadId, scheduled: bySendAt([...thread.scheduled, message]) })
    }).pipe(exclusive(threadId))

  const sending = new Set<string>()

  const wasSent = (threadId: string, id: string) =>
    messages.list(threadId).pipe(Effect.map((stored) => stored.some((message) => message.id === id)))

  const stopDelivery = (id: string) =>
    Effect.gen(function* () {
      while (sending.has(id)) {
        const pending = pendingScheduledSends.get(id)
        if (pending !== undefined) yield* Deferred.succeed(pending, undefined)
        yield* Effect.sleep("20 millis")
      }
    })

  const reschedule = (threadId: string, id: string, sendAt: string) =>
    stopDelivery(id).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const thread = yield* threads.get(threadId)
          if (!thread.scheduled.some((message) => message.id === id)) return
          if (yield* wasSent(threadId, id)) return yield* removeScheduled(threadId, id)
          const moved = thread.scheduled.map((message) => {
            if (message.id !== id) return message
            const { failure: _failure, by: _by, ...asTheUsers } = message
            return { ...asTheUsers, sendAt }
          })
          yield* updateThread({ id: threadId, scheduled: bySendAt(moved) })
        }).pipe(exclusive(threadId)),
      ),
    )

  const unschedule = (threadId: string, id: string) =>
    stopDelivery(id).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const message = (yield* threads.get(threadId)).scheduled.find((scheduled) => scheduled.id === id)
          if (message === undefined) return null
          const sent = yield* wasSent(threadId, id)
          yield* removeScheduled(threadId, id)
          return sent ? null : message
        }).pipe(exclusive(threadId)),
      ),
    )

  const claimDue = (threadId: string, now: string) =>
    Effect.gen(function* () {
      const message = (yield* threads.get(threadId)).scheduled.find((scheduled) => isDue(scheduled, now))
      if (message === undefined) return undefined
      if (yield* wasSent(threadId, message.id)) {
        yield* removeScheduled(threadId, message.id)
        return undefined
      }
      sending.add(message.id)
      return message
    }).pipe(exclusive(threadId))

  const isScheduled = (threadId: string, id: string) =>
    threads.get(threadId).pipe(
      Effect.map(({ scheduled }) => scheduled.some((message) => message.id === id)),
      Effect.catchTag("NotFoundError", () => Effect.succeed(false)),
    )

  const queueScheduled = (threadId: string, message: ScheduledMessage) =>
    Effect.gen(function* () {
      if (!busyThreads.has(threadId)) return false
      const thread = yield* threads.get(threadId)
      if (!thread.scheduled.some((scheduled) => scheduled.id === message.id)) return true
      const starting = pendingSends.get(threadId)
      if (starting !== undefined) starting.queuedBehind = true
      yield* updateThread({
        id: threadId,
        queue: [...thread.queue, { id: message.id, text: message.text, attachments: message.attachments }],
        scheduled: thread.scheduled.filter((scheduled) => scheduled.id !== message.id),
      })
      return true
    }).pipe(exclusive(threadId))

  const markScheduledFailed = (threadId: string, id: string, failure: string) =>
    Effect.gen(function* () {
      const thread = yield* threads.get(threadId)
      if (!thread.scheduled.some((message) => message.id === id)) return
      const scheduled = thread.scheduled.map((message) => (message.id === id ? { ...message, failure } : message))
      yield* updateThread({ id: threadId, scheduled })
    }).pipe(exclusive(threadId))

  const deliverScheduled = (threadId: string, message: ScheduledMessage) =>
    Effect.gen(function* () {
      let thread = yield* threads.get(threadId)
      const held = senderMayNotStart(thread, message.by)
      if (held !== null) {
        const why = held === "stopped" ? "the user stopped it" : "it keeps failing"
        return yield* new AgentError({
          provider: thread.provider,
          message: `An agent planned this message, but ${why}.`,
        })
      }
      yield* liftStop(threadId)
      if (thread.status === "archived") {
        thread = yield* threads.unarchive(threadId)
        yield* push.publish({ type: "thread.updated", thread })
      }
      const fresh = thread.worktreeId === null && !(yield* threads.started(threadId))
      const workspace = fresh ? message.workspace : undefined
      if (workspace === undefined && (yield* queueScheduled(threadId, message))) return
      yield* sendWhen(
        threadId,
        message.text,
        message.attachments,
        { workspace, scheduledId: message.id },
        isScheduled(threadId, message.id),
      )
    })

  const deliverDue = (threadId: string) =>
    Effect.gen(function* () {
      const message = yield* claimDue(threadId, yield* nowIso)
      if (message === undefined) return
      yield* deliverScheduled(threadId, message).pipe(
        Effect.catch((error) =>
          Effect.logWarning("scheduled message did not send", error).pipe(
            Effect.andThen(markScheduledFailed(threadId, message.id, error.message)),
          ),
        ),
        Effect.ensuring(Effect.sync(() => sending.delete(message.id))),
      )
    }).pipe(Effect.catch((error) => Effect.logWarning("could not deliver a scheduled message", error)))

  const sendDue = (list: ReadonlyArray<Thread>, now: string) =>
    Effect.forEach(
      list.filter((thread) => thread.scheduled.some((message) => isDue(message, now))),
      (thread) => FiberMap.run(deliveries, thread.id, deliverDue(thread.id), { onlyIfMissing: true }),
      { discard: true },
    )

  const sendDueSchedules = Effect.gen(function* () {
    yield* sendDue(yield* threads.list, yield* nowIso)
  })

  const runDue = Effect.gen(function* () {
    const list = yield* threads.list
    const now = yield* nowIso
    yield* resumeDue(list, now)
    yield* sendDue(list, now)
    return earliest(list.map(nextDeadline))
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("deadline check failed", error).pipe(Effect.andThen(Clock.currentTimeMillis)),
    ),
  )

  const copySessionToAccount = (thread: Thread, accountId: string | null) =>
    Effect.gen(function* () {
      const sessionId = thread.providerSessionId ?? thread.forkedFrom?.sessionId ?? null
      if (sessionId === null) return
      const provider = providers[thread.provider]
      if (provider.copySession === undefined) return yield* new ThreadStartedError({ id: thread.id })
      yield* provider.copySession(sessionId, yield* accounts.home(thread.accountId), yield* accounts.home(accountId))
    })

  const moveToAccount = (thread: Thread, accountId: string | null) =>
    updateThread({
      id: thread.id,
      accountId,
      ...(thread.status === "limited" && { status: "idle" }),
    })

  const switchAccount: typeof AgentRunner.Service.switchAccount = (threadId, accountId, options) =>
    Effect.gen(function* () {
      const switched = yield* Effect.gen(function* () {
        if (busyThreads.has(threadId)) {
          return yield* new AgentError({ provider: "hinacode", message: "Wait for the turn to end to switch accounts" })
        }
        const current = yield* threads.get(threadId)
        if (accountId === current.accountId) return { thread: current, prompt: undefined }
        if (accountId !== null && (yield* accounts.get(accountId)).provider !== current.provider) {
          return yield* new NotFoundError({ entity: "account", id: accountId })
        }
        yield* copySessionToAccount(current, accountId)
        const thread = yield* moveToAccount(current, accountId)
        return { thread, prompt: options.resend ? yield* lastPrompt(threadId) : undefined }
      }).pipe(exclusive(threadId))
      if (switched.prompt !== undefined) yield* resend(threadId, switched.prompt)
      return switched.thread
    })

  const removeAccount: typeof AgentRunner.Service.removeAccount = (accountId) =>
    Effect.gen(function* () {
      const { provider } = yield* accounts.get(accountId)
      const onAccount = yield* threads.onAccount(accountId)
      const running = onAccount.filter((thread) => busyThreads.has(thread.id)).length
      if (running > 0) return yield* new AccountInUseError({ id: accountId, threads: running })
      const { defaultAccount } = yield* settings.get
      const successor = defaultAccount[provider] === accountId ? null : defaultAccount[provider]
      yield* Effect.forEach(onAccount, ({ id }) =>
        Effect.gen(function* () {
          const thread = yield* threads.get(id)
          if (thread.accountId !== accountId) return
          if (busyThreads.has(id)) return yield* new AccountInUseError({ id: accountId, threads: 1 })
          yield* copySessionToAccount(thread, successor).pipe(
            Effect.catchTag("AgentError", (error) =>
              Effect.logWarning("Moved a thread off a removed account without its transcript", error),
            ),
          )
          yield* moveToAccount(thread, successor)
        }).pipe(exclusive(id)),
      )
      yield* accounts.remove(accountId)
    })

  const switchAgent: typeof AgentRunner.Service.switchAgent = (input) =>
    Effect.gen(function* () {
      if (busyThreads.has(input.id)) {
        return yield* new AgentError({ provider: "hinacode", message: "Wait for the turn to end to switch agents" })
      }
      const current = yield* threads.get(input.id)
      if (input.provider === current.provider) return yield* threads.update(input)
      yield* closeProviderSession(current)
      const started = yield* threads.started(input.id)
      const thread = yield* threads.update(input)
      if (started) {
        const now = yield* nowIso
        yield* insertMessage({
          id: randomUUID(),
          threadId: thread.id,
          role: "assistant",
          parts: [{ type: "agent_switch", from: current.provider, to: thread.provider }],
          createdAt: now,
          completedAt: now,
          usage: null,
          forkPoint: null,
        })
      }
      return thread
    }).pipe(exclusive(input.id))

  const rewind: typeof AgentRunner.Service.rewind = ({ threadId, messageId, files }) =>
    Effect.gen(function* () {
      if (busyThreads.has(threadId)) return yield* new ThreadBusyError({ id: threadId })
      const thread = yield* threads.get(threadId)
      if (thread.status === "archived") {
        return yield* new AgentError({ provider: "hinacode", message: "Cannot rewind an archived thread" })
      }
      if ((yield* projects.get(thread.projectId)).kind === "bot") {
        return yield* new AgentError({ provider: "hinacode", message: "A project's conversation cannot be rewound" })
      }
      const runRewind = Effect.gen(function* () {
        if (files === "restore") {
          const { cwd } = yield* activeWorkspace(threadId)
          const sharesWorktree = (yield* threads.list).some(
            (other) =>
              other.id !== threadId &&
              other.worktreeId !== null &&
              other.worktreeId === thread.worktreeId &&
              other.sideOf === null &&
              other.status !== "archived",
          )
          if (sharesWorktree) return yield* new WorkspaceSharedError({ path: cwd })
          for (const otherId of busyThreads) {
            if (otherId === threadId) continue
            const other = yield* activeWorkspace(otherId).pipe(Effect.option)
            if (Option.isSome(other) && other.value.cwd === cwd) {
              return yield* new WorkspaceSharedError({ path: cwd })
            }
          }
        }
        yield* closeProviderSession(thread)
        return yield* threads.rewind({ threadId, messageId, files })
      })
      const rewound = yield* files === "restore" ? worktrees.exclusive(runRewind) : runRewind
      yield* publishTranscript({ type: "transcript.truncated", threadId, beforeMessageId: messageId })
      yield* push.publish({ type: "thread.updated", thread: rewound.thread })
      return rewound
    }).pipe(exclusive(threadId))

  const discardBackgroundWork = (threadId: string) =>
    Effect.suspend(() => {
      subagents.delete(threadId)
      backgroundTasks.delete(threadId)
      return Effect.andThen(
        push.publish({ type: "thread.subagents", threadId, subagents: [] }),
        push.publish({ type: "thread.backgroundTasks", threadId, tasks: [] }),
      )
    })

  const resetIdle = (threadId: string) =>
    Effect.gen(function* () {
      if (isBusy(threadId)) return Option.none<ThreadReset>()
      yield* FiberMap.remove(namings, threadId)
      yield* closeProviderSession(yield* threads.get(threadId))
      const { thread, archived, sidechat, firstMessageId } = yield* threads.reset(threadId)
      lastResets.set(threadId, yield* nowIso)
      yield* discardBackgroundWork(threadId)
      if (firstMessageId !== null) {
        yield* publishTranscript({ type: "transcript.truncated", threadId, beforeMessageId: firstMessageId })
      }
      if (archived !== null) yield* push.publish({ type: "thread.updated", thread: archived })
      if (sidechat !== null) yield* push.publish({ type: "thread.updated", thread: sidechat })
      yield* push.publish({ type: "thread.updated", thread })
      return Option.some<ThreadReset>({ thread, archived })
    }).pipe(exclusive(threadId))

  const stopForReset = (threadId: string) =>
    Effect.gen(function* () {
      yield* interrupt(threadId)
      const ended = yield* Effect.timeoutOption(turnEnded(threadId), RESET_STOP_GRACE)
      if (Option.isNone(ended)) yield* FiberMap.remove(turns, threadId)
    })

  const reset: typeof AgentRunner.Service.reset = (threadId) =>
    Effect.gen(function* () {
      const { status, sideOf } = yield* threads.get(threadId)
      if (status === "archived" || sideOf !== null) {
        return yield* new AgentError({ provider: "hinacode", message: "Only an open thread or project can be reset" })
      }
      yield* afterReset(threadId)
      const finished = Deferred.makeUnsafe<void>()
      resetting.set(threadId, finished)
      return yield* Effect.gen(function* () {
        const sidechat = yield* threads.sidechatOf(threadId)
        if (Option.isSome(sidechat)) yield* stopForReset(sidechat.value.id)
        yield* stopSubagentsAndTasks(threadId, () => true)
        while (true) {
          yield* stopForReset(threadId)
          const done = yield* resetIdle(threadId)
          if (Option.isSome(done)) return done.value
          yield* Effect.sleep("20 millis")
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            resetting.delete(threadId)
            Deferred.doneUnsafe(finished, Effect.void)
          }),
        ),
      )
    })

  const race: typeof AgentRunner.Service.race = ({ threadId, prompt, attachments, workspace, contenders, lowMemory }) =>
    Effect.gen(function* () {
      const participants = yield* exclusive(threadId)(
        Effect.gen(function* () {
          if (contenders.length === 0 || contenders.length > 3) {
            return yield* new AgentError({
              provider: "hinacode",
              message: "Pick between 1 and 3 extra models to race against this thread.",
            })
          }
          let reading: LowMemory | null = null
          if (lowMemory !== undefined && !isBusy(threadId)) {
            const pending: PendingSend = { stop: Deferred.makeUnsafe<void>() }
            pendingSends.set(threadId, pending)
            reading = yield* unlessStopped(pending.stop, lowMemory).pipe(
              Effect.onExit((exit) => releaseSend(threadId, pending, Exit.isSuccess(exit))),
            )
          }
          if (busyThreads.has(threadId)) return yield* new ThreadBusyError({ id: threadId })
          const current = yield* threads.get(threadId)
          if (current.status === "archived") {
            return yield* new AgentError({ provider: "hinacode", message: "Cannot race an archived thread" })
          }
          if (current.sideOf !== null || (yield* projects.get(current.projectId)).kind !== "folder") {
            return yield* new AgentError({
              provider: "hinacode",
              message: "Parallel model racing requires a project repository.",
            })
          }
          if (yield* threads.started(threadId)) return yield* new ThreadStartedError({ id: threadId })
          const raceId = randomUUID()
          const target = workspace?.target ?? {
            _tag: "branch" as const,
            ref: yield* worktrees.defaultBranch(current.projectId),
          }
          const raceWorkspace: WorkspaceChoice = { mode: "worktree", target }
          const lead = yield* threads.setRaceId(threadId, raceId)
          yield* push.publish({ type: "thread.updated", thread: lead })
          const created = yield* Effect.forEach(contenders, (contender) =>
            threads
              .create({
                projectId: lead.projectId,
                title: lead.title,
                provider: contender.provider,
                model: contender.model,
                effort: contender.effort ?? null,
                fastMode: contender.fastMode ?? false,
                accessMode: lead.accessMode,
                accountId: contender.accountId,
                raceId,
                ownerProjectId: lead.ownerProjectId ?? null,
                projectBrief: lead.projectBrief ?? null,
              })
              .pipe(Effect.tap((thread) => push.publish({ type: "thread.updated", thread }))),
          )
          return {
            participants: [lead, ...created],
            options: { workspace: raceWorkspace, lowMemory: Effect.succeed(reading) },
          }
        }),
      )
      yield* Effect.forEach(
        participants.participants,
        (participant) => send(participant.id, prompt, attachments, participants.options),
        { concurrency: "unbounded", discard: true },
      )
      return participants.participants
    })

  const pickRaceWinner: typeof AgentRunner.Service.pickRaceWinner = (threadId) =>
    Effect.gen(function* () {
      const winner = yield* threads.get(threadId)
      if (!winner.raceId) return { winner, archived: [] }
      return yield* exclusiveRace(winner.raceId)(
        Effect.gen(function* () {
          const currentWinner = yield* threads.get(threadId)
          if (!currentWinner.raceId) return { winner: currentWinner, archived: [] }
          const siblings = (yield* threads.listByRace(currentWinner.raceId)).filter(
            (candidate) => candidate.id !== currentWinner.id && candidate.status !== "archived",
          )
          const archived: Array<Thread> = []
          for (const loser of siblings) {
            yield* interrupt(loser.id).pipe(Effect.andThen(turnEnded(loser.id)))
            const retired = yield* threads.archive(loser.id, { discardChanges: true })
            yield* push.publish({ type: "thread.updated", thread: retired })
            archived.push(retired)
          }
          const cleared = yield* threads.setRaceId(currentWinner.id, null)
          yield* push.publish({ type: "thread.updated", thread: cleared })
          return { winner: cleared, archived }
        }),
      )
    })

  const threadWrites = yield* threads.writes
  yield* runAtDeadlines(runDue, Stream.map(threadWrites, nextDeadline)).pipe(Effect.forkIn(scope))

  const startWake = (source: AgentProvider, { threadId, sessionId, events, discard }: Wake) =>
    Effect.suspend(() => {
      let claimed = false
      let adopted = false
      const waking: PendingWake = { isLifted: false, settled: Deferred.makeUnsafe<void>() }
      return Effect.gen(function* () {
        addWaking(threadId, waking)
        while (busyThreads.has(threadId)) yield* Effect.sleep("50 millis")
        busyThreads.add(threadId)
        claimed = true
        const prepared = yield* Effect.gen(function* () {
          const thread = yield* threads.get(threadId)
          if (thread.status === "archived") return null
          if (thread.provider !== source.id || thread.providerSessionId !== sessionId) return null
          const home = yield* accounts.home(thread.accountId)
          const { cwd } = yield* activeWorkspace(threadId)
          const assistant = openAssistantMessage(threadId, yield* nowIso)
          const committed = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                const runId = pipelineIdOf(thread.createdBy) !== null ? yield* activePipelineRunId(thread.id) : null
                const stageRunId =
                  runId === null
                    ? null
                    : pipelineStageRunIdOf(
                        (yield* messages.list(threadId)).findLast((message) => message.role === "user")?.id,
                      )
                yield* messages.insert(assistant)
                const next = yield* threads.update({ id: threadId, status: "running", startsItself: true })
                return { updated: next, pipelineRunId: runId, pipelineStageRunId: stageRunId }
              }),
            )
            .pipe(Effect.catchTag("SqlError", (cause) => Effect.fail(persistence("agentRunner.startWake")(cause))))
          yield* publishTranscript({ type: "message.created", message: assistant })
          yield* push.publish({ type: "thread.updated", thread: committed.updated })
          return {
            turn: makeTurn(
              thread,
              source,
              cwd,
              home,
              assistant,
              Deferred.makeUnsafe<void>(),
              undefined,
              committed.pipelineRunId,
              committed.pipelineStageRunId,
            ),
          }
        }).pipe(worktrees.exclusive, exclusive(threadId))
        if (prepared === null) return
        activeTurns.set(threadId, prepared.turn)
        if (waking.isLifted)
          yield* liftStop(threadId).pipe(
            Effect.catch((error) => Effect.logWarning("could not lift a pressed Stop", threadId, error)),
          )
        yield* FiberMap.run(turns, threadId, prepared.turn.follow(events))
        removeWaking(threadId, waking)
        adopted = true
        const stoppedBy = wakeStoppedBy(waking)
        if (stoppedBy !== undefined) {
          yield* saveStop(threadId, stoppedBy)
          yield* prepared.turn.interrupt().pipe(Effect.ignore)
        }
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            const cleanup = adopted
              ? Effect.void
              : Effect.gen(function* () {
                  yield* discard
                  removeWaking(threadId, waking)
                  if (claimed) busyThreads.delete(threadId)
                })
            return cleanup.pipe(Effect.ensuring(Deferred.succeed(waking.settled, undefined)))
          }),
        ),
      )
    })

  for (const provider of Object.values(providers)) {
    if (provider.wakes === undefined) continue
    yield* Effect.forkIn(
      Stream.runForEach(provider.wakes, (wake) =>
        Effect.forkIn(
          startWake(provider, wake).pipe(
            Effect.catch((error) => Effect.logWarning("agent-started turn did not open", error)),
          ),
          scope,
        ),
      ),
      scope,
    )
  }

  const canReportSubagent = (threadId: string, provider: ProviderId) =>
    threads.get(threadId).pipe(
      Effect.map(
        (thread) =>
          thread.provider === provider &&
          (thread.status === "idle" || thread.status === "running") &&
          !isStopped(thread),
      ),
      Effect.catchTag("NotFoundError", () => Effect.succeed(false)),
    )

  const recordSubagentChange = (provider: ProviderId, { threadId, subagent }: SubagentChange) =>
    Effect.gen(function* () {
      const previous = subagents.get(threadId)?.get(subagent.id)
      yield* updateSubagent(threadId, subagent)
      const ended = subagent.status === "completed" || subagent.status === "failed"
      if (previous?.status !== "running" || !ended) return
      yield* steerWhen({
        threadId,
        text: subagentReport(subagent),
        attachments: [],
        when: Effect.map(
          canReportSubagent(threadId, provider),
          (canReport) => canReport && subagents.get(threadId)?.has(subagent.id) === true,
        ),
      }).pipe(
        Effect.catchCause((cause) => Effect.logWarning("could not hand a sub-agent's reply to its thread", cause)),
        Effect.forkIn(scope),
      )
    })

  for (const provider of Object.values(providers)) {
    if (provider.subagentChanges === undefined) continue
    yield* Effect.forkIn(
      Stream.runForEach(provider.subagentChanges, (change) => recordSubagentChange(provider.id, change)),
      scope,
    )
  }

  for (const provider of Object.values(providers)) {
    if (provider.backgroundTasks === undefined) continue
    yield* Effect.forkIn(
      Stream.runForEach(provider.backgroundTasks.changes, ({ threadId, tasks }) => {
        if (tasks.length === 0) backgroundTasks.delete(threadId)
        else backgroundTasks.set(threadId, tasks)
        return push.publish({ type: "thread.backgroundTasks", threadId, tasks })
      }),
      scope,
    )
  }

  const stopSubagent: AgentRunner["Service"]["stopSubagent"] = (threadId, subagentId) =>
    Effect.gen(function* () {
      if (subagents.get(threadId)?.get(subagentId)?.status !== "running") return
      const run = agentRuns.get(subagentId)
      if (run !== undefined) return yield* run.stop
      const { provider: id } = yield* threads.get(threadId)
      const stop = providers[id].stopSubagent
      if (stop === undefined) {
        return yield* new AgentError({ provider: id, message: "This agent cannot stop a single sub-agent" })
      }
      yield* stop(threadId, subagentId)
      const endedAt = yield* nowIso
      const latest = subagents.get(threadId)?.get(subagentId)
      if (latest?.status === "running") yield* updateSubagent(threadId, { ...latest, status: "stopped", endedAt })
    })

  const stopBackgroundTask: AgentRunner["Service"]["stopBackgroundTask"] = (threadId, taskId) =>
    Effect.gen(function* () {
      const { provider: id } = yield* threads.get(threadId)
      const tasks = providers[id].backgroundTasks
      if (tasks === undefined) {
        return yield* new AgentError({ provider: id, message: "This agent cannot stop a background task" })
      }
      yield* tasks.stop(threadId, taskId)
    })

  const moveCommandToBackground: AgentRunner["Service"]["moveCommandToBackground"] = (threadId, callId) =>
    Effect.gen(function* () {
      const { provider: id } = yield* threads.get(threadId)
      const moveCommand = providers[id].backgroundTasks?.moveCommand
      if (moveCommand === undefined) {
        return yield* new AgentError({ provider: id, message: "This agent cannot move a command to the background" })
      }
      return yield* moveCommand(threadId, callId)
    })

  const hasPendingWakeup = (threadId: string) =>
    (backgroundTasks.get(threadId) ?? []).some((task) => task.kind === "wakeup")

  const turnEnded = (threadId: string) =>
    FiberMap.get(turns, threadId).pipe(
      Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: Fiber.await })),
      Effect.asVoid,
    )

  const closeSessionAfterTurn = (threadId: string) =>
    Effect.gen(function* () {
      yield* turnEnded(threadId)
      yield* Effect.gen(function* () {
        if (busyThreads.has(threadId) || !hasPendingWakeup(threadId)) return
        yield* closeProviderSession(yield* threads.get(threadId))
      }).pipe(exclusive(threadId))
    }).pipe(Effect.catch((error) => Effect.logError("failed to retire the wakeup of a stopped thread", error)))

  const stopSubagentsAndTasks = (threadId: string, stops: (task: BackgroundTask) => boolean) =>
    Effect.gen(function* () {
      const running = listSubagents(threadId).filter((subagent) => subagent.status === "running")
      const stoppable = () =>
        (backgroundTasks.get(threadId) ?? []).filter((task) => task.kind !== "wakeup" && stops(task))
      const atPress = stoppable()
      yield* Effect.forEach(running, (subagent) => stopSubagent(threadId, subagent.id).pipe(Effect.ignore), {
        discard: true,
      })
      const current = stoppable()
      const hasNew = current.some(({ id }) => !atPress.some((task) => task.id === id))
      const tasks = hasNew && (yield* staysStopped(threadId)) ? current : atPress
      yield* Effect.forEach(tasks, (task) => stopBackgroundTask(threadId, task.id).pipe(Effect.ignore), {
        discard: true,
      })
    })

  const stopBackgroundWork = (threadId: string) =>
    Effect.gen(function* () {
      const pendingWakeup = hasPendingWakeup(threadId)
      yield* stopSubagentsAndTasks(threadId, (task) => task.kind !== "shell")
      if (pendingWakeup || (hasPendingWakeup(threadId) && (yield* staysStopped(threadId))))
        yield* Effect.forkIn(closeSessionAfterTurn(threadId), scope)
    })

  const release = <A, E>(threadId: string, whileIdle: Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      if (isBusy(threadId)) return Option.none<A>()
      yield* stopSubagentsAndTasks(threadId, () => true)
      return yield* Effect.gen(function* () {
        if (isBusy(threadId)) return Option.none<A>()
        yield* threads.get(threadId).pipe(
          Effect.flatMap(closeProviderSession),
          Effect.catch((error) => Effect.logWarning("failed to close the session of a settled thread", error)),
        )
        return Option.some(yield* whileIdle)
      }).pipe(exclusive(threadId))
    })

  const staysStopped = (threadId: string) =>
    threads.get(threadId).pipe(
      Effect.map(isStopped),
      Effect.orElseSucceed(() => false),
    )

  const interrupt = (threadId: string, by = "user") =>
    Effect.gen(function* () {
      const press = { by, at: Date.parse(yield* nowIso) }
      const existingStop = stoppingThreads.get(threadId)
      if (existingStop !== undefined) {
        existingStop.count += 1
        if (by === "user") {
          existingStop.by = press.by
          existingStop.at = press.at
        }
      } else {
        stoppingThreads.set(threadId, { by: press.by, at: press.at, count: 1 })
      }
      return yield* Effect.gen(function* () {
        const starting = pendingSends.get(threadId)
        const running = activeTurns.get(threadId)
        markWakingStopped(threadId, by, press)
        if (running !== undefined) {
          yield* Deferred.succeed(running.stop, undefined)
          yield* saveStop(threadId, press)
        } else if (starting !== undefined) {
          if (by === "user" || starting.pressed === undefined) starting.pressed = press
          yield* Deferred.succeed(starting.stop, undefined)
        }
        yield* stopBackgroundWork(threadId)
        markWakingStopped(threadId, by, press)
        const pressedStop = running?.stop ?? starting?.stop
        const turn = activeTurns.get(threadId)
        if (turn !== undefined) {
          const isPressed = pressedStop === undefined || turn.stop === pressedStop || (yield* staysStopped(threadId))
          return isPressed ? yield* turn.interrupt() : undefined
        }
        if (pressedStop !== undefined) return
        const pending = pendingSends.get(threadId)
        if (pending !== undefined) yield* Deferred.succeed(pending.stop, undefined)
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            const currentStop = stoppingThreads.get(threadId)
            if (currentStop === undefined) return
            currentStop.count -= 1
            if (currentStop.count <= 0) stoppingThreads.delete(threadId)
          }),
        ),
      )
    })

  const abort = (threadId: string, message: string) =>
    Effect.gen(function* () {
      if (!activeTurns.has(threadId)) return
      yield* stopBackgroundWork(threadId)
      yield* activeTurns.get(threadId)?.interrupt(message) ?? Effect.void
      yield* turnEnded(threadId)
      yield* release(threadId, Effect.void)
    })

  const askUser = (threadId: string, ask: UserQuestion) =>
    Effect.gen(function* () {
      const turn = activeTurns.get(threadId)
      const { provider } = yield* threads.get(threadId)
      const id = randomUUID()
      const answer = yield* Deferred.make<UserAnswer, AgentError>()
      if (turn === undefined || turn.isFinishing()) {
        return yield* new AgentError({ provider: "hinacode", message: "No turn is running on this thread." })
      }
      userApprovals.set(id, { threadId, answer })
      const request: ApprovalRequest = {
        id,
        threadId,
        provider,
        kind: "tool",
        ...ask,
        allowForSession: false,
        userOnly: true,
      }
      return yield* turn
        .handle({ type: "approval_requested", request })
        .pipe(
          Effect.andThen(Deferred.await(answer)),
          Effect.ensuring(
            Effect.suspend(() =>
              userApprovals.delete(id) ? turn.handle({ type: "approval_resolved", requestId: id }) : Effect.void,
            ).pipe(Effect.ignore),
          ),
        )
    })

  const requestSecret = (threadId: string, name: string, description: string) =>
    Effect.gen(function* () {
      const turn = activeTurns.get(threadId)
      const answer = yield* Deferred.make<Option.Option<string>, AgentError>()
      if (turn === undefined || turn.isFinishing()) {
        return yield* new AgentError({ provider: "hinacode", message: "No turn is running on this thread." })
      }
      const request: SecretRequest = { id: randomUUID(), threadId, name, description }
      secretRequests.set(request.id, { request, answer })
      yield* turn.handle({ type: "secret_requested", request })
      return yield* Deferred.await(answer).pipe(Effect.onInterrupt(() => resolveSecret(request.id)))
    })

  const resolveSecret = (requestId: string) =>
    Effect.suspend(() => {
      const pending = secretRequests.get(requestId)
      if (pending === undefined) return Effect.void
      secretRequests.delete(requestId)
      const turn = activeTurns.get(pending.request.threadId)
      return turn?.handle({ type: "secret_resolved", requestId }) ?? Effect.void
    })

  const saveSecret = (threadId: string, name: string, value: string) =>
    Effect.andThen(threads.get(threadId), threadSecrets.save(threadId, name, value))

  const respondSecret = (requestId: string, value: string | null) =>
    Effect.gen(function* () {
      const pending = secretRequests.get(requestId)
      if (pending === undefined) return
      const { threadId, name } = pending.request
      if (value !== null) yield* saveSecret(threadId, name, value)
      const command =
        value === null ? Option.none() : Option.some(yield* scratch.secretCommand(yield* threads.get(threadId)))
      yield* resolveSecret(requestId)
      yield* Deferred.succeed(pending.answer, command)
    })

  const openSession = (threadId: string) =>
    Effect.gen(function* () {
      if (isBusy(threadId) || resetting.has(threadId)) return
      const thread = yield* threads.get(threadId)
      if (thread.status === "archived") return
      if (thread.sideOf !== null && !(yield* threads.started(threadId))) return
      const provider = providers[thread.provider]
      if (provider.warm === undefined) return
      const home = yield* accounts.home(thread.accountId)
      const workspace = yield* activeWorkspace(threadId)
      const environment = yield* readEnvironment(thread, workspace)
      yield* provider.warm(yield* sessionInput(thread, provider, workspace.cwd, home, environment))
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("failed to warm the agent session", cause)))

  const warm = (threadId: string) =>
    FiberMap.run(warms, threadId, openSession(threadId), { onlyIfMissing: true }).pipe(
      Effect.flatMap(Fiber.await),
      Effect.asVoid,
    )

  return AgentRunner.of({
    send,
    queue: (threadId, text, attachments, options) =>
      Effect.andThen(options?.fromUser ? liftStop(threadId) : Effect.void, queue(threadId, text, attachments, options)),
    unqueue,
    schedule,
    reschedule,
    unschedule,
    sendDueSchedules,
    resumeAtReset,
    continueInterrupted,
    switchAccount,
    removeAccount,
    switchAgent,
    rewind,
    reset,
    race,
    pickRaceWinner,
    steer: (threadId, text, attachments, options) =>
      steerWhen({ ...options, threadId, text, attachments, when: Effect.succeed(true), fromUser: true }).pipe(
        Effect.asVoid,
      ),
    steerWhen,
    interrupt,
    stop: (threadId) =>
      Effect.gen(function* () {
        const seen = new Set<PendingWake>(wakingThreads.get(threadId))
        yield* interrupt(threadId)
        for (const waking of wakingThreads.get(threadId) ?? []) seen.add(waking)
        yield* Effect.forEach([...seen], (waking) => Deferred.await(waking.settled), { discard: true })
        yield* turnEnded(threadId)
      }),
    abort,
    isBusy: (threadId) => Effect.sync(() => isBusy(threadId)),
    isStopping: (threadId) =>
      Effect.sync(() => {
        const turn = activeTurns.get(threadId)
        return turn !== undefined && Deferred.isDoneUnsafe(turn.stop)
      }),
    release,
    turnEnded: (threadId) => Effect.andThen(turnEnded(threadId), afterReset(threadId)),
    warm,
    setAccessMode: (threadId, accessMode) =>
      Effect.gen(function* () {
        const turn = activeTurns.get(threadId)
        if (turn === undefined) return
        yield* turn.provider.setAccessMode(threadId, accessMode)
        if (accessMode !== "full") return
        for (const request of approvals.values()) {
          if (request.threadId === threadId && !request.userOnly)
            yield* respondApproval(request.id, "allow").pipe(Effect.orDie)
        }
      }),
    respondApproval,
    askUser,
    askedIn: (requestId) => Effect.sync(() => questions.get(requestId)?.threadId ?? null),
    respondQuestion: (requestId, answers) =>
      Effect.suspend(() => {
        const request = questions.get(requestId)
        if (request === undefined) return Effect.succeed(false)
        return providers[request.provider].respondQuestion(requestId, answers)
      }),
    requestSecret,
    respondSecret,
    saveSecret,
    transcript: (threadId) =>
      Effect.gen(function* () {
        return {
          messages: yield* liveMessages(threadId),
          approvals: [...approvals.values()].filter((request) => request.threadId === threadId),
          questions: [...questions.values()].filter((request) => request.threadId === threadId),
          secretRequests: [...secretRequests.values()]
            .map(({ request }) => request)
            .filter((request) => request.threadId === threadId),
          seq: transcriptSeqs.get(threadId) ?? 0,
          sequenceScope: "thread" as const,
        }
      }).pipe(exclusive(threadId)),
    todos: (threadId) =>
      Effect.gen(function* () {
        const turnBeforeRead = activeTurns.get(threadId)
        const latestLive = turnBeforeRead?.messages().at(-1)
        if (
          latestLive !== undefined &&
          latestLive.completedAt === null &&
          latestLive.parts.some(isValidReplaceAllTodoCall)
        ) {
          return extractCurrentTodos([latestLive])
        }
        return yield* messages.currentTodos(threadId, () => {
          const active = [turnBeforeRead, activeTurns.get(threadId)]
          return new Map(active.flatMap((turn) => turn?.messages() ?? []).map((message) => [message.id, message]))
        })
      }).pipe(exclusive(threadId)),
    toolOutput: (call) => {
      const live = activeTurns
        .get(call.threadId)
        ?.messages()
        .filter((message) => call.messageId === undefined || message.id === call.messageId)
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool_call" && part.callId === call.callId)
      const persisted = messages.toolOutput(call).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(new NotFoundError({ entity: "tool call", id: call.callId })),
            onSome: Effect.succeed,
          }),
        ),
      )
      return live?.type === "tool_call" && live.output !== undefined ? Effect.succeed(live.output) : persisted
    },
    listModels: (id) => providers[id].listModels,
    limits: readAllLimits,
    refreshLimits: (target) =>
      Effect.gen(function* () {
        if (target?.provider !== undefined) {
          if (target.accountId !== undefined) {
            const key: LimitsKey = { provider: target.provider, accountId: target.accountId }
            yield* Cache.invalidate(cachedLimits, JSON.stringify(key))
          } else {
            const added = yield* accounts.list
            const keys: ReadonlyArray<LimitsKey> = [
              { provider: target.provider, accountId: null },
              ...added
                .filter((account) => account.provider === target.provider)
                .map((account) => ({ provider: target.provider!, accountId: account.id })),
            ]
            yield* Effect.forEach(keys, (key) => Cache.invalidate(cachedLimits, JSON.stringify(key)))
          }
        } else {
          yield* Cache.invalidateAll(cachedLimits)
        }
        return yield* readAllLimits
      }),
    usage: (threadId) =>
      Effect.gen(function* () {
        const thread = yield* threads.get(threadId)
        if (thread.providerSessionId === null) return null
        const home = yield* accounts.home(thread.accountId)
        return yield* providers[thread.provider].usage(thread.providerSessionId, home)
      }),
    contextBreakdown: (threadId) =>
      Effect.gen(function* () {
        const { provider: id } = yield* threads.get(threadId)
        const read = providers[id].contextBreakdown
        return read === undefined ? null : yield* read(threadId)
      }),
    subagents: (threadId) => Effect.sync(() => listSubagents(threadId)),
    runAgent,
    waitForAgent,
    stopSubagent,
    backgroundTasks: (threadId) => Effect.sync(() => backgroundTasks.get(threadId) ?? []),
    stopBackgroundTask,
    moveCommandToBackground,
    listCommands: (threadId) =>
      Effect.gen(function* () {
        const thread = yield* threads.get(threadId)
        const { cwd } = yield* activeWorkspace(threadId)
        const home = yield* accounts.home(thread.accountId)
        return withDocumentCommand(yield* providers[thread.provider].listCommands({ threadId, cwd, home }))
      }),
    listProjectCommands: (projectId, provider) =>
      Effect.gen(function* () {
        const { rootPath } = yield* projects.get(projectId)
        const home = yield* accounts.home((yield* settings.get).defaultAccount[provider])
        return withDocumentCommand(
          yield* providers[provider].listCommands({ threadId: `project:${projectId}`, cwd: rootPath, home }),
        )
      }),
  })
})

export const layer = Layer.effect(AgentRunner, make)

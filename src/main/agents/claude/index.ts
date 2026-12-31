import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { rmSync } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type {
  AccountInfo,
  EffortLevel,
  PermissionMode,
  Options,
  Query,
  SDKControlGetContextUsageResponse,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk"
import {
  Cache,
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Queue,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import {
  type AccountHome,
  type AgentAccount,
  type AgentEvent,
  type BackgroundTask,
  CLAUDE_EFFORT_LEVELS,
  type ContextBreakdown,
  type ModelInfo,
  type ProviderId,
  type RunTurnInput,
} from "../../../shared/agent.ts"
import { AGENT_IMAGE_MAX_BYTES, AGENT_IMAGE_TYPES } from "../../../shared/agentImages.ts"
import type { AccessMode, Attachment } from "../../../shared/domain.ts"
import { nowIso } from "../../services/clock.ts"
import { registerAgentPid } from "../../services/Ports.ts"
import { installedBinary } from "../binary.ts"
import {
  AgentError,
  type AgentProvider,
  type BackgroundTasksChange,
  type SessionInput,
  type SteerPriority,
  interruptedTurn,
  type Wake,
  tmpEnv,
} from "../provider.ts"
import { perHome } from "../usage.ts"
import { permissionMode } from "./access.ts"
import { type ApprovalSession, makeApprovals } from "./approvals.ts"
import { toCommand } from "./commands.ts"
import {
  backgroundTasksOf,
  isTerminal,
  mapMessage,
  resetTurnLimits,
  wakeupCallOf,
  wakeupOf,
  type MapState,
  type WakeupCall,
} from "./mapMessage.ts"
import { toPlanLimits } from "./limits.ts"
import { relayedMcpServer } from "./mcp.ts"
import { attachmentContext } from "../elementContext.ts"
import { instructionsUpdate, withoutEnvironment } from "../instructions.ts"
import { makeQuestions, QUESTION_TOOL } from "./questions.ts"
import { claudeHome, copyTranscripts, makeTranscriptUsage } from "./transcripts.ts"
import { listClaudeSessions, readClaudeSession } from "./sessions.ts"
import { installedVersion } from "../updates.ts"

export class ClaudeProvider extends Context.Service<ClaudeProvider, AgentProvider>()(
  "hinacode/agents/ClaudeProvider",
) {}

const fallbackModel = (id: string, label: string): ModelInfo => ({
  id,
  label,
  provider: "claude",
  efforts: [],
  defaultEffort: null,
  fastMode: false,
  autoMode: false,
})

const FALLBACK_MODELS: ReadonlyArray<ModelInfo> = [
  fallbackModel("claude-opus-5-6", "Opus 5.6"),
  fallbackModel("claude-fable-5-2", "Fable 5.2"),
  fallbackModel("claude-sonnet-5-6", "Sonnet 5.6"),
  fallbackModel("claude-haiku-5-5", "Haiku 5.5"),
]

const isEffortLevel = (effort: string | null): effort is EffortLevel =>
  effort !== null && CLAUDE_EFFORT_LEVELS.includes(effort)

const ULTRATHINK = "ultrathink"
const ULTRACODE = "ultracode"

export const COORDINATOR_DISALLOWED_TOOLS: ReadonlyArray<string> = [
  "Bash",
  "PowerShell",
  "Edit",
  "Write",
  "NotebookEdit",
  "Read",
  "Glob",
  "Grep",
  "LSP",
  "EnterWorktree",
  "ExitWorktree",
  "Agent",
]
const COORDINATOR_DISALLOWED_SET = new Set(COORDINATOR_DISALLOWED_TOOLS)

const serviceVersions = ({ services }: SessionInput) => services.map(({ name, version }) => `${name} ${version}`)

const sameVersions = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) => a.join() === b.join()

const effortLevelOf = (effort: string | null): EffortLevel | null =>
  effort === ULTRACODE ? "xhigh" : isEffortLevel(effort) ? effort : null

const withUltrathink = (prompt: string, effort: string | null) =>
  effort === ULTRATHINK ? `${prompt}\n\n${ULTRATHINK}`.trimStart() : prompt

const effortsOf = (levels: ReadonlyArray<string>) =>
  levels.length === 0 ? [] : [...levels, ULTRATHINK, ...(levels.includes("xhigh") ? [ULTRACODE] : [])]

type TurnQueue = Queue.Queue<AgentEvent, AgentError | Cause.Done>

const IDLE_SESSION_TTL = Duration.seconds(60)

const STDERR_TAIL_CHARS = 2000

const WRITE_GRACE = Duration.seconds(5)
const STDERR_DRAIN_GRACE = Duration.millis(200)

const stderrGrace = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, Duration.toMillis(STDERR_DRAIN_GRACE)).unref()),
)

interface StderrTail {
  text: string
}

const withStderr = (message: string, stderr: StderrTail) => {
  const tail = stderr.text.trim()
  return tail === "" ? message : `${message}. stderr: ${tail}`
}

// FIXME: the API ties thinking blocks to the system prompt, so a resumed conversation must start with the one it began with
interface PinnedInstructions {
  readonly system: string
  readonly known: string
  told: string
  compactions: number
}

interface Session extends MapState, ApprovalSession {
  readonly threadId: string
  readonly cwd: string
  readonly home: AccountHome | null
  readonly prompts: Queue.Queue<SDKUserMessage>
  readonly abort: AbortController
  readonly stderr: StderrTail
  readonly stderrDrained: Deferred.Deferred<void>
  readonly query: Query
  model: string
  effort: string | null
  fastMode: boolean
  readonly instructions: PinnedInstructions
  readonly coordinator: boolean
  readonly services: ReadonlyArray<string>
  readonly autoCompactTokens: number | null
  readonly launch: Readonly<Record<string, string>>
  readonly settingsFile: string
  permissionMode: PermissionMode
  unconfirmedLaunchMode: PermissionMode | null
  sessionId: string | null
  lastAssistantUuid: string | null
  turn: TurnQueue | null
  interrupted: boolean
  readonly turnPrompts: Set<string>
  readonly unanswered: Set<string>
  readonly withdrawals: Map<string, { readonly steered: boolean; readonly onWithdrawn: Effect.Effect<void> }>
  readonly unwritten: Map<string, Deferred.Deferred<void>>
  working: boolean
  receipt: Deferred.Deferred<void> | null
  answering: ReadonlyArray<string>
  readonly tasks: Map<string, string | undefined>
  taskSnapshots: boolean
  backgroundTasks: ReadonlyArray<BackgroundTask>
  wakeupCall: WakeupCall | null
  wakeup: BackgroundTask | null
  reportsState: boolean
  stampsPrompts: boolean
  heldEnd: AgentEvent | null
  abandonedWakes: number
  claims: number
  expiry: Fiber.Fiber<void> | null
  closed: boolean
}

// FIXME: the SDK's types leave out the option its interrupt() takes; a CLI without it only sends no `cancelled`
interface CancellingQuery {
  interrupt(options: { readonly cancelQueued: boolean }): ReturnType<Query["interrupt"]>
}

// FIXME: while it boots, the SDK sends an interrupt ahead of the messages it still holds; it asks for the next one only after writing the last
async function* markWritten(prompts: AsyncIterable<SDKUserMessage>, unwritten: Session["unwritten"]) {
  for await (const message of prompts) {
    yield message
    const written = unwritten.get(message.uuid ?? "")
    unwritten.delete(message.uuid ?? "")
    if (written !== undefined) Deferred.doneUnsafe(written, Effect.void)
  }
}

const toContextBreakdown = (usage: SDKControlGetContextUsageResponse): ContextBreakdown => ({
  usedTokens: usage.totalTokens,
  maxTokens: usage.rawMaxTokens,
  categories: usage.categories.flatMap(({ name, tokens, kind }) =>
    kind === "deferred" || tokens === 0 ? [] : [{ name, tokens, kind }],
  ),
})

const BYPASS_REFUSED =
  "Claude Code refused full access because its settings set disableBypassPermissionsMode. Switch this thread to Auto or Supervised."

const refusedBypass = (session: Session, reported: PermissionMode) =>
  session.unconfirmedLaunchMode === "bypassPermissions" &&
  reported !== "bypassPermissions" &&
  reported !== session.permissionMode

const isIdle = (session: Session) =>
  session.turn === null && session.claims === 0 && session.unanswered.size === 0 && session.tasks.size === 0

const hasBackgroundWork = (session: Session) => session.tasks.size > 0 || session.wakeup !== null

const startsByItself = (session: Session, message: SDKMessage) =>
  message.type === "system" &&
  message.subtype === "session_state_changed" &&
  message.state === "running" &&
  session.turn === null

const awaitsAnswer = (session: Session) => [...session.turnPrompts].some((uuid) => session.unanswered.has(uuid))

interface SessionContext {
  readonly cwd: string
  readonly home: AccountHome | null
}

interface Resumable extends SessionContext {
  readonly sessionId: string
  readonly sessionGrants: Set<string>
  readonly attachmentPaths: Set<string>
  readonly instructions: PinnedInstructions
}

const externalServices: Record<Exclude<NonNullable<AccountInfo["apiProvider"]>, "firstParty">, string> = {
  bedrock: "Amazon Bedrock",
  vertex: "Google Vertex AI",
  foundry: "Microsoft Foundry",
  anthropicAws: "Claude Platform on AWS",
  anthropicGoogleCloud: "Claude Platform on Google Cloud",
  mantle: "Mantle",
  gateway: "an enterprise gateway",
}

const AccountInfoSchema = Schema.Struct({
  email: Schema.optionalKey(Schema.String),
  organization: Schema.optionalKey(Schema.String),
  subscriptionType: Schema.optionalKey(Schema.String),
  apiKeySource: Schema.optionalKey(Schema.String),
  tokenSource: Schema.optionalKey(Schema.String),
  apiProvider: Schema.optionalKey(
    Schema.Literals([
      "firstParty",
      "bedrock",
      "vertex",
      "foundry",
      "anthropicAws",
      "anthropicGoogleCloud",
      "mantle",
      "gateway",
    ]),
  ),
})

const toAccount = (info: AccountInfo): AgentAccount => {
  if (info.apiProvider !== undefined && info.apiProvider !== "firstParty") {
    return { type: "external", service: externalServices[info.apiProvider] }
  }
  if (info.email !== undefined || info.subscriptionType !== undefined) {
    return {
      type: "subscription",
      email: info.email ?? null,
      plan: info.subscriptionType ?? null,
      organization: info.organization ?? null,
    }
  }
  const hasToken = info.tokenSource !== undefined && info.tokenSource !== "none"
  return info.apiKeySource === undefined && !hasToken ? { type: "signedOut" } : { type: "apiKey" }
}

const commandsKey = (cwd: string, home: AccountHome | null) => JSON.stringify({ cwd, home })

const sameHome = (a: AccountHome | null, b: AccountHome | null) => a?.dir === b?.dir && a?.binary === b?.binary

const sameContext = (a: SessionContext, b: SessionContext) => a.cwd === b.cwd && sameHome(a.home, b.home)

const homeEnv = (home: AccountHome | null): NodeJS.ProcessEnv =>
  home === null ? { ...process.env } : { ...process.env, CLAUDE_CONFIG_DIR: home.dir }

const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const agentError = (provider: ProviderId, message: string) => (cause: unknown) =>
  new AgentError({ provider, message: `${message}: ${errorMessage(cause)}` })

const absolutePathRule = (path: string) =>
  process.platform === "win32"
    ? `//${path.replace(/^([A-Za-z]):/, (_, drive: string) => drive.toLowerCase()).replaceAll("\\", "/")}`
    : `/${path}`

const readDenials = (paths: ReadonlyArray<string>) =>
  paths.length === 0 ? {} : { permissions: { deny: paths.map((path) => `Read(${absolutePathRule(path)})`) } }

const writeSettingsFile = (provider: ProviderId, directory: string | null, settings: object) =>
  Effect.tryPromise({
    try: async () => {
      const path = join(directory ?? tmpdir(), `claude-settings-${randomUUID()}.json`)
      await writeFile(path, JSON.stringify(settings), { mode: 0o600, flag: "wx" })
      return path
    },
    catch: agentError(provider, "Failed to write Claude Code settings"),
  })

const copySession = (sessionId: string, from: AccountHome | null, to: AccountHome | null) =>
  Effect.tryPromise({
    try: () => copyTranscripts(sessionId, from?.dir ?? claudeHome(), to?.dir ?? claudeHome()),
    catch: agentError("claude", "Failed to copy Claude transcripts"),
  }).pipe(
    Effect.flatMap((copied) =>
      copied
        ? Effect.void
        : Effect.fail(
            new AgentError({
              provider: "claude",
              message: "No Claude transcript for this session in the old account",
            }),
          ),
    ),
  )

type ContentBlock = Exclude<SDKUserMessage["message"]["content"], string>[number]
type ImageMediaType = Extract<Extract<ContentBlock, { type: "image" }>["source"], { type: "base64" }>["media_type"]

const isImageMediaType = (mime: string): mime is ImageMediaType => AGENT_IMAGE_TYPES.includes(mime)

const attachmentBlocks = (provider: ProviderId) => (attachment: Attachment) =>
  Effect.gen(function* () {
    const fileBlock: ContentBlock = { type: "text", text: `Attached file: ${attachment.path}` }
    if (attachment.kind !== "image" || !isImageMediaType(attachment.mime)) return [fileBlock]
    if (attachment.bytes > AGENT_IMAGE_MAX_BYTES) {
      return yield* new AgentError({
        provider,
        message: `${attachment.name} is larger than 5 MB, the limit for images sent to Claude`,
      })
    }
    const data = yield* Effect.tryPromise({
      try: () => readFile(attachment.path, "base64"),
      catch: agentError(provider, `Cannot read ${attachment.name}`),
    })
    const block: ContentBlock = {
      type: "image",
      source: { type: "base64", media_type: attachment.mime, data },
    }
    const context = attachmentContext(attachment)
    return context === null ? [block] : [block, { type: "text" as const, text: context }]
  })

const userMessage = (
  provider: ProviderId,
  prompt: string,
  attachments: ReadonlyArray<Attachment>,
  priority?: SDKUserMessage["priority"],
) =>
  Effect.gen(function* () {
    const blocks = (yield* Effect.forEach(attachments, attachmentBlocks(provider))).flat()
    const content: SDKUserMessage["message"]["content"] =
      blocks.length === 0 ? prompt : [...(prompt === "" ? [] : [{ type: "text" as const, text: prompt }]), ...blocks]
    return {
      type: "user",
      uuid: randomUUID(),
      message: { role: "user", content },
      parent_tool_use_id: null,
      ...(priority === undefined ? {} : { priority }),
    } satisfies SDKUserMessage
  })

const answeredPrompts = (message: SDKMessage) => {
  if (message.type !== "stream_event" && message.type !== "assistant" && message.type !== "result") return undefined
  return (
    message.user_message_uuids ?? (message.user_message_uuid === undefined ? undefined : [message.user_message_uuid])
  )
}

const baseOptions = (home: AccountHome | null) =>
  Effect.map(installedBinary("claude", home?.binary ?? "claude"), (path): Options => ({
    // FIXME: the SDK replaces the child env instead of merging it
    env: homeEnv(home),
    pathToClaudeCodeExecutable: path,
  }))

const probe = <A>(
  provider: ProviderId,
  read: (probe: Query) => Promise<A>,
  failure: string,
  home: AccountHome | null,
  options: Options = {},
) =>
  Effect.gen(function* () {
    const prompts = yield* Queue.unbounded<SDKUserMessage>()
    const base = yield* baseOptions(home)
    const { query } = yield* Effect.promise(() => import("@anthropic-ai/claude-agent-sdk"))
    const cli = query({
      prompt: Stream.toAsyncIterable(Stream.fromQueue(prompts)),
      options: { ...base, settingSources: [], persistSession: false, ...options },
    })
    return yield* Effect.tryPromise({ try: () => read(cli), catch: agentError(provider, failure) }).pipe(
      Effect.timeout(Duration.seconds(30)),
      Effect.catchTag("TimeoutError", () =>
        Effect.fail(new AgentError({ provider, message: `${failure}: timed out` })),
      ),
      Effect.ensuring(Effect.sync(() => cli.close())),
    )
  })

const account = (home: AccountHome | null) =>
  probe("claude", (cli) => cli.accountInfo(), "Failed to read the Claude account", home).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(AccountInfoSchema)),
    Effect.catchTag("SchemaError", () =>
      Effect.fail(
        new AgentError({ provider: "claude", message: "Failed to read the Claude account: invalid response" }),
      ),
    ),
    Effect.map(toAccount),
  )
const planLimits = (home: AccountHome | null) =>
  probe(
    "claude",
    (cli) => cli.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
    "Failed to read Claude plan limits",
    home,
  ).pipe(
    Effect.flatMap((raw) => Effect.map(nowIso, (readAt) => toPlanLimits(raw, readAt))),
    Effect.orElseSucceed(() => null),
  )

const probeCommands = (provider: ProviderId) => (key: string) => {
  const { cwd, home } = JSON.parse(key) as { cwd: string; home: AccountHome | null }
  return probe(provider, (cli) => cli.supportedCommands(), "Failed to list Claude commands", home, {
    cwd,
    settingSources: ["user", "project", "local"],
  })
}

const fetchModels = Effect.gen(function* () {
  const models = yield* probe("claude", (cli) => cli.supportedModels(), "Failed to list Claude models", null)
  const byId = new Map<string, ModelInfo>()
  for (const model of models) {
    if (model.value === "default") continue
    const id = model.resolvedModel ?? model.value
    if (byId.has(id)) continue
    byId.set(id, {
      id,
      label: model.displayName,
      provider: "claude",
      efforts: model.supportsEffort ? effortsOf(model.supportedEffortLevels ?? []) : [],
      defaultEffort: null,
      fastMode: model.supportsFastMode ?? false,
      autoMode: model.supportsAutoMode ?? false,
    })
  }
  return [...byId.values()]
})

const listSessions = (cwd: string, home: AccountHome | null) =>
  Effect.tryPromise({
    try: () => listClaudeSessions(home?.dir ?? claudeHome(), cwd),
    catch: agentError("claude", "Failed to list Claude sessions"),
  })

const readSession = (sessionId: string, cwd: string, home: AccountHome | null) =>
  Effect.tryPromise({
    try: () => readClaudeSession(home?.dir ?? claudeHome(), cwd, sessionId),
    catch: agentError("claude", "Failed to read the Claude session"),
  })

interface ClaudeHarness {
  readonly id: ProviderId
  readonly listModels: Effect.Effect<ReadonlyArray<ModelInfo>, AgentError>
  readonly launchEnv: (input: SessionInput) => Effect.Effect<Readonly<Record<string, string>>, AgentError>
}

type HarnessProvider = Omit<AgentProvider, "account" | "planLimits" | "copySession" | "listSessions" | "readSession">

const sameLaunch = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) =>
  JSON.stringify(a) === JSON.stringify(b)

export const makeClaudeHarness = ({ id, listModels, launchEnv }: ClaudeHarness) =>
  Effect.gen(function* () {
    const layerScope = yield* Effect.scope
    const sessions = new Map<string, Session>()
    const resumable = new Map<string, Resumable>()
    const sessionLocks = new Map<string, Semaphore.Semaphore>()
    const wakes = yield* Queue.unbounded<Wake>()
    const backgroundTaskChanges = yield* Queue.unbounded<BackgroundTasksChange>()
    const probedCommands = yield* Cache.makeWith(probeCommands(id), {
      capacity: 32,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.zero),
    })

    const emit = (session: Session, event: AgentEvent) => {
      if (session.turn === null) return
      if ((event.type === "turn_failed" || event.type === "turn_limited") && session.interrupted)
        event =
          event.type === "turn_failed" && event.sessionLost
            ? { ...interruptedTurn, sessionLost: true }
            : interruptedTurn
      if (event.type === "turn_completed" && session.sessionId !== null && session.lastAssistantUuid !== null)
        event = { ...event, forkPoint: { sessionId: session.sessionId, checkpoint: session.lastAssistantUuid } }
      Queue.offerUnsafe(session.turn, event)
      if (isTerminal(event)) {
        Queue.endUnsafe(session.turn)
        session.turn = null
        session.turnPrompts.clear()
        session.heldEnd = null
      }
    }

    const approvals = makeApprovals(id, emit)
    const questions = makeQuestions(id, emit)

    const cancelExpiry = (session: Session) => {
      session.expiry?.interruptUnsafe()
      session.expiry = null
    }

    const setBackgroundTasks = (
      session: Session,
      tasks: ReadonlyArray<BackgroundTask>,
      wakeup: BackgroundTask | null = session.wakeup,
    ) => {
      const hadTasks = session.backgroundTasks.length > 0 || session.wakeup !== null
      if (!hadTasks && tasks.length === 0 && wakeup === null) return
      session.backgroundTasks = tasks
      session.wakeup = wakeup
      Queue.offerUnsafe(backgroundTaskChanges, {
        threadId: session.threadId,
        tasks: wakeup === null ? tasks : [...tasks, wakeup],
      })
    }

    const closeSessionUnsafe = (session: Session) => {
      if (session.closed) return
      session.closed = true
      setBackgroundTasks(session, [], null)
      cancelExpiry(session)
      if (sessions.get(session.threadId) === session) sessions.delete(session.threadId)
      Queue.shutdownUnsafe(session.prompts)
      session.abort.abort()
      session.query.close()
      rmSync(session.settingsFile, { force: true })
    }

    const closeSession = (session: Session) => Effect.sync(() => closeSessionUnsafe(session))

    const armExpiry = (session: Session) =>
      Effect.gen(function* () {
        if (session.closed) return
        const now = yield* Clock.currentTimeMillis
        const firesAt = session.wakeup?.firesAt
        const untilWakeup = firesAt === undefined ? 0 : Date.parse(firesAt) - now
        if (firesAt !== undefined && untilWakeup <= 0) setBackgroundTasks(session, session.backgroundTasks, null)
        if (!isIdle(session)) {
          cancelExpiry(session)
          return
        }
        if (session.expiry !== null) return
        const expire = Effect.sleep(Duration.sum(Duration.millis(Math.max(0, untilWakeup)), IDLE_SESSION_TTL)).pipe(
          Effect.andThen(
            Effect.sync(() => {
              session.expiry = null
              if (isIdle(session)) closeSessionUnsafe(session)
            }),
          ),
        )
        session.expiry = yield* Effect.forkIn(expire, layerScope)
      })

    const claim = (session: Session) => {
      session.claims++
      cancelExpiry(session)
      return session
    }

    const release = (session: Session) =>
      Effect.suspend(() => {
        session.claims--
        return armExpiry(session)
      })

    const lease = <A, E>(session: Session, use: (session: Session) => Effect.Effect<A, E>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => claim(session)),
        use,
        release,
      )

    const isLateRun = (session: Session, taskId: string, runId: string | undefined) => {
      const current = session.tasks.get(taskId)
      return runId !== undefined && current !== undefined && runId < current
    }

    const trackWakeup = (session: Session, message: SDKMessage) => {
      const call = wakeupCallOf(message)
      if (call !== null) {
        session.wakeupCall = call
        return
      }
      if (session.wakeupCall === null) return
      const wakeup = wakeupOf(message, session.wakeupCall, new Date().toISOString())
      if (wakeup === undefined) return
      session.wakeupCall = null
      setBackgroundTasks(session, session.backgroundTasks, wakeup)
    }

    const trackTask = (session: Session, message: SDKMessage) => {
      trackWakeup(session, message)
      if (message.type !== "system") return
      if (message.subtype === "background_tasks_changed") {
        session.taskSnapshots = true
        session.tasks.clear()
        for (const task of message.tasks) if (task.ambient !== true) session.tasks.set(task.task_id, task.run_id)
        setBackgroundTasks(session, backgroundTasksOf(message, session.backgroundTasks, new Date().toISOString()))
        return
      }
      // FIXME: CLIs that predate snapshots only send these edges, and the SDK says not to correlate the two streams
      if (session.taskSnapshots) return
      switch (message.subtype) {
        case "task_started":
          if (
            message.ambient !== true &&
            message.is_backgrounded !== false &&
            !isLateRun(session, message.task_id, message.run_id)
          )
            session.tasks.set(message.task_id, message.run_id)
          return
        case "task_updated": {
          if (isLateRun(session, message.task_id, message.run_id)) return
          const { status, is_backgrounded } = message.patch
          if (status === "completed" || status === "failed" || status === "killed")
            session.tasks.delete(message.task_id)
          else if (is_backgrounded === true) session.tasks.set(message.task_id, message.run_id)
          return
        }
        case "task_notification":
          if (!isLateRun(session, message.task_id, message.run_id)) session.tasks.delete(message.task_id)
          return
      }
    }

    const route = (session: Session, message: SDKMessage) => {
      trackTask(session, message)
      if (message.type === "system" && message.subtype === "session_state_changed") {
        session.reportsState = true
        if (message.state === "idle") {
          session.abandonedWakes = 0
          if (session.turn !== null && !awaitsAnswer(session))
            emit(session, session.heldEnd ?? (session.interrupted ? interruptedTurn : { type: "turn_completed" }))
        }
        return
      }
      const answered = answeredPrompts(message)
      if (answered !== undefined) {
        if (answered.length > 0) session.stampsPrompts = true
        session.answering = answered
      }
      const unstampedAbandoned = session.abandonedWakes > 0 && answered === undefined && session.answering.length === 0
      if (unstampedAbandoned) {
        if (message.type === "result") {
          if (!session.stampsPrompts) session.abandonedWakes -= 1
          session.working = false
          resetTurnLimits(session)
          return
        }
        if (message.type === "system" && message.subtype === "compact_boundary") {
          session.instructions.told = session.instructions.known
          session.instructions.compactions++
          return
        }
        if (
          message.type === "stream_event" ||
          message.type === "assistant" ||
          message.type === "user" ||
          (message.type === "system" && message.subtype === "status")
        )
          return
      }
      if (
        message.type === "stream_event" ||
        message.type === "assistant" ||
        (message.type === "system" && message.subtype === "init")
      )
        session.working = true
      const stale = session.answering.length > 0 && session.answering.every((uuid) => !session.turnPrompts.has(uuid))
      if (message.type === "result") {
        // FIXME: CLIs that predate prompt stamps name no prompt
        session.working = false
        for (const uuid of answered ?? []) session.withdrawals.delete(uuid)
        for (const uuid of answered ?? [...session.unanswered]) session.unanswered.delete(uuid)
        session.answering = []
        if (stale || awaitsAnswer(session)) {
          resetTurnLimits(session)
          return
        }
        if (answered !== undefined && answered.length > 0) session.abandonedWakes = 0
      } else if (stale) return
      if (message.type === "assistant" && message.parent_tool_use_id === null) session.lastAssistantUuid = message.uuid
      if (message.type === "system" && message.subtype === "init") {
        const refused = refusedBypass(session, message.permissionMode)
        session.unconfirmedLaunchMode = null
        if (refused) {
          emit(session, { type: "turn_failed", message: BYPASS_REFUSED })
          closeSessionUnsafe(session)
          return
        }
        session.sessionId = message.session_id
        resumable.set(session.threadId, {
          cwd: session.cwd,
          home: session.home,
          sessionId: message.session_id,
          sessionGrants: session.sessionGrants,
          attachmentPaths: session.attachmentPaths,
          instructions: session.instructions,
        })
      }
      if (message.type === "system" && message.subtype === "compact_boundary") {
        session.instructions.told = session.instructions.known
        session.instructions.compactions++
      }
      for (const event of mapMessage(message, session, new Date().toISOString())) {
        if (event.type === "turn_failed" && event.sessionLost) {
          session.sessionId = null
          resumable.delete(session.threadId)
          emit(session, event)
          closeSessionUnsafe(session)
          continue
        }
        if (isTerminal(event) && session.reportsState) session.heldEnd = event
        else emit(session, event)
      }
    }

    const endTurn = (session: Session, message: string) =>
      Effect.race(Deferred.await(session.stderrDrained), stderrGrace).pipe(
        Effect.andThen(
          Effect.sync(() =>
            emit(session, {
              type: "turn_failed",
              message: withStderr(message, session.stderr),
            }),
          ),
        ),
      )

    const pump = (session: Session) =>
      Stream.fromAsyncIterable(
        // FIXME: the Query's return() closes the transport, the raw generator's does not
        { [Symbol.asyncIterator]: () => session.query },
        agentError(id, "Claude Code stream failed"),
      ).pipe(
        Stream.runForEach((message) =>
          (session.receipt === null ? Effect.void : Deferred.await(session.receipt)).pipe(
            Effect.andThen(
              startsByItself(session, message) ? wake(session) : Effect.sync(() => route(session, message)),
            ),
            Effect.andThen(armExpiry(session)),
          ),
        ),
        Effect.catchCause((cause) => endTurn(session, errorMessage(Cause.squash(cause)))),
        Effect.ensuring(
          Effect.suspend(() =>
            endTurn(session, "Claude Code session ended unexpectedly").pipe(Effect.andThen(closeSession(session))),
          ),
        ),
      )

    const permissionModeFor = (accessMode: AccessMode, model: string) =>
      accessMode === "auto"
        ? Effect.map(listModels, (models) =>
            permissionMode(
              accessMode,
              models.some((listed) => listed.id === model && listed.autoMode),
            ),
          )
        : Effect.succeed(permissionMode(accessMode, false))

    const startSession = (input: SessionInput, mode: PermissionMode, launch: Readonly<Record<string, string>>) =>
      Effect.gen(function* () {
        const prompts = yield* Queue.unbounded<SDKUserMessage>()
        const unwritten: Session["unwritten"] = new Map()
        const abort = new AbortController()
        const stderr: StderrTail = { text: "" }
        const stderrDrained = yield* Deferred.make<void>()
        const markStderrDrained = () => Effect.runSync(Deferred.succeed(stderrDrained, undefined))
        const previous = resumable.get(input.threadId)
        const resume = input.resumeSessionId ?? previous?.sessionId
        const keepsGrants = previous !== undefined && previous.sessionId === resume && sameContext(previous, input)
        // FIXME: the CLI resumes with the system prompt its session began with, which can name another thread's folders
        const known = resume === undefined ? input.instructions : withoutEnvironment(input.instructions)
        const instructions: PinnedInstructions =
          previous !== undefined && previous.sessionId === resume
            ? previous.instructions
            : { system: input.instructions, known, told: known, compactions: 0 }
        const base = yield* baseOptions(input.home)
        const effort = effortLevelOf(input.effort)
        const { query } = yield* Effect.promise(() => import("@anthropic-ai/claude-agent-sdk"))
        const settingsFile = yield* writeSettingsFile(id, input.tmpDirectory, {
          ...(Object.keys(launch).length > 0 && { env: { ...launch } }),
          fastMode: input.fastMode,
          ...(input.autoCompactTokens !== null && { autoCompactWindow: input.autoCompactTokens }),
          ...(input.effort === ULTRACODE && { ultracode: true }),
          ...readDenials(input.unreadablePaths),
        })
        const coordinator = Boolean(input.coordinator)
        const handle = yield* Effect.try({
          try: () =>
            query({
              prompt: markWritten(Stream.toAsyncIterable(Stream.fromQueue(prompts)), unwritten),
              options: {
                ...base,
                // FIXME: session_state_changed idle is the CLI's only signal that background sub-agents are done
                env: { ...base.env, ...tmpEnv(input.tmpDirectory), CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" },
                cwd: input.cwd,
                model: input.model,
                ...(effort === null ? {} : { effort }),
                ...(coordinator ? { disallowedTools: [...COORDINATOR_DISALLOWED_TOOLS] } : {}),
                settings: settingsFile,
                ...(resume === undefined ? {} : { resume }),
                ...(input.forkAt !== null && { forkSession: true, resumeSessionAt: input.forkAt }),
                includePartialMessages: true,
                settingSources: ["user", "project", "local"],
                systemPrompt: { type: "preset", preset: "claude_code", append: instructions.system },
                permissionMode: mode,
                // FIXME: the SDK lets a live session switch to full access only when this is set at start
                allowDangerouslySkipPermissions: true,
                thinking: { type: "adaptive", display: "summarized" },
                agentProgressSummaries: true,
                canUseTool: (toolName, toolInput, options) => {
                  if (session.abandonedWakes > 0 && session.answering.length === 0) {
                    return Promise.resolve({
                      behavior: "deny" as const,
                      message: "Turn interrupted",
                    })
                  }
                  if (coordinator && COORDINATOR_DISALLOWED_SET.has(toolName)) {
                    return Promise.resolve({
                      behavior: "deny" as const,
                      message:
                        "Coordinator sessions cannot run shell commands or access repository files directly. Dispatch a worker thread with create_thread, or use read_project_note / write_project_note for project notes.",
                    })
                  }
                  const { mcpServer } = options
                  if (mcpServer?.source === "sdk" && input.services.some(({ name }) => name === mcpServer.name)) {
                    return Promise.resolve({ behavior: "allow" as const, updatedInput: toolInput })
                  }
                  return toolName === QUESTION_TOOL
                    ? questions.ask(session, toolInput, options)
                    : approvals.ask(session, toolName, toolInput, options)
                },
                mcpServers: {
                  ...Object.fromEntries(
                    input.services.map(({ name, connection }) => [name, relayedMcpServer(name, connection)]),
                  ),
                  hinacode: relayedMcpServer("hinacode", input.mcpServer),
                },
                abortController: abort,
                // FIXME: the SDK keeps a stderr tail only for a CLI it spawns itself
                spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
                  const child = spawn(command, args, { cwd, env, signal, stdio: ["pipe", "pipe", "pipe"] })
                  child.stderr.setEncoding("utf8")
                  child.stderr.on("data", (chunk: string) => {
                    stderr.text = (stderr.text + chunk).slice(-STDERR_TAIL_CHARS)
                  })
                  child.stderr.once("close", markStderrDrained)
                  child.once("exit", () => setTimeout(markStderrDrained, Duration.toMillis(STDERR_DRAIN_GRACE)).unref())
                  child.once(
                    "exit",
                    registerAgentPid(input.threadId, () => child.pid),
                  )
                  return child
                },
              },
            }),
          catch: agentError(id, "Failed to start Claude Code"),
        }).pipe(Effect.tapError(() => Effect.sync(() => rmSync(settingsFile, { force: true }))))
        const session: Session = {
          threadId: input.threadId,
          provider: id,
          cwd: input.cwd,
          home: input.home,
          model: input.model,
          effort: input.effort,
          fastMode: input.fastMode,
          instructions,
          coordinator,
          services: serviceVersions(input),
          autoCompactTokens: input.autoCompactTokens,
          launch,
          settingsFile,
          permissionMode: mode,
          unconfirmedLaunchMode: mode,
          prompts,
          abort,
          stderr,
          stderrDrained,
          query: handle,
          sessionGrants: keepsGrants ? previous.sessionGrants : new Set(),
          attachmentPaths: keepsGrants ? previous.attachmentPaths : new Set(),
          pendingEdits: new Map(),
          limitMessage: null,
          limitResetAt: null,
          signedOut: false,
          subagents: new Map(),
          subagentRequests: new Map(),
          lastRequest: null,
          sessionId: resume ?? null,
          lastAssistantUuid: null,
          turn: null,
          interrupted: false,
          turnPrompts: new Set(),
          unanswered: new Set(),
          withdrawals: new Map(),
          unwritten,
          working: false,
          receipt: null,
          answering: [],
          tasks: new Map(),
          taskSnapshots: false,
          backgroundTasks: [],
          wakeupCall: null,
          wakeup: null,
          reportsState: false,
          stampsPrompts: false,
          heldEnd: null,
          abandonedWakes: 0,
          claims: 1,
          expiry: null,
          closed: false,
        }
        sessions.set(input.threadId, session)
        yield* Effect.forkIn(pump(session), layerScope)
        return session
      })

    const lockedSession =
      (threadId: string) =>
      <A, E>(effect: Effect.Effect<A, E>) => {
        let lock = sessionLocks.get(threadId)
        if (lock === undefined) sessionLocks.set(threadId, (lock = Semaphore.makeUnsafe(1)))
        return Semaphore.withPermit(lock, effect)
      }

    const backgroundWorkBlocksRestart = (session: Session) => {
      const labels = [...session.backgroundTasks, ...(session.wakeup === null ? [] : [session.wakeup])].map(
        (task) => task.label,
      )
      const running = labels.length > 0 ? labels.join(", ") : "background work"
      return new AgentError({
        provider: id,
        message: `This change restarts Claude Code, which would stop ${running}. Stop the background work on this thread first, or wait for it to finish.`,
      })
    }

    const reuseOrStartSession = (input: SessionInput, mode: PermissionMode) =>
      Effect.gen(function* () {
        const launch = yield* launchEnv(input)
        const existing = sessions.get(input.threadId)
        if (existing !== undefined) {
          // FIXME: the CLI reads its skills, MCP servers and auto-compact window once per process
          if (
            sameContext(existing, input) &&
            sameLaunch(existing.launch, launch) &&
            existing.coordinator === Boolean(input.coordinator) &&
            existing.autoCompactTokens === input.autoCompactTokens &&
            (sameVersions(existing.services, serviceVersions(input)) || hasBackgroundWork(existing))
          )
            return claim(existing)
          if (hasBackgroundWork(existing)) return yield* backgroundWorkBlocksRestart(existing)
          yield* closeSession(existing)
        }
        return yield* startSession(input, mode, launch)
      })

    const acquireSession = (input: SessionInput, mode: PermissionMode) =>
      reuseOrStartSession(input, mode).pipe(lockedSession(input.threadId))

    const warm = (input: SessionInput) =>
      Effect.flatMap(permissionModeFor(input.accessMode, input.model), (mode) =>
        Effect.suspend(() => {
          const existing = sessions.get(input.threadId)
          if (existing !== undefined && (!isIdle(existing) || existing.wakeup !== null)) return Effect.void
          return Effect.acquireUseRelease(reuseOrStartSession(input, mode), () => Effect.void, release)
        }).pipe(lockedSession(input.threadId)),
      )

    const interruptQuery = (session: Session) =>
      Effect.suspend(() => {
        session.interrupted = true
        return Effect.promise(() => session.query.interrupt()).pipe(Effect.ignore)
      })

    const withdrawUnread = (session: Session) =>
      Effect.gen(function* () {
        const query: CancellingQuery = session.query
        const cancelQueued = [...session.withdrawals.values()].some(({ steered }) => steered)
        const answer = yield* Effect.tryPromise(() => query.interrupt({ cancelQueued })).pipe(
          Effect.orElseSucceed(() => undefined),
        )
        const cancelled = new Set(answer?.cancelled)
        const withdrawn = [...session.withdrawals].filter(([uuid]) => cancelled.has(uuid))
        for (const [uuid] of withdrawn) {
          session.withdrawals.delete(uuid)
          session.unanswered.delete(uuid)
        }
        yield* Effect.forEach(withdrawn.toReversed(), ([, { onWithdrawn }]) => onWithdrawn)
        if (withdrawn.length > 0 && !session.working && !awaitsAnswer(session)) emit(session, interruptedTurn)
      })

    const stopTurn = (session: Session) =>
      Effect.gen(function* () {
        session.interrupted = true
        yield* Effect.forEach([...session.unwritten.values()], (written) => Deferred.await(written)).pipe(
          Effect.timeoutOption(WRITE_GRACE),
        )
        while (session.receipt !== null) yield* Deferred.await(session.receipt)
        const receipt = Deferred.makeUnsafe<void>()
        session.receipt = receipt
        yield* withdrawUnread(session).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              session.receipt = null
              return Deferred.succeed(receipt, undefined)
            }),
          ),
        )
      }).pipe(Effect.uninterruptible)

    const switchPermissionMode = (session: Session, mode: PermissionMode) =>
      Effect.gen(function* () {
        if (mode === session.permissionMode) return
        yield* Effect.tryPromise({
          try: () => session.query.setPermissionMode(mode),
          catch: agentError(id, "Failed to switch access mode"),
        })
        session.permissionMode = mode
      })

    const openTurn = (session: Session, turn: TurnQueue) => {
      session.turn = turn
      resetTurnLimits(session)
      session.interrupted = false
      session.heldEnd = null
      session.turnPrompts.clear()
      session.lastRequest = null
    }

    const abandon = (session: Session, turn: TurnQueue) =>
      session.turn === turn
        ? Effect.sync(() => {
            const unstampedWake = session.turnPrompts.size === 0 && (session.heldEnd === null || session.stampsPrompts)
            session.turn = null
            session.turnPrompts.clear()
            if (unstampedWake) session.abandonedWakes += 1
          }).pipe(Effect.andThen(interruptQuery(session)))
        : Effect.void

    const wake = (session: Session) =>
      Effect.gen(function* () {
        const { sessionId } = session
        if (sessionId === null) return
        const turn: TurnQueue = yield* Queue.unbounded<AgentEvent, AgentError | Cause.Done>()
        session.reportsState = true
        openTurn(session, turn)
        const events = Stream.fromQueue(turn).pipe(Stream.ensuring(Effect.suspend(() => abandon(session, turn))))
        yield* Queue.offer(wakes, {
          threadId: session.threadId,
          sessionId,
          events,
          discard: Effect.suspend(() => abandon(session, turn)),
        })
      })

    const startTurn = (session: Session, input: RunTurnInput, mode: PermissionMode, turn: TurnQueue) =>
      Effect.gen(function* () {
        if (session.turn !== null) {
          return yield* new AgentError({
            provider: id,
            message: "A turn is already running on this thread",
          })
        }
        if (session.model !== input.model) {
          yield* Effect.tryPromise({
            try: () => session.query.setModel(input.model),
            catch: agentError(id, "Failed to switch model"),
          })
          session.model = input.model
        }
        if (session.effort !== input.effort || session.fastMode !== input.fastMode) {
          yield* Effect.tryPromise({
            try: () =>
              session.query.applyFlagSettings({
                effortLevel: effortLevelOf(input.effort),
                ultracode: input.effort === ULTRACODE,
                fastMode: input.fastMode,
              }),
            catch: agentError(id, "Failed to switch effort or fast mode"),
          })
          session.effort = input.effort
          session.fastMode = input.fastMode
        }
        yield* switchPermissionMode(session, mode)
        const update = input.prompt.trimStart().startsWith("/")
          ? null
          : instructionsUpdate(session.instructions.told, input.instructions)
        const prompt = withUltrathink(input.prompt, input.effort)
        const message = yield* userMessage(id, update === null ? prompt : `${update}\n\n${prompt}`, input.attachments)
        if (session.turn !== null) {
          return yield* new AgentError({
            provider: id,
            message: "A turn is already running on this thread",
          })
        }
        openTurn(session, turn)
        session.turnPrompts.add(message.uuid)
        session.unanswered.add(message.uuid)
        const { told, compactions } = session.instructions
        session.withdrawals.set(message.uuid, {
          steered: false,
          onWithdrawn: Effect.suspend(() => {
            if (session.instructions.compactions === compactions) session.instructions.told = told
            return input.onWithdrawn ?? Effect.void
          }),
        })
        session.unwritten.set(message.uuid, Deferred.makeUnsafe())
        yield* Effect.addFinalizer(() => abandon(session, turn))
        for (const attachment of input.attachments) session.attachmentPaths.add(attachment.path)
        yield* Queue.offer(session.prompts, message)
        if (update !== null) session.instructions.told = input.instructions
        yield* input.onOpen ?? Effect.void
      })

    const runTurn = (input: RunTurnInput) =>
      Stream.callback<AgentEvent, AgentError>((turn) =>
        Effect.flatMap(permissionModeFor(input.accessMode, input.model), (mode) =>
          Effect.acquireUseRelease(
            acquireSession(input, mode),
            (session) => startTurn(session, input, mode, turn),
            release,
          ),
        ),
      )

    const steer = (
      threadId: string,
      text: string,
      attachments: ReadonlyArray<Attachment>,
      priority: SteerPriority,
      onWithdrawn: Effect.Effect<void> = Effect.void,
    ) =>
      Effect.gen(function* () {
        const message = yield* userMessage(id, text, attachments, priority)
        const session = sessions.get(threadId)
        if (session?.turn == null || session.interrupted) return false
        session.turnPrompts.add(message.uuid)
        session.unanswered.add(message.uuid)
        session.withdrawals.set(message.uuid, { steered: true, onWithdrawn })
        session.unwritten.set(message.uuid, Deferred.makeUnsafe())
        for (const attachment of attachments) session.attachmentPaths.add(attachment.path)
        yield* Queue.offer(session.prompts, message)
        return true
      })

    const transcriptUsage = perHome(makeTranscriptUsage)
    const usage = (sessionId: string, home: AccountHome | null) =>
      Effect.tryPromise({
        try: () => transcriptUsage(home?.dir ?? claudeHome())(sessionId),
        catch: agentError(id, "Failed to read Claude transcripts"),
      })

    const listCommands = ({
      threadId,
      cwd,
      home,
    }: {
      readonly threadId: string
      readonly cwd: string
      readonly home: AccountHome | null
    }) =>
      Effect.suspend(() => {
        const session = sessions.get(threadId)
        return session !== undefined && session.cwd === cwd && sameHome(session.home, home)
          ? lease(session, (leased) =>
              Effect.tryPromise({
                try: () => leased.query.supportedCommands(),
                catch: agentError(id, "Failed to list Claude commands"),
              }),
            )
          : Cache.get(probedCommands, commandsKey(cwd, home))
      }).pipe(Effect.map((commands) => commands.map(toCommand)))

    yield* Effect.addFinalizer(() => Effect.forEach([...sessions.values()], closeSession, { discard: true }))

    const provider: HarnessProvider = {
      id,
      listModels,
      usage,
      listCommands,
      runTurn,
      warm,
      wakes: Stream.fromQueue(wakes),
      backgroundTasks: {
        changes: Stream.fromQueue(backgroundTaskChanges),
        stop: (threadId, taskId) =>
          Effect.suspend(() => {
            const session = sessions.get(threadId)
            if (session === undefined) return Effect.void
            return lease(session, (leased) =>
              Effect.tryPromise({
                try: () => leased.query.stopTask(taskId),
                catch: agentError(id, "Failed to stop the background task"),
              }),
            )
          }),
        moveCommand: (threadId, callId) =>
          Effect.suspend(() => {
            const session = sessions.get(threadId)
            if (session === undefined) return Effect.succeed(false)
            return lease(session, (leased) =>
              Effect.tryPromise({
                try: () => leased.query.backgroundTasks(callId),
                catch: agentError(id, "Failed to move the command to the background"),
              }),
            )
          }),
      },
      steer,
      interrupt: (threadId) => {
        const session = sessions.get(threadId)
        return session === undefined ? Effect.void : stopTurn(session)
      },
      closeSession: (threadId) =>
        Effect.sync(() => {
          resumable.delete(threadId)
          const session = sessions.get(threadId)
          if (session !== undefined) closeSessionUnsafe(session)
        }),
      contextBreakdown: (threadId) =>
        Effect.suspend(() => {
          const session = sessions.get(threadId)
          if (session === undefined) return Effect.succeed(null)
          return lease(session, (leased) =>
            Effect.tryPromise({
              try: () => leased.query.getContextUsage(),
              catch: agentError(id, "Failed to read the context usage"),
            }),
          ).pipe(Effect.map(toContextBreakdown))
        }),
      stopSubagent: (threadId, subagentId) =>
        Effect.suspend(() => {
          const session = sessions.get(threadId)
          if (session === undefined) return Effect.void
          return lease(session, (leased) =>
            Effect.tryPromise({
              try: () => leased.query.stopTask(subagentId),
              catch: agentError(id, "Failed to stop the sub-agent"),
            }),
          )
        }),
      respondApproval: approvals.respond,
      respondQuestion: questions.respond,
      setAccessMode: (threadId, accessMode) =>
        Effect.gen(function* () {
          const session = sessions.get(threadId)
          if (session === undefined) return
          const mode = yield* permissionModeFor(accessMode, session.model)
          if (session.closed) return
          yield* lease(session, (leased) => switchPermissionMode(leased, mode))
        }),
    }
    return provider
  })

export const layer = Layer.effect(
  ClaudeProvider,
  Effect.gen(function* () {
    const modelsByCli = yield* Cache.makeWith((_cli: string) => fetchModels, {
      capacity: 1,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(10) : Duration.zero),
    })
    const cachedModels = Effect.all([
      installedBinary("claude", "claude"),
      Effect.orElseSucceed(installedVersion("claude"), () => "unknown"),
    ]).pipe(Effect.flatMap((cli) => Cache.get(modelsByCli, cli.join("\n"))))
    const harness = yield* makeClaudeHarness({
      id: "claude",
      listModels: Effect.orElseSucceed(cachedModels, () => FALLBACK_MODELS),
      launchEnv: () => Effect.succeed({}),
    })
    return ClaudeProvider.of({ ...harness, account, planLimits, copySession, listSessions, readSession })
  }),
)

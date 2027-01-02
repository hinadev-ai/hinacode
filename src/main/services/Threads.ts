import { randomUUID } from "node:crypto"
import { join } from "node:path"
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  type PlatformError,
  PubSub,
  Schema,
  type Scope,
  Semaphore,
  Stream,
} from "effect"
import { customAlphabet } from "nanoid"
import { SqlClient, SqlSchema } from "effect/sql"
import { AccountProviderId, ForkPoint, ProviderId } from "../../shared/agent.ts"
import { UsageLimit } from "../../shared/limits.ts"
import { RESET, clearStop, nextStop, resetStop, stateOf, transitions } from "../../shared/threadLifecycle.ts"
import {
  type AccessMode,
  authorThreadIdOf,
  type Changes,
  type ChangesScope,
  chatFolder,
  isThreadBusy,
  MessagePart,
  type Project,
  ProjectBrief,
  QueuedMessage,
  type RewindFilesMode,
  type RewoundTurn,
  ScheduledMessage,
  Thread,
  type ThreadReset,
  type ThreadStatus,
  type UndoneTurn,
  type CheckoutTarget,
  type WorkspaceChoice,
  type Worktree,
  LastStop,
  type StopReason,
} from "../../shared/domain.ts"
import { parseGitHubRepository } from "../../shared/github.ts"
import { nowIso } from "./clock.ts"
import {
  CheckpointExpiredError,
  type FolderMissingError,
  NotFoundError,
  type PersistenceError,
  persistence,
  PullRequestElsewhereError,
  type RootBusyError,
  type WorktreesChangingError,
  type WorktreeUnreachableError,
  BotChatPendingError,
  ThreadBusyError,
  ThreadStartedError,
  type WorktreeBusyError,
} from "./errors.ts"
import { AgentAccounts } from "./AgentAccounts.ts"
import { Events } from "./Events.ts"
import { folderFiles } from "./folderFiles.ts"
import { placeholderBranch } from "./branchName.ts"
import { type CommandError, Git } from "./Git.ts"
import { GitHub, type GitHubError } from "./GitHub.ts"
import { Projects } from "./Projects.ts"
import { Scratch } from "./Scratch.ts"
import { Secrets, threadSecretPrefix } from "./Secrets.ts"
import {
  changedPaths,
  diffTrees,
  diffWorkingTree,
  hasTreeObject,
  restoreWorkingTree,
  snapshotWorkingTree,
} from "./workingTree.ts"
import { Settings } from "./Settings.ts"
import { Terminals } from "./Terminals.ts"
import { makeActiveWorkspace } from "./workspace.ts"
import { Worktrees } from "./Worktrees.ts"

const MAX_LISTED_FILES = 50_000

const newThreadId = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 12)

export const randomName = () => `thread-${randomUUID().slice(0, 5)}`

const ThreadRow = Schema.Struct({
  ...Thread.fields,
  fastMode: Schema.BooleanFromBit,
  usageLimit: Schema.NullOr(Schema.fromJsonString(UsageLimit)),
  forkedFrom: Schema.NullOr(Schema.fromJsonString(ForkPoint)),
  queue: Schema.fromJsonString(Schema.Array(QueuedMessage)),
  scheduled: Schema.fromJsonString(Schema.Array(ScheduledMessage)),
  projectBrief: Schema.optional(Schema.NullOr(Schema.fromJsonString(ProjectBrief))),
  lastStop: Schema.optional(Schema.NullOr(Schema.fromJsonString(LastStop))),
})

interface CreateThread {
  readonly projectId: string
  readonly title: string
  readonly provider: ProviderId
  readonly model: string
  readonly effort?: string | null | undefined
  readonly fastMode?: boolean | undefined
  readonly accessMode?: AccessMode | undefined
  readonly worktree?: { readonly branch: string; readonly baseRef: string } | undefined
  readonly createdBy?: string | undefined
  readonly parentId?: string | undefined
  readonly raceId?: string | null | undefined
  readonly accountId?: string | null | undefined
  readonly ownerProjectId?: string | null | undefined
  readonly projectBrief?: ProjectBrief | null | undefined
}

const orNull = <A, E>(effect: Effect.Effect<A, E | NotFoundError>) =>
  effect.pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))

type AccountScope = Pick<Thread, "projectId" | "ownerProjectId">

type DraftThread = Omit<CreateThread, "worktree" | "createdBy" | "parentId" | "raceId" | "accountId">

export interface ArchiveOptions {
  readonly discardChanges?: boolean
}

export interface UpdateThread {
  readonly id: string
  readonly title?: string | undefined
  readonly provider?: ProviderId | undefined
  readonly accountId?: string | null | undefined
  readonly model?: string | undefined
  readonly effort?: string | null | undefined
  readonly fastMode?: boolean | undefined
  readonly accessMode?: AccessMode | undefined
  readonly status?: ThreadStatus | undefined
  readonly stop?: StopReason | undefined
  readonly startsItself?: boolean | undefined
  readonly usageLimit?: UsageLimit | null | undefined
  readonly sortIndex?: number | undefined
  readonly pinned?: boolean | undefined
  readonly snoozedUntil?: string | null | undefined
  readonly settled?: boolean | undefined
  readonly providerSessionId?: string | null | undefined
  readonly queue?: ReadonlyArray<QueuedMessage> | undefined
  readonly scheduled?: ReadonlyArray<ScheduledMessage> | undefined
  readonly ownerProjectId?: string | null | undefined
  readonly projectBrief?: ProjectBrief | null | undefined
}

const arranging = new Set([
  "id",
  "title",
  "sortIndex",
  "pinned",
  "snoozedUntil",
  "settled",
  "provider",
  "accountId",
  "model",
  "effort",
  "fastMode",
  "accessMode",
  "ownerProjectId",
])

const startsWork = (from: ThreadStatus, to: ThreadStatus) =>
  ((from === "idle" || from === "interrupted" || from === "limited") && to === "running") ||
  (from === "archived" && to !== "archived")

const onlyArranges = (input: UpdateThread) =>
  Object.entries(input).every(([key, value]) => arranging.has(key) || value === undefined)

type ArchiveError =
  | PersistenceError
  | NotFoundError
  | CommandError
  | WorktreeBusyError
  | ThreadBusyError
  | BotChatPendingError

export class Threads extends Context.Service<
  Threads,
  {
    readonly list: Effect.Effect<ReadonlyArray<Thread>, PersistenceError>
    readonly sidechats: Effect.Effect<ReadonlyArray<Thread>, PersistenceError>
    readonly listByRace: (raceId: string) => Effect.Effect<ReadonlyArray<Thread>, PersistenceError>
    readonly setRaceId: (id: string, raceId: string | null) => Effect.Effect<Thread, PersistenceError | NotFoundError>
    readonly onAccount: (accountId: string) => Effect.Effect<ReadonlyArray<Thread>, PersistenceError>
    readonly projectAccount: (
      scope: AccountScope,
      provider: ProviderId,
    ) => Effect.Effect<string | null, PersistenceError>
    readonly get: (id: string) => Effect.Effect<Thread, PersistenceError | NotFoundError>
    readonly create: (
      input: CreateThread,
    ) => Effect.Effect<Thread, PersistenceError | NotFoundError | CommandError | WorktreesChangingError>
    readonly askStop: (id: string, by: string, pressedAt?: number) => Effect.Effect<void, PersistenceError>
    readonly stopBeforeStart: (id: string, by: string, pressedAt?: number) => Effect.Effect<void, PersistenceError>
    readonly liftStop: (id: string) => Effect.Effect<void, PersistenceError>
    readonly forgetFailures: (id: string) => Effect.Effect<void, PersistenceError>
    readonly update: (input: UpdateThread) => Effect.Effect<Thread, PersistenceError | NotFoundError>
    readonly writes: Effect.Effect<Stream.Stream<Thread>, never, Scope.Scope>
    readonly fork: (
      threadId: string,
      messageId?: string,
    ) => Effect.Effect<
      Thread,
      PersistenceError | NotFoundError | CommandError | WorktreesChangingError | PlatformError.PlatformError
    >
    readonly sidechat: (threadId: string) => Effect.Effect<Thread, PersistenceError | NotFoundError>
    readonly sidechatOf: (threadId: string) => Effect.Effect<Option.Option<Thread>, PersistenceError>
    readonly rebaseSidechat: (
      id: string,
      parent: Thread,
      forkPoint: ForkPoint | null,
    ) => Effect.Effect<Thread, PersistenceError | NotFoundError>
    readonly listFiles: (
      id: string,
    ) => Effect.Effect<ReadonlyArray<string>, PersistenceError | NotFoundError | FolderMissingError | CommandError>
    readonly started: (id: string) => Effect.Effect<boolean, PersistenceError>
    readonly draft: (
      input: DraftThread,
    ) => Effect.Effect<Thread, PersistenceError | NotFoundError | CommandError | WorktreesChangingError>
    readonly whilePlacing: <A, E, R>(id: string, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
    readonly latestActive: (projectId: string) => Effect.Effect<Option.Option<Thread>, PersistenceError>
    readonly latestActiveOrDraft: (
      input: DraftThread,
    ) => Effect.Effect<Thread, PersistenceError | NotFoundError | CommandError | WorktreesChangingError>
    readonly promoteDraft: (id: string) => Effect.Effect<Thread, PersistenceError | NotFoundError>
    readonly prepareWorkspace: (
      id: string,
      choice: WorkspaceChoice,
    ) => Effect.Effect<
      { readonly thread: Thread; readonly pullRequestUrl: string | null },
      | PersistenceError
      | NotFoundError
      | CommandError
      | ThreadStartedError
      | GitHubError
      | Schema.SchemaError
      | PullRequestElsewhereError
      | RootBusyError
      | WorktreesChangingError
      | WorktreeUnreachableError
    >
    readonly archive: (id: string, options?: ArchiveOptions) => Effect.Effect<Thread, ArchiveError>
    readonly archiveIf: <E>(
      id: string,
      stillDue: (thread: Thread) => Effect.Effect<boolean, E>,
      options?: ArchiveOptions,
    ) => Effect.Effect<
      Option.Option<Thread>,
      E | PersistenceError | NotFoundError | CommandError | WorktreeBusyError | ThreadBusyError
    >
    readonly adopt: (thread: Thread) => Effect.Effect<Thread, PersistenceError | NotFoundError>
    readonly unarchive: (id: string) => Effect.Effect<Thread, ArchiveError>
    readonly settle: (id: string) => Effect.Effect<Thread, PersistenceError | NotFoundError | ThreadBusyError>
    readonly settleIf: (
      id: string,
      stillDue: (thread: Thread) => boolean,
    ) => Effect.Effect<Option.Option<Thread>, PersistenceError | NotFoundError>
    readonly settleMerged: <E>(
      id: string,
      stillDue: (thread: Thread, workStartedAt: string | null) => Effect.Effect<boolean, E>,
    ) => Effect.Effect<Option.Option<Thread>, E | PersistenceError | NotFoundError | CommandError | WorktreeBusyError>
    readonly unsettle: (id: string) => Effect.Effect<Thread, PersistenceError | NotFoundError>
    readonly workStartedAt: (id: string) => Effect.Effect<string | null, PersistenceError>
    readonly remove: (
      id: string,
      options?: { readonly removeWorktree?: boolean | undefined },
    ) => Effect.Effect<void, PersistenceError | NotFoundError | CommandError | WorktreeBusyError>
    readonly changes: (
      id: string,
      scope: ChangesScope,
    ) => Effect.Effect<
      Changes | null,
      PersistenceError | NotFoundError | FolderMissingError | CommandError | PlatformError.PlatformError
    >
    readonly undoTurn: (
      id: string,
    ) => Effect.Effect<
      UndoneTurn,
      | PersistenceError
      | NotFoundError
      | FolderMissingError
      | CommandError
      | PlatformError.PlatformError
      | ThreadBusyError
    >
    readonly rewind: (input: {
      readonly threadId: string
      readonly messageId: string
      readonly files: RewindFilesMode
    }) => Effect.Effect<
      RewoundTurn,
      | PersistenceError
      | NotFoundError
      | FolderMissingError
      | CommandError
      | PlatformError.PlatformError
      | ThreadBusyError
      | CheckpointExpiredError
    >
    readonly reset: (
      id: string,
    ) => Effect.Effect<
      ThreadReset & { readonly sidechat: Thread | null; readonly firstMessageId: string | null },
      PersistenceError | NotFoundError | ThreadBusyError
    >
    readonly captureWorkingTree: (cwd: string) => Effect.Effect<string | null>
    readonly recordTurnBase: (input: {
      readonly threadId: string
      readonly tree: string | null
    }) => Effect.Effect<void, PersistenceError>
    readonly recordTurnCheckpoint: (input: {
      readonly threadId: string
      readonly messageId: string
      readonly baseTree: string
    }) => Effect.Effect<void, PersistenceError>
    readonly recordTurnEnd: (input: {
      readonly threadId: string
      readonly tree: string | null
      readonly messageId?: string | undefined
    }) => Effect.Effect<void, PersistenceError>
    readonly resetInterrupted: Effect.Effect<void, PersistenceError>
  }
>()("hinacode/Threads") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const projects = yield* Projects
  const worktrees = yield* Worktrees
  const git = yield* Git
  const github = yield* GitHub
  const settings = yield* Settings
  const accounts = yield* AgentAccounts
  const terminals = yield* Terminals
  const scratch = yield* Scratch
  const secrets = yield* Secrets
  const events = yield* Events
  const activeWorkspace = yield* makeActiveWorkspace
  const gitContext = yield* Effect.context<Git | FileSystem.FileSystem>()
  const fs = yield* FileSystem.FileSystem

  const encodeRow = Schema.encodeEffect(ThreadRow)
  const written = yield* PubSub.unbounded<Thread>()

  const findAll = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ThreadRow,
    execute: () =>
      sql`SELECT * FROM thread WHERE side_of IS NULL AND ${sql.in("provider", [...ProviderId.literals])} ORDER BY project_id, sort_index`,
  })
  const findSidechats = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ThreadRow,
    execute: () =>
      sql`SELECT * FROM thread WHERE side_of IS NOT NULL AND ${sql.in("provider", [...ProviderId.literals])} ORDER BY created_at`,
  })
  const findByRace = SqlSchema.findAll({
    Request: Schema.String,
    Result: ThreadRow,
    execute: (raceId) => sql`SELECT * FROM thread WHERE race_id = ${raceId} ORDER BY created_at, rowid`,
  })
  const findOnAccount = SqlSchema.findAll({
    Request: Schema.String,
    Result: ThreadRow,
    execute: (accountId) => sql`SELECT * FROM thread WHERE account_id = ${accountId}`,
  })
  const findById = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: ThreadRow,
    execute: (id) => sql`SELECT * FROM thread WHERE id = ${id}`,
  })
  const placing = new Set<string>()
  const findDraft = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: ThreadRow,
    execute: (projectId) => sql`
      SELECT * FROM thread
      WHERE ${sql.and([sql`project_id = ${projectId} AND status = 'draft' AND created_by = 'user'`, ...[...placing].map((id) => sql`id != ${id}`)])}
      ORDER BY created_at DESC LIMIT 1
    `,
  })
  const findLatestActive = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: ThreadRow,
    execute: (projectId) => sql`
      SELECT * FROM thread
      WHERE project_id = ${projectId} AND side_of IS NULL AND status NOT IN ('draft', 'archived')
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `,
  })
  const findOtherBotChats = SqlSchema.findAll({
    Request: Schema.Struct({ id: Schema.String, projectId: Schema.String }),
    Result: ThreadRow,
    execute: ({ id, projectId }) => sql`
      SELECT * FROM thread
      WHERE project_id = ${projectId} AND id != ${id} AND side_of IS NULL AND status NOT IN ('draft', 'archived')
    `,
  })
  const findSidechat = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: ThreadRow,
    execute: (parentId) => sql`SELECT * FROM thread WHERE side_of = ${parentId}`,
  })
  const detachChildRows = SqlSchema.findAll({
    Request: Schema.String,
    Result: ThreadRow,
    execute: (parentId) => sql`UPDATE thread SET parent_id = NULL WHERE parent_id = ${parentId} RETURNING *`,
  })
  const nextSortIndex = SqlSchema.findOne({
    Request: Schema.String,
    Result: Schema.Struct({ next: Schema.Number }),
    execute: (projectId) =>
      sql`SELECT COALESCE(MAX(sort_index) + 1, 0) AS next FROM thread WHERE project_id = ${projectId}`,
  })

  const findForkPoints = SqlSchema.findAll({
    Request: Schema.Struct({ threadId: Schema.String, messageId: Schema.NullOr(Schema.String) }),
    Result: Schema.Struct({ id: Schema.String, forkPoint: Schema.fromJsonString(ForkPoint) }),
    execute: ({ threadId, messageId }) => sql`
      SELECT id, fork_point FROM message
      WHERE thread_id = ${threadId} AND fork_point IS NOT NULL AND (${messageId} IS NULL OR id = ${messageId})
      ORDER BY created_at DESC, rowid DESC
    `,
  })

  const findTurnTrees = SqlSchema.findOne({
    Request: Schema.String,
    Result: Schema.Struct({ turnBaseTree: Schema.NullOr(Schema.String), turnEndTree: Schema.NullOr(Schema.String) }),
    execute: (id) => sql`SELECT turn_base_tree, turn_end_tree FROM thread WHERE id = ${id}`,
  })

  const findUserMessage = SqlSchema.findOneOption({
    Request: Schema.Struct({ threadId: Schema.String, messageId: Schema.String }),
    Result: Schema.Struct({
      id: Schema.String,
      createdAt: Schema.String,
      rowid: Schema.Number,
      parts: Schema.fromJsonString(Schema.Array(MessagePart)),
    }),
    execute: ({ threadId, messageId }) => sql`
      SELECT id, created_at, rowid, parts FROM message
      WHERE thread_id = ${threadId} AND id = ${messageId} AND role = 'user'
    `,
  })

  const findCheckpoint = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Schema.Struct({ baseTree: Schema.String, endTree: Schema.NullOr(Schema.String) }),
    execute: (messageId) => sql`SELECT base_tree, end_tree FROM turn_checkpoint WHERE message_id = ${messageId}`,
  })

  const findForkPointsBefore = SqlSchema.findAll({
    Request: Schema.Struct({ threadId: Schema.String, createdAt: Schema.String, rowid: Schema.Number }),
    Result: Schema.Struct({ id: Schema.String, forkPoint: Schema.fromJsonString(ForkPoint) }),
    execute: ({ threadId, createdAt, rowid }) => sql`
      SELECT id, fork_point FROM message
      WHERE thread_id = ${threadId}
        AND fork_point IS NOT NULL
        AND (created_at < ${createdAt} OR (created_at = ${createdAt} AND rowid < ${rowid}))
      ORDER BY created_at DESC, rowid DESC
    `,
  })

  const findMessagesFrom = SqlSchema.findAll({
    Request: Schema.Struct({ threadId: Schema.String, createdAt: Schema.String, rowid: Schema.Number }),
    Result: Schema.Struct({ id: Schema.String }),
    execute: ({ threadId, createdAt, rowid }) => sql`
      SELECT id FROM message
      WHERE thread_id = ${threadId}
        AND (created_at > ${createdAt} OR (created_at = ${createdAt} AND rowid >= ${rowid}))
      ORDER BY created_at, rowid
    `,
  })

  const findLatestCheckpointBefore = SqlSchema.findOneOption({
    Request: Schema.Struct({ threadId: Schema.String, createdAt: Schema.String, rowid: Schema.Number }),
    Result: Schema.Struct({ baseTree: Schema.String, endTree: Schema.NullOr(Schema.String) }),
    execute: ({ threadId, createdAt, rowid }) => sql`
      SELECT tc.base_tree, tc.end_tree
      FROM turn_checkpoint tc
      JOIN message m ON m.id = tc.message_id
      WHERE tc.thread_id = ${threadId}
        AND (m.created_at < ${createdAt} OR (m.created_at = ${createdAt} AND m.rowid < ${rowid}))
      ORDER BY m.created_at DESC, m.rowid DESC
      LIMIT 1
    `,
  })

  const findStarted = SqlSchema.findOne({
    Request: Schema.String,
    Result: Schema.Struct({ started: Schema.Number }),
    execute: (id) => sql`SELECT EXISTS (SELECT 1 FROM message WHERE thread_id = ${id}) AS started`,
  })
  const started = (id: string) =>
    findStarted(id).pipe(
      Effect.map((row) => row.started === 1),
      Effect.mapError(persistence("threads.started")),
    )

  const syncChatFolder = (thread: Thread, exists: boolean) =>
    Effect.gen(function* () {
      const project = yield* projects.get(thread.projectId)
      if (project.kind !== "chats") return
      const folder = chatFolder(project.rootPath, thread.id)
      yield* (
        exists ? fs.makeDirectory(folder, { recursive: true }) : fs.remove(folder, { recursive: true, force: true })
      ).pipe(Effect.mapError(persistence("threads.chatFolder")))
    })

  const get = (id: string) =>
    findById(id).pipe(
      Effect.mapError(persistence("threads.get")),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new NotFoundError({ entity: "thread", id })),
          onSome: Effect.succeed,
        }),
      ),
    )

  const projectAccount = (scope: AccountScope, provider: ProviderId) =>
    Effect.gen(function* () {
      if (!Schema.is(AccountProviderId)(provider)) return null
      for (const projectId of [scope.ownerProjectId ?? null, scope.projectId]) {
        if (projectId === null) continue
        const project: Project | null = yield* orNull(projects.get(projectId))
        const accountId: string | undefined = project?.defaultAccount?.[provider]
        if (accountId === undefined) continue
        if ((yield* orNull(accounts.get(accountId)))?.provider === provider) return accountId
      }
      return null
    })

  const defaultAccountFor = (scope: AccountScope, provider: ProviderId) =>
    Effect.gen(function* () {
      return (yield* projectAccount(scope, provider)) ?? (yield* settings.get).defaultAccount[provider]
    })

  const insertThread = (
    {
      worktree: worktreeInput,
      createdBy = "user",
      effort = null,
      fastMode = false,
      accessMode,
      parentId,
      raceId = null,
      accountId,
      ownerProjectId,
      projectBrief = null,
      ...input
    }: CreateThread,
    status: "draft" | "idle",
  ) =>
    Effect.gen(function* () {
      yield* projects.get(input.projectId)
      const parent = parentId === undefined ? undefined : yield* get(parentId)
      const resolvedOwnerProjectId =
        ownerProjectId !== undefined
          ? ownerProjectId
          : yield* Effect.gen(function* () {
              const creatorId = authorThreadIdOf({ createdBy })
              if (creatorId === null) return null
              const creator = yield* findById(creatorId).pipe(Effect.mapError(persistence("threads.create")))
              if (Option.isNone(creator) || creator.value.projectId === input.projectId) return null
              const creatorProject = yield* projects
                .get(creator.value.projectId)
                .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))
              return creatorProject?.kind === "bot" ? creatorProject.id : null
            })
      const worktree = worktreeInput
        ? yield* worktrees.create({ projectId: input.projectId, ...worktreeInput })
        : undefined
      const { next } = yield* nextSortIndex(input.projectId).pipe(Effect.mapError(persistence("threads.create")))
      const { defaultAccessMode } = yield* settings.get
      const now = yield* nowIso
      const thread: Thread = {
        id: newThreadId(),
        ...input,
        worktreeId: worktree?.id ?? null,
        effort,
        fastMode,
        accessMode: accessMode ?? defaultAccessMode,
        accountId:
          accountId === undefined
            ? yield* defaultAccountFor(
                { projectId: input.projectId, ownerProjectId: resolvedOwnerProjectId },
                input.provider,
              )
            : accountId,
        providerSessionId: null,
        forkedFrom: null,
        sideOf: null,
        parentId: parent === undefined ? null : (parent.parentId ?? parent.id),
        raceId,
        status,
        usageLimit: null,
        sortIndex: next,
        pinnedAt: null,
        snoozedUntil: null,
        settledAt: null,
        turnEndedAt: null,
        lastStop: null,
        queue: [],
        scheduled: [],
        ownerProjectId: resolvedOwnerProjectId,
        projectBrief,
        createdBy,
        createdAt: now,
        updatedAt: now,
      }
      const row = yield* encodeRow(thread).pipe(Effect.mapError(persistence("threads.create")))
      yield* sql`INSERT INTO thread ${sql.insert(row)}`.pipe(Effect.mapError(persistence("threads.create")))
      yield* syncChatFolder(thread, true)
      return thread
    })

  const create = (input: CreateThread) => insertThread(input, "idle")

  const drafting = Semaphore.makeUnsafe(1)

  const writeDraft = (input: DraftThread) =>
    Effect.gen(function* () {
      const existing = yield* findDraft(input.projectId).pipe(Effect.mapError(persistence("threads.draft")))
      if (Option.isNone(existing)) return yield* insertThread({ ...input, createdBy: "user" }, "draft")
      const { defaultAccessMode } = yield* settings.get
      const ownerProjectId = input.ownerProjectId ?? null
      return yield* write(existing.value, {
        id: existing.value.id,
        provider: input.provider,
        model: input.model,
        effort: input.effort ?? null,
        fastMode: input.fastMode ?? false,
        accessMode: input.accessMode ?? defaultAccessMode,
        accountId: yield* defaultAccountFor({ projectId: input.projectId, ownerProjectId }, input.provider),
        ownerProjectId,
        projectBrief: input.projectBrief ?? null,
      })
    })

  const draft = (input: DraftThread) => writeDraft(input).pipe(drafting.withPermits(1))

  const whilePlacing = <A, E, R>(id: string, effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => placing.add(id)),
      () => effect,
      () => Effect.sync(() => placing.delete(id)),
    )

  const latestActive = (projectId: string) =>
    findLatestActive(projectId).pipe(Effect.mapError(persistence("threads.latestActive")))

  const latestActiveOrDraft = (input: DraftThread) =>
    Effect.flatMap(
      latestActive(input.projectId),
      Option.match({ onNone: () => writeDraft(input), onSome: (thread) => Effect.succeed(thread) }),
    ).pipe(drafting.withPermits(1))

  const promoteDraft = (id: string) =>
    Effect.gen(function* () {
      const thread = yield* get(id)
      if (thread.status !== "draft") return thread
      const { next } = yield* nextSortIndex(thread.projectId).pipe(Effect.mapError(persistence("threads.promoteDraft")))
      const now = yield* nowIso
      yield* sql`
        UPDATE thread SET status = 'idle', sort_index = ${next}, created_at = ${now}, updated_at = ${now}
        WHERE id = ${thread.id}
      `.pipe(Effect.mapError(persistence("threads.promoteDraft")))
      return { ...thread, status: "idle" as const, sortIndex: next, createdAt: now, updatedAt: now }
    }).pipe(drafting.withPermits(1))

  const forkWorktree = (source: Thread) =>
    Effect.gen(function* () {
      if (source.worktreeId === null) return null
      const worktree = yield* worktrees.get(source.worktreeId)
      if (worktree.status === "removed") return worktree.id
      const workingTree = yield* snapshotWorkingTree(worktree.path).pipe(Effect.provideContext(gitContext))
      const forked = yield* worktrees.create({
        projectId: source.projectId,
        branch: `${worktree.branch}-fork-${randomUUID().slice(0, 5)}`,
        baseRef: worktree.baseRef,
        startPoint: worktree.branch,
        workingTree,
      })
      return forked.id
    })

  const fork = (threadId: string, messageId?: string) =>
    Effect.gen(function* () {
      const source = yield* get(threadId)
      const points = yield* findForkPoints({ threadId, messageId: messageId ?? null }).pipe(
        Effect.mapError(persistence("threads.fork")),
      )
      const found = points.find((point) => (point.forkPoint.owner?.provider ?? source.provider) === source.provider)
      if (found === undefined) return yield* new NotFoundError({ entity: "fork point", id: messageId ?? threadId })
      const { owner, ...forkedFrom } = found.forkPoint
      const { accountId } = owner ?? source
      if (accountId !== null) yield* accounts.get(accountId)
      const { next } = yield* nextSortIndex(source.projectId).pipe(Effect.mapError(persistence("threads.fork")))
      const worktreeId = yield* forkWorktree(source)
      const now = yield* nowIso
      const thread: Thread = {
        ...source,
        id: newThreadId(),
        title: `${source.title} (fork)`,
        worktreeId,
        accountId,
        providerSessionId: null,
        forkedFrom,
        sideOf: null,
        parentId: null,
        raceId: null,
        status: "idle",
        usageLimit: null,
        sortIndex: next,
        pinnedAt: null,
        snoozedUntil: null,
        settledAt: null,
        turnEndedAt: null,
        lastStop: null,
        queue: [],
        scheduled: [],
        createdBy: "user",
        createdAt: now,
        updatedAt: now,
      }
      const row = yield* encodeRow(thread).pipe(Effect.mapError(persistence("threads.fork")))
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`INSERT INTO thread ${sql.insert(row)}`
            yield* sql`
            INSERT INTO message (id, thread_id, role, parts, created_at, completed_at, usage, fork_point)
            SELECT lower(hex(randomblob(16))), ${thread.id}, role, parts, created_at, completed_at, usage, fork_point
            FROM message
            WHERE thread_id = ${threadId}
              AND (created_at, rowid) <= (SELECT created_at, rowid FROM message WHERE id = ${found.id})
            ORDER BY created_at, rowid
          `
          }),
        )
        .pipe(Effect.mapError(persistence("threads.fork")))
      yield* syncChatFolder(thread, true)
      return thread
    })

  const sidechat = (parentId: string) =>
    Effect.gen(function* () {
      const existing = yield* findSidechat(parentId).pipe(Effect.mapError(persistence("threads.sidechat")))
      if (Option.isSome(existing)) return existing.value
      const parent = yield* get(parentId)
      const now = yield* nowIso
      const thread: Thread = {
        ...parent,
        id: newThreadId(),
        accessMode: "supervised",
        providerSessionId: null,
        forkedFrom: null,
        sideOf: parent.id,
        parentId: null,
        raceId: null,
        status: "idle",
        usageLimit: null,
        pinnedAt: null,
        snoozedUntil: null,
        settledAt: null,
        turnEndedAt: null,
        lastStop: null,
        queue: [],
        scheduled: [],
        createdBy: "user",
        createdAt: now,
        updatedAt: now,
      }
      const row = yield* encodeRow(thread).pipe(Effect.mapError(persistence("threads.sidechat")))
      yield* sql`INSERT INTO thread ${sql.insert(row)} ON CONFLICT (side_of) DO NOTHING`.pipe(
        Effect.mapError(persistence("threads.sidechat")),
      )
      const created = yield* findSidechat(parentId).pipe(Effect.mapError(persistence("threads.sidechat")))
      return Option.getOrElse(created, () => thread)
    })

  const adopt = (moved: Thread) =>
    Effect.gen(function* () {
      const failed = persistence("threads.adopt")
      const isHere = (id: string | null) =>
        id === null ? Effect.succeed(false) : findById(id).pipe(Effect.map(Option.isSome), Effect.mapError(failed))
      const { next } = yield* nextSortIndex(moved.projectId).pipe(Effect.mapError(failed))
      const thread: Thread = {
        ...moved,
        accountId: null,
        providerSessionId: null,
        forkedFrom: null,
        sideOf: (yield* isHere(moved.sideOf)) ? moved.sideOf : null,
        parentId: (yield* isHere(moved.parentId)) ? moved.parentId : null,
        raceId: null,
        status: moved.status === "archived" ? "archived" : "idle",
        usageLimit: null,
        lastStop: moved.status === "idle" ? moved.lastStop : clearStop(moved.lastStop),
        sortIndex: next,
        snoozedUntil: null,
        scheduled: moved.scheduled.filter(({ failure }) => failure !== undefined),
      }
      const row = yield* encodeRow(thread).pipe(Effect.mapError(failed))
      yield* sql`INSERT INTO thread ${sql.insert(row)}`.pipe(Effect.mapError(failed))
      yield* syncChatFolder(thread, true)
      return yield* get(thread.id)
    })

  const rebaseSidechat = (id: string, parent: Thread, forkPoint: ForkPoint | null) =>
    Effect.gen(function* () {
      const current = yield* get(id)
      const next: Thread = {
        ...current,
        ...(current.provider !== parent.provider && {
          provider: parent.provider,
          model: parent.model,
          effort: parent.effort,
          fastMode: parent.fastMode,
        }),
        worktreeId: parent.worktreeId,
        accountId: forkPoint?.owner?.accountId ?? parent.accountId,
        forkedFrom: forkPoint === null ? null : { sessionId: forkPoint.sessionId, checkpoint: forkPoint.checkpoint },
        updatedAt: yield* nowIso,
      }
      yield* sql`
        UPDATE thread
        SET worktree_id = ${next.worktreeId}, provider = ${next.provider}, model = ${next.model}, effort = ${next.effort},
            fast_mode = ${next.fastMode ? 1 : 0}, account_id = ${next.accountId},
            forked_from = ${next.forkedFrom === null ? null : JSON.stringify(next.forkedFrom)}, updated_at = ${next.updatedAt}
        WHERE id = ${id}
      `.pipe(Effect.mapError(persistence("threads.rebaseSidechat")))
      return next
    })

  const update = (input: UpdateThread) =>
    input.pinned === true ? worktrees.exclusive(updateNow(input)) : updateNow(input)

  const updateNow = (input: UpdateThread) =>
    Effect.gen(function* () {
      const current = yield* get(input.id)
      const switchesAgent = input.provider !== undefined && input.provider !== current.provider
      const provider = input.provider ?? current.provider
      const accountId =
        input.accountId !== undefined
          ? input.accountId
          : switchesAgent
            ? yield* defaultAccountFor(
                {
                  projectId: current.projectId,
                  ownerProjectId: input.ownerProjectId === undefined ? current.ownerProjectId : input.ownerProjectId,
                },
                provider,
              )
            : current.accountId
      if (
        accountId !== current.accountId &&
        accountId !== null &&
        (yield* accounts.get(accountId)).provider !== provider
      ) {
        return yield* new NotFoundError({ entity: "account", id: accountId })
      }
      return yield* save(current, {
        ...input,
        accountId: accountId === current.accountId ? undefined : accountId,
        ...(switchesAgent && current.status === "limited" && { status: "idle" }),
      })
    }).pipe(
      sql.withTransaction,
      Effect.catchTag("SqlError", (error) => Effect.fail(persistence("threads.update")(error))),
      Effect.tap((thread) => PubSub.publish(written, thread)),
    )

  const encodeLastStop = (lastStop: LastStop | null | undefined) => (lastStop ? JSON.stringify(lastStop) : null)

  const askStop = (id: string, by: string, pressedAt?: number) =>
    Effect.flatMap(
      nowIso,
      (now) => sql`
      UPDATE thread
      SET last_stop = json_set(coalesce(last_stop, '{"seq":0,"reason":null,"askedBy":null}'),
        '$.askedBy', ${by},
        '$.askedAt', max(coalesce(json_extract(last_stop, '$.seq'), 0) + 1,
          coalesce(json_extract(last_stop, '$.askedAt'), 0) + 1, CAST(${pressedAt ?? Date.parse(now)} AS INTEGER)))
      WHERE id = ${id} AND status IN ('running', 'awaiting_approval')
        AND (json_extract(last_stop, '$.askedBy') IS NULL OR ${by} = 'user')
    `,
    ).pipe(Effect.asVoid, Effect.mapError(persistence("threads.askStop")))

  const liftStop = (id: string) =>
    Effect.gen(function* () {
      const now = Date.parse(yield* nowIso)
      const lifted = yield* sql`
        UPDATE thread SET last_stop = json_set(json_remove(last_stop, '$.askedAt'), '$.askedBy', NULL, '$.seq', CASE
          WHEN json_extract(last_stop, '$.reason') = 'waiting'
          THEN max(json_extract(last_stop, '$.seq') + 1, CAST(${now} AS INTEGER))
          ELSE json_extract(last_stop, '$.seq') END)
        WHERE id = ${id} AND status != 'archived' AND json_extract(last_stop, '$.askedBy') IS NOT NULL
        RETURNING id
      `
      if (lifted.length === 0) return
      const thread = yield* get(id)
      yield* events.publish({ type: "thread.updated", thread })
      yield* PubSub.publish(written, thread)
    }).pipe(
      Effect.catchTag("NotFoundError", () => Effect.void),
      Effect.mapError(persistence("threads.liftStop")),
    )

  const forgetFailures = (id: string) =>
    sql`UPDATE thread SET last_stop = json_remove(last_stop, '$.failures') WHERE id = ${id}`.pipe(
      Effect.asVoid,
      Effect.mapError(persistence("threads.forgetFailures")),
    )

  const stopBeforeStart = (id: string, by: string, pressedAt?: number) =>
    Effect.flatMap(
      nowIso,
      (now) => sql`
      UPDATE thread
      SET last_stop = json_set(coalesce(last_stop, '{"seq":0,"reason":null,"askedBy":null}'),
        '$.askedBy', ${by}, '$.askedAt', CAST(${pressedAt ?? Date.parse(now)} AS INTEGER)),
        usage_limit = iif(json_extract(usage_limit, '$.reset.autoResume'),
          json_set(usage_limit, '$.reset.autoResume', json('false')), usage_limit)
      WHERE id = ${id} AND status NOT IN ('running', 'awaiting_approval', 'archived')
        AND (coalesce(json_extract(last_stop, '$.askedBy'), '') NOT IN ('user', ${RESET}) OR ${by} = 'user')
    `,
    ).pipe(Effect.asVoid, Effect.mapError(persistence("threads.stopBeforeStart")))

  const resetInterrupted = Effect.gen(function* () {
    const now = Date.parse(yield* nowIso)
    yield* sql`
      UPDATE thread
      SET status = iif(json_extract(last_stop, '$.askedBy') IS NULL, 'interrupted', 'idle'), snoozed_until = NULL,
          last_stop = json_patch(json_object(
            'seq', max(coalesce(json_extract(last_stop, '$.seq'), 0) + 1,
              coalesce(json_extract(last_stop, '$.askedAt'), 0), CAST(${now} AS INTEGER)),
            'reason', iif(json_extract(last_stop, '$.askedBy') IS NULL, 'interrupted', 'stopped'),
            'askedBy', json_extract(last_stop, '$.askedBy'),
            'failures', coalesce(json_extract(last_stop, '$.failures'), 0) + (json_extract(last_stop, '$.askedBy') IS NULL)
          ), json_object('askedAt', json_extract(last_stop, '$.askedAt')))
      WHERE status IN ('running', 'awaiting_approval')
    `
  }).pipe(Effect.mapError(persistence("threads.resetInterrupted")))

  const write = (current: Thread, input: UpdateThread) =>
    save(current, input).pipe(Effect.tap((thread) => PubSub.publish(written, thread)))

  const save = (current: Thread, input: UpdateThread) =>
    Effect.gen(function* () {
      const now = yield* nowIso
      const arranges = onlyArranges(input)
      const settling = input.settled === true
      const reopening = input.settled === false
      const lastStop = nextStop(
        current,
        { status: input.status ?? current.status, stop: input.stop, startsItself: input.startsItself },
        Date.parse(now),
      )
      const status = input.status ?? current.status
      const next: Thread = {
        ...current,
        title: input.title ?? current.title,
        provider: input.provider ?? current.provider,
        accountId: input.accountId === undefined ? current.accountId : input.accountId,
        model: input.model ?? current.model,
        effort: input.effort === undefined ? current.effort : input.effort,
        fastMode: input.fastMode ?? current.fastMode,
        accessMode: input.accessMode ?? current.accessMode,
        status: status === "interrupted" && lastStop?.reason === "stopped" ? "idle" : status,
        usageLimit:
          input.status !== undefined && input.status !== "limited"
            ? null
            : input.usageLimit === undefined
              ? current.usageLimit
              : input.usageLimit,
        sortIndex: input.sortIndex ?? current.sortIndex,
        pinnedAt: settling
          ? null
          : input.pinned === undefined
            ? current.pinnedAt
            : input.pinned
              ? (current.pinnedAt ?? now)
              : null,
        snoozedUntil: settling
          ? null
          : input.snoozedUntil !== undefined
            ? input.snoozedUntil
            : arranges
              ? current.snoozedUntil
              : null,
        settledAt: settling
          ? now
          : reopening ||
              input.pinned === true ||
              (input.status !== undefined && startsWork(current.status, input.status))
            ? null
            : current.settledAt,
        providerSessionId:
          input.provider !== undefined && input.provider !== current.provider
            ? null
            : input.providerSessionId === undefined
              ? current.providerSessionId
              : input.providerSessionId,
        forkedFrom:
          input.providerSessionId !== undefined || (input.provider ?? current.provider) !== current.provider
            ? null
            : current.forkedFrom,
        queue: input.queue ?? current.queue,
        scheduled: input.scheduled ?? current.scheduled,
        ownerProjectId: input.ownerProjectId === undefined ? (current.ownerProjectId ?? null) : input.ownerProjectId,
        projectBrief:
          input.projectBrief !== undefined
            ? input.projectBrief
            : input.ownerProjectId !== undefined
              ? null
              : (current.projectBrief ?? null),
        lastStop,
        updatedAt: arranges && !reopening ? current.updatedAt : now,
      }
      const from = stateOf(current)
      const to = stateOf(next)
      if (from !== to && !transitions[from].includes(to))
        yield* Effect.logWarning("a thread changed state outside the lifecycle", { id: next.id, from, to })
      yield* sql`
        UPDATE thread
        SET title = ${next.title}, provider = ${next.provider}, account_id = ${next.accountId}, model = ${next.model},
            effort = ${next.effort}, fast_mode = ${next.fastMode ? 1 : 0},
            access_mode = ${next.accessMode}, status = ${next.status},
            sort_index = ${next.sortIndex}, pinned_at = ${next.pinnedAt}, snoozed_until = ${next.snoozedUntil}, settled_at = ${next.settledAt},
            provider_session_id = ${next.providerSessionId},
            forked_from = ${next.forkedFrom === null ? null : JSON.stringify(next.forkedFrom)},
            updated_at = ${next.updatedAt}, usage_limit = ${next.usageLimit === null ? null : JSON.stringify(next.usageLimit)},
            queue = ${JSON.stringify(next.queue)}, scheduled = ${JSON.stringify(next.scheduled)},
            owner_project_id = ${next.ownerProjectId ?? null}, last_stop = ${encodeLastStop(next.lastStop)},
            project_brief = ${(next.projectBrief ?? null) === null ? null : JSON.stringify(next.projectBrief)}
        WHERE id = ${next.id}
      `.pipe(Effect.mapError(persistence("threads.update")))
      if (startsWork(current.status, next.status) || reopening) {
        yield* sql`UPDATE thread SET work_started_at = ${now} WHERE id = ${next.id}`.pipe(
          Effect.mapError(persistence("threads.update")),
        )
      }
      return next
    })

  const resolvePullRequest = (projectId: string, selector: string) =>
    Effect.gen(function* () {
      const { rootPath } = yield* projects.get(projectId)
      const head = yield* github.pullRequestHead(rootPath, selector)
      const origin = yield* github.repository(rootPath)
      const target = parseGitHubRepository(head.url)
      if (
        origin &&
        target &&
        `${origin.owner}/${origin.name}`.toLowerCase() !== `${target.owner}/${target.name}`.toLowerCase()
      ) {
        return yield* new PullRequestElsewhereError({ url: head.url, repository: `${origin.owner}/${origin.name}` })
      }
      return head
    })

  const moveInto = (thread: Thread, worktree: Worktree | null) =>
    Effect.gen(function* () {
      if (worktree === null) return thread
      const updatedAt = yield* nowIso
      yield* sql`UPDATE thread SET worktree_id = ${worktree.id}, updated_at = ${updatedAt} WHERE id = ${thread.id}`.pipe(
        Effect.mapError(persistence("threads.moveInto")),
      )
      return { ...thread, worktreeId: worktree.id, updatedAt }
    })

  const checkoutRoot = (thread: Thread, target: CheckoutTarget) =>
    Effect.gen(function* () {
      if (target._tag === "pullRequest") {
        const head = yield* resolvePullRequest(thread.projectId, target.selector)
        const existing = yield* worktrees.checkoutPullRequest(thread.projectId, head, thread.id)
        return { thread: yield* moveInto(thread, existing), pullRequestUrl: head.url }
      }
      const ref = target.ref.trim()
      if (ref !== "" && ref !== (yield* worktrees.currentBranch(thread.projectId))) {
        const existing = yield* worktrees.checkout(thread.projectId, ref, thread.id)
        return { thread: yield* moveInto(thread, existing), pullRequestUrl: null }
      }
      return { thread, pullRequestUrl: null }
    })

  const pullRequestWorktree = (projectId: string, selector: string) =>
    Effect.gen(function* () {
      const head = yield* resolvePullRequest(projectId, selector)
      return { worktree: yield* worktrees.createFromPullRequest(projectId, head), pullRequestUrl: head.url }
    })

  const attachWorktree = (thread: Thread, target: CheckoutTarget) =>
    Effect.gen(function* () {
      const { worktree, pullRequestUrl } =
        target._tag === "pullRequest"
          ? yield* pullRequestWorktree(thread.projectId, target.selector)
          : {
              worktree: yield* worktrees.create({
                projectId: thread.projectId,
                branch: placeholderBranch(thread),
                baseRef: target.ref.trim() || (yield* worktrees.currentBranch(thread.projectId)),
              }),
              pullRequestUrl: null,
            }
      return { thread: yield* moveInto(thread, worktree), pullRequestUrl }
    })

  const prepareWorkspace = (id: string, { mode, target }: WorkspaceChoice) =>
    Effect.gen(function* () {
      const thread = yield* get(id)
      if (thread.worktreeId !== null || (yield* started(id))) return yield* new ThreadStartedError({ id })
      return yield* mode === "local" ? checkoutRoot(thread, target) : attachWorktree(thread, target)
    })

  const listFiles = (id: string) =>
    Effect.gen(function* () {
      const { cwd } = yield* activeWorkspace(id)
      return yield* git.run(cwd, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).pipe(
        Effect.map((output) =>
          output
            .split("\0")
            .filter((path) => path !== "")
            .slice(0, MAX_LISTED_FILES),
        ),
        Effect.catch(() => Effect.promise(() => folderFiles(cwd, MAX_LISTED_FILES))),
      )
    })

  const changes = (id: string, scope: ChangesScope) =>
    Effect.gen(function* () {
      if (scope === "worktree") {
        const { worktreeId } = yield* get(id)
        return worktreeId === null ? null : yield* worktrees.changes(worktreeId)
      }
      const turn = yield* lastTurn(yield* get(id))
      return turn === null ? null : yield* turnChanges(turn)
    })

  const lastTurn = (thread: Thread) =>
    Effect.gen(function* () {
      const { turnBaseTree: base, turnEndTree: end } = yield* findTurnTrees(thread.id).pipe(
        Effect.mapError(persistence("threads.lastTurn")),
      )
      if (base === null || (end === null && !isThreadBusy(thread.status))) return null
      const { cwd } = yield* activeWorkspace(thread.id)
      return { base, end, cwd }
    })

  const turnChanges = ({ base, end, cwd }: { base: string; end: string | null; cwd: string }) =>
    (end === null ? diffWorkingTree(cwd, Effect.succeed(base)) : diffTrees(cwd, base, end)).pipe(
      Effect.provideContext(gitContext),
    )

  const undoTurn = (id: string) =>
    Effect.gen(function* () {
      const thread = yield* get(id)
      if (isThreadBusy(thread.status)) return yield* new ThreadBusyError({ id })
      const turn = yield* lastTurn(thread)
      if (turn === null || turn.end === null) return { undone: [], kept: [] }
      const { base, end, cwd } = turn
      const [{ files }, changedSinceTurn] = yield* Effect.all(
        [
          diffTrees(cwd, base, end),
          snapshotWorkingTree(cwd).pipe(Effect.flatMap((current) => changedPaths(cwd, end, current))),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.provideContext(gitContext))
      const changedSince = new Set(changedSinceTurn)
      const undone = files.filter((file) => !changedSince.has(file.path))
      const root = (yield* git.run(cwd, ["rev-parse", "--show-toplevel"])).trim()
      yield* Effect.forEach(
        undone.filter((file) => file.status === "added"),
        (file) => fs.remove(join(root, file.path), { force: true }),
        { discard: true },
      )
      const restored = undone.filter((file) => file.status !== "added").map((file) => file.path)
      if (restored.length > 0) {
        yield* git.run(root, ["restore", `--source=${base}`, "--worktree", "--", ...restored], {
          env: { GIT_LITERAL_PATHSPECS: "1" },
        })
      }
      yield* recordTurnBase({ threadId: id, tree: null })
      return {
        undone: undone.map((file) => file.path),
        kept: files.filter((file) => changedSince.has(file.path)).map((file) => file.path),
      }
    })

  const rewind: typeof Threads.Service.rewind = ({ threadId, messageId, files }) =>
    Effect.gen(function* () {
      const thread = yield* get(threadId)
      if (isThreadBusy(thread.status)) return yield* new ThreadBusyError({ id: threadId })
      const targetOption = yield* findUserMessage({ threadId, messageId }).pipe(
        Effect.mapError(persistence("threads.rewind")),
      )
      if (Option.isNone(targetOption)) return yield* new NotFoundError({ entity: "message", id: messageId })
      const target = targetOption.value
      const restoredPrompt = target.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n")

      let restoredFiles: ReadonlyArray<string> = []
      if (files === "restore") {
        const checkpoint = yield* findCheckpoint(messageId).pipe(Effect.mapError(persistence("threads.rewind")))
        if (Option.isNone(checkpoint)) return yield* new NotFoundError({ entity: "checkpoint", id: messageId })
        const { cwd } = yield* activeWorkspace(threadId)
        const exists = yield* hasTreeObject(cwd, checkpoint.value.baseTree).pipe(Effect.provideContext(gitContext))
        if (!exists) return yield* new CheckpointExpiredError({ messageId })
        restoredFiles = yield* restoreWorkingTree(cwd, checkpoint.value.baseTree).pipe(
          Effect.provideContext(gitContext),
        )
      }

      const priorPoints = yield* findForkPointsBefore({
        threadId,
        createdAt: target.createdAt,
        rowid: target.rowid,
      }).pipe(Effect.mapError(persistence("threads.rewind")))
      const matched = priorPoints.find(
        (point) => (point.forkPoint.owner?.provider ?? thread.provider) === thread.provider,
      )
      let forkedFrom: Thread["forkedFrom"] = null
      let accountId = thread.accountId
      if (matched !== undefined) {
        const { owner, ...point } = matched.forkPoint
        const ownerAccount = owner?.accountId ?? thread.accountId
        const accountValid =
          ownerAccount === null
            ? true
            : yield* accounts.get(ownerAccount).pipe(
                Effect.as(true),
                Effect.catchTag("NotFoundError", () => Effect.succeed(false)),
              )
        if (accountValid) {
          forkedFrom = point
          accountId = ownerAccount
        }
      }

      const now = yield* nowIso
      const result = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const toRemove = yield* findMessagesFrom({
              threadId,
              createdAt: target.createdAt,
              rowid: target.rowid,
            })
            const priorCheckpoint = yield* findLatestCheckpointBefore({
              threadId,
              createdAt: target.createdAt,
              rowid: target.rowid,
            })
            yield* sql`
              DELETE FROM message
              WHERE thread_id = ${threadId}
                AND (created_at > ${target.createdAt} OR (created_at = ${target.createdAt} AND rowid >= ${target.rowid}))
            `
            const nextBaseTree = Option.isSome(priorCheckpoint) ? priorCheckpoint.value.baseTree : null
            const nextEndTree = Option.isSome(priorCheckpoint) ? priorCheckpoint.value.endTree : null
            const [lastReply] = yield* sql<{ readonly completedAt: string | null }>`
              SELECT MAX(completed_at) AS completed_at FROM message
              WHERE thread_id = ${threadId} AND role = 'assistant'
            `
            const nextThread: Thread = {
              ...thread,
              providerSessionId: null,
              forkedFrom,
              accountId,
              status: "idle",
              usageLimit: null,
              turnEndedAt: lastReply?.completedAt ?? null,
              lastStop: clearStop(thread.lastStop),
              updatedAt: now,
            }
            const encoded = yield* encodeRow(nextThread)
            yield* sql`
              UPDATE thread
              SET provider_session_id = ${encoded.providerSessionId},
                  forked_from = ${encoded.forkedFrom},
                  account_id = ${encoded.accountId},
                  status = ${encoded.status},
                  usage_limit = ${encoded.usageLimit},
                  last_stop = ${encoded.lastStop ?? null},
                  turn_base_tree = ${nextBaseTree},
                  turn_end_tree = ${nextEndTree},
                  turn_ended_at = ${encoded.turnEndedAt},
                  updated_at = ${encoded.updatedAt}
              WHERE id = ${threadId}
            `
            return {
              thread: nextThread,
              restoredPrompt,
              restoredFiles,
              removedMessageIds: toRemove.map((row) => row.id),
            }
          }),
        )
        .pipe(Effect.mapError(persistence("threads.rewind")))
      yield* PubSub.publish(written, result.thread)
      return result
    })

  const archiveConversation = (thread: Thread, now: string) =>
    Effect.gen(function* () {
      const archived: Thread = {
        ...thread,
        id: newThreadId(),
        createdBy: "user",
        ownerProjectId: null,
        parentId: null,
        raceId: null,
        status: "archived",
        lastStop: null,
        usageLimit: null,
        pinnedAt: null,
        snoozedUntil: null,
        queue: [],
        scheduled: [],
        updatedAt: now,
      }
      yield* sql`INSERT INTO thread ${sql.insert(yield* encodeRow(archived))}`
      yield* sql`UPDATE message SET thread_id = ${archived.id} WHERE thread_id = ${thread.id}`
      yield* sql`DELETE FROM turn_checkpoint WHERE thread_id = ${thread.id}`
      yield* sql`UPDATE thread SET side_of = ${archived.id} WHERE side_of = ${thread.id}`
      return archived
    })

  const reset: typeof Threads.Service.reset = (id) =>
    Effect.gen(function* () {
      const now = yield* nowIso
      const result = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const thread = yield* get(id)
            if (isThreadBusy(thread.status)) return yield* new ThreadBusyError({ id })
            const [first] = yield* sql<{ readonly id: string }>`
              SELECT id FROM message WHERE thread_id = ${id} ORDER BY created_at, rowid LIMIT 1
            `
            const isEmpty = first === undefined && (thread.status === "draft" || Option.isNone(yield* findSidechat(id)))
            const archived = isEmpty ? null : yield* archiveConversation(thread, now)
            const next: Thread = {
              ...thread,
              providerSessionId: null,
              forkedFrom: null,
              status: thread.status === "draft" ? "draft" : "idle",
              lastStop: resetStop(thread.lastStop),
              settledAt: null,
              usageLimit: null,
              turnEndedAt: null,
              queue: [],
              scheduled: [],
              updatedAt: now,
            }
            yield* sql`
              UPDATE thread
              SET provider_session_id = NULL, forked_from = NULL, status = ${next.status}, usage_limit = NULL,
                  turn_base_tree = NULL, turn_end_tree = NULL, turn_ended_at = NULL, settled_at = NULL,
                  work_started_at = CASE WHEN work_started_at IS NULL THEN NULL ELSE ${now} END,
                  queue = '[]', scheduled = '[]', updated_at = ${now}, last_stop = ${encodeLastStop(next.lastStop)}
              WHERE id = ${id}
            `
            const sidechat = archived === null ? null : Option.getOrNull(yield* findSidechat(archived.id))
            return { thread: next, archived, sidechat, firstMessageId: first?.id ?? null }
          }),
        )
        .pipe(
          Effect.catchTags({
            SqlError: (error) => Effect.fail(persistence("threads.reset")(error)),
            SchemaError: (error) => Effect.fail(persistence("threads.reset")(error)),
          }),
        )
      yield* PubSub.publish(written, result.thread)
      return result
    })

  const captureWorkingTree = (cwd: string) =>
    snapshotWorkingTree(cwd).pipe(
      Effect.provideContext(gitContext),
      Effect.orElseSucceed(() => null),
    )

  const recordTurnBase: typeof Threads.Service.recordTurnBase = ({ threadId, tree }) =>
    sql`UPDATE thread SET turn_base_tree = ${tree}, turn_end_tree = NULL WHERE id = ${threadId}`.pipe(
      Effect.mapError(persistence("threads.recordTurnBase")),
      Effect.asVoid,
    )

  const recordTurnCheckpoint: typeof Threads.Service.recordTurnCheckpoint = ({ threadId, messageId, baseTree }) =>
    Effect.gen(function* () {
      const now = yield* nowIso
      yield* sql`
        INSERT OR REPLACE INTO turn_checkpoint (message_id, thread_id, base_tree, end_tree, created_at)
        VALUES (${messageId}, ${threadId}, ${baseTree}, NULL, ${now})
      `
    }).pipe(Effect.mapError(persistence("threads.recordTurnCheckpoint")), Effect.asVoid)

  const recordTurnEnd: typeof Threads.Service.recordTurnEnd = ({ threadId, tree, messageId }) =>
    Effect.gen(function* () {
      const now = yield* nowIso
      yield* sql`UPDATE thread SET turn_end_tree = ${tree}, turn_ended_at = ${now} WHERE id = ${threadId}`
      if (messageId !== undefined && tree !== null) {
        yield* sql`UPDATE turn_checkpoint SET end_tree = ${tree} WHERE message_id = ${messageId}`
      }
    }).pipe(Effect.mapError(persistence("threads.recordTurnEnd")), Effect.asVoid)

  const detachChildren = (parentId: string) =>
    Effect.gen(function* () {
      const detached = yield* detachChildRows(parentId).pipe(Effect.mapError(persistence("threads.archive")))
      yield* Effect.forEach(detached, (thread) => events.publish({ type: "thread.updated", thread }), {
        discard: true,
      })
    })

  const removeOwnWorktree = (thread: Thread) =>
    thread.worktreeId ? worktrees.remove(thread.worktreeId, "ifMerged", thread.id) : Effect.void

  const removeWorktreeIfSet = (thread: Thread, { discardChanges = false }: ArchiveOptions = {}) =>
    Effect.gen(function* () {
      if (!(yield* settings.get).archive.removeWorktree || !thread.worktreeId) return
      yield* worktrees
        .removeWhileExclusive(thread.worktreeId, "ifMerged", thread.id, {
          keepChanges: !discardChanges,
          restorable: true,
        })
        .pipe(
          Effect.catchIf(
            (error) => error._tag === "WorktreeBusyError" && error.reason === "shared",
            () => Effect.void,
          ),
        )
    })

  const archiveIf = <E>(
    id: string,
    stillDue: (thread: Thread) => Effect.Effect<boolean, E>,
    options?: ArchiveOptions,
  ) =>
    worktrees.exclusive(
      Effect.gen(function* () {
        const thread = yield* get(id)
        if (isThreadBusy(thread.status)) return yield* new ThreadBusyError({ id })
        if (!(yield* stillDue(thread))) return Option.none<Thread>()
        yield* removeWorktreeIfSet(thread, options)
        yield* terminals.closeThread(id)
        yield* sql`
          UPDATE thread SET status = 'archived', usage_limit = NULL, updated_at = ${yield* nowIso},
            last_stop = json_set(iif(json_extract(last_stop, '$.reason') = 'finished', json_remove(last_stop, '$.failures'), last_stop), '$.reason', NULL)
          WHERE id = ${id}
        `.pipe(Effect.mapError(persistence("threads.archive")))
        yield* detachChildren(id)
        yield* syncChatFolder(thread, false)
        yield* scratch.remove(id)
        yield* secrets.clearUnder(threadSecretPrefix(id))
        const archived = yield* get(id)
        yield* PubSub.publish(written, archived)
        return Option.some(archived)
      }),
    )

  const isBotChat = (thread: Thread) =>
    thread.sideOf === null
      ? Effect.map(projects.get(thread.projectId), ({ kind }) => kind === "bot")
      : Effect.succeed(false)

  const archiveBotChat = (id: string, options?: ArchiveOptions) =>
    archiveIf(
      id,
      ({ queue, scheduled }) =>
        queue.length + scheduled.length > 0 ? new BotChatPendingError({ id }) : Effect.succeed(true),
      options,
    ).pipe(Effect.map(Option.getOrThrow))

  const archiveOtherBotChats = (thread: Thread) =>
    findOtherBotChats(thread).pipe(
      Effect.mapError(persistence("threads.archive")),
      Effect.flatMap(
        Effect.forEach(
          ({ id }) =>
            archiveBotChat(id).pipe(
              Effect.flatMap((archived) => events.publish({ type: "thread.updated", thread: archived })),
            ),
          { discard: true },
        ),
      ),
    )

  const carrySecretsFromOtherBotChats = (thread: Thread) =>
    Effect.gen(function* () {
      const target = threadSecretPrefix(thread.id)
      for (const other of yield* findOtherBotChats(thread).pipe(Effect.mapError(persistence("threads.unarchive")))) {
        const source = threadSecretPrefix(other.id)
        for (const name of yield* secrets.namesUnder(source)) {
          const value = yield* secrets.get(`${source}${name}`)
          if (Option.isSome(value)) yield* secrets.set(`${target}${name}`, value.value)
        }
      }
    })

  const carryPinFromCurrentBotChat = (thread: Thread) =>
    sql`
      UPDATE thread
      SET pinned_at = (
        SELECT pinned_at FROM thread
        WHERE project_id = ${thread.projectId} AND id != ${thread.id} AND side_of IS NULL AND status != 'archived'
        ORDER BY status = 'draft', created_at DESC LIMIT 1
      )
      WHERE id = ${thread.id} AND EXISTS (
        SELECT 1 FROM thread
        WHERE project_id = ${thread.projectId} AND id != ${thread.id} AND side_of IS NULL AND status != 'archived'
      )
    `.pipe(Effect.asVoid, Effect.mapError(persistence("threads.unarchive")))

  const discardBotDraft = (projectId: string) =>
    findDraft(projectId).pipe(
      Effect.mapError(persistence("threads.unarchive")),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: ({ id }) => remove(id).pipe(Effect.andThen(events.publish({ type: "thread.removed", id }))),
        }),
      ),
    )

  const archive = (id: string, options?: ArchiveOptions) =>
    Effect.gen(function* () {
      const thread = yield* get(id)
      if (!(yield* isBotChat(thread))) {
        return yield* archiveIf(id, () => Effect.succeed(true), options).pipe(Effect.map(Option.getOrThrow))
      }
      yield* archiveOtherBotChats(thread)
      return yield* archiveBotChat(id, options)
    })

  const restoreWorktree = (worktreeId: string) =>
    worktrees.restore(worktreeId).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("could not restore an archived thread's worktree", error)
          yield* sql`UPDATE worktree SET archived_head = NULL WHERE id = ${worktreeId}`
          const { branch } = yield* worktrees.get(worktreeId)
          yield* events.publish({ type: "worktree.setupNotice", id: worktreeId, branch, notice: "restoreFailed" })
        }),
      ),
      Effect.ignore,
    )

  const unarchive = (id: string) =>
    Effect.gen(function* () {
      const thread = yield* get(id)
      if (thread.status === "archived" && (yield* isBotChat(thread))) {
        yield* carrySecretsFromOtherBotChats(thread)
        yield* carryPinFromCurrentBotChat(thread)
        yield* archiveOtherBotChats(thread)
        yield* discardBotDraft(thread.projectId)
      }
      if (thread.status === "archived" && thread.worktreeId !== null) yield* restoreWorktree(thread.worktreeId)
      yield* syncChatFolder(thread, true)
      const now = yield* nowIso
      yield* sql`
        UPDATE thread
        SET status = 'idle', usage_limit = NULL, snoozed_until = NULL, settled_at = NULL,
            work_started_at = ${now}, updated_at = ${now}
        WHERE id = ${id} AND status = 'archived'
      `.pipe(Effect.mapError(persistence("threads.unarchive")))
      const reopened = yield* get(id)
      yield* PubSub.publish(written, reopened)
      return reopened
    })

  const settle = (id: string) =>
    Effect.gen(function* () {
      const thread = yield* get(id)
      if (isThreadBusy(thread.status)) return yield* new ThreadBusyError({ id })
      if (thread.status === "archived") return thread
      return yield* write(thread, { id, settled: true })
    })

  const settleIf = (id: string, stillDue: (thread: Thread) => boolean) =>
    worktrees.exclusive(
      Effect.gen(function* () {
        const thread = yield* get(id)
        if (!stillDue(thread)) return Option.none<Thread>()
        return Option.some(yield* write(thread, { id, settled: true }))
      }),
    )

  const settleMerged = <E>(
    id: string,
    stillDue: (thread: Thread, workStartedAt: string | null) => Effect.Effect<boolean, E>,
  ) =>
    worktrees.exclusive(
      Effect.gen(function* () {
        const isDue = Effect.gen(function* () {
          const thread = yield* get(id)
          return (yield* stillDue(thread, yield* workStartedAt(id))) ? Option.some(thread) : Option.none()
        })
        const before = yield* isDue
        if (Option.isNone(before)) return Option.none<Thread>()
        yield* removeWorktreeIfSet(before.value)
        const after = yield* isDue
        if (Option.isNone(after)) return Option.none<Thread>()
        return Option.some(yield* write(after.value, { id, settled: true }))
      }),
    )

  const unsettle = (id: string) =>
    worktrees.exclusive(
      Effect.gen(function* () {
        return yield* write(yield* get(id), { id, settled: false })
      }),
    )

  const workStartedAt = (id: string) =>
    sql<{ readonly startedAt: string | null }>`SELECT work_started_at AS startedAt FROM thread WHERE id = ${id}`.pipe(
      Effect.map((rows) => rows[0]?.startedAt ?? null),
      Effect.mapError(persistence("threads.workStartedAt")),
    )

  const remove = (id: string, options?: { readonly removeWorktree?: boolean | undefined }) =>
    Effect.gen(function* () {
      const thread = yield* get(id)
      if (options?.removeWorktree) yield* removeOwnWorktree(thread)
      yield* sql`DELETE FROM thread WHERE id = ${id}`.pipe(Effect.mapError(persistence("threads.delete")))
      yield* syncChatFolder(thread, false)
      yield* scratch.remove(id)
      yield* secrets.clearUnder(threadSecretPrefix(id))
    })

  const setRaceId = (id: string, raceId: string | null) =>
    Effect.gen(function* () {
      const current = yield* get(id)
      const now = yield* nowIso
      yield* sql`UPDATE thread SET race_id = ${raceId}, updated_at = ${now} WHERE id = ${id}`.pipe(
        Effect.mapError(persistence("threads.setRaceId")),
      )
      const next: Thread = { ...current, raceId, updatedAt: now }
      yield* PubSub.publish(written, next)
      return next
    })

  return Threads.of({
    list: findAll(undefined).pipe(Effect.mapError(persistence("threads.list"))),
    sidechats: findSidechats(undefined).pipe(Effect.mapError(persistence("threads.sidechats"))),
    listByRace: (raceId) => findByRace(raceId).pipe(Effect.mapError(persistence("threads.listByRace"))),
    setRaceId,
    onAccount: (accountId) => findOnAccount(accountId).pipe(Effect.mapError(persistence("threads.onAccount"))),
    projectAccount,
    get,
    create,
    update,
    askStop,
    stopBeforeStart,
    liftStop,
    forgetFailures,
    writes: Effect.map(PubSub.subscribe(written), Stream.fromSubscription),
    fork,
    adopt,
    sidechat,
    sidechatOf: (parentId: string) => findSidechat(parentId).pipe(Effect.mapError(persistence("threads.sidechatOf"))),
    rebaseSidechat,
    started,
    draft,
    whilePlacing,
    latestActive,
    latestActiveOrDraft,
    promoteDraft,
    prepareWorkspace,
    listFiles,
    changes,
    undoTurn,
    rewind,
    reset,
    captureWorkingTree,
    recordTurnBase,
    recordTurnCheckpoint,
    recordTurnEnd,
    archive,
    archiveIf,
    unarchive,
    settle,
    settleIf,
    settleMerged,
    unsettle,
    workStartedAt,
    remove,
    resetInterrupted,
  })
})

export const layer = Layer.effect(Threads, make)

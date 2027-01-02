import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { extname, isAbsolute, join, resolve, sep } from "node:path"
import { Cache, Context, Deferred, Duration, Effect, Exit, FileSystem, Layer, Option, Schema } from "effect"
import type { PlatformError } from "effect/PlatformError"
import { SqlClient, SqlError, SqlSchema } from "effect/sql"
import {
  BotName,
  Project,
  ProjectAccounts,
  type ProjectAccountsPatch,
  ProjectAction,
  type ProjectKind,
  patchProjectAccounts,
  ProjectPlacement,
  ProjectThreadModel,
  type RepoConfig,
} from "../../shared/domain.ts"
import { readRepoConfig } from "./projectConfig.ts"
import { type GitHubRepository, parseGitHubRepository, type RepositoryVisibility } from "../../shared/github.ts"
import { PEER_MESSAGE_LIMIT } from "../../shared/peerMessage.ts"
import { nowIso } from "./clock.ts"
import {
  BotNameInvalidError,
  NotFoundError,
  type PersistenceError,
  ProjectCloneCancelledError,
  ProjectFolderNotEmptyError,
  ProjectOriginTakenError,
  ProjectPathTakenError,
  ProjectInWslError,
  ProjectRootDeniedError,
  ProjectRootInvalidError,
  persistence,
} from "./errors.ts"
import { type CommandError, Git, LONG_TIMEOUT } from "./Git.ts"
import { Events } from "./Events.ts"
import { GitHub, type GitHubError } from "./GitHub.ts"

interface CreateProject {
  readonly name: string
  readonly rootPath: string
  readonly setupScript: string | null
}

interface CreateFolderProject extends CreateProject {
  readonly createRepository?: RepositoryVisibility | undefined
}

interface CloneProject extends CreateProject {
  readonly cloneId: string
  readonly repository: GitHubRepository
}

interface UpdateProject {
  readonly id: string
  readonly name?: string | undefined
  readonly rootPath?: string | undefined
  readonly setupScript?: string | null | undefined
  readonly linearReview?: boolean | undefined
  readonly actions?: ReadonlyArray<ProjectAction> | undefined
  readonly folderIds?: ReadonlyArray<string> | undefined
  readonly seenFolderIds?: ReadonlyArray<string> | undefined
  readonly peerMessages?: boolean | undefined
  readonly placement?: ProjectPlacement | null | undefined
  readonly threadModel?: ProjectThreadModel | null | undefined
  readonly defaultAccount?: ProjectAccountsPatch | undefined
  readonly archived?: boolean | undefined
  readonly icon?: string | null | undefined
}

type RootError = ProjectRootInvalidError | ProjectRootDeniedError

type WriteError = PersistenceError | ProjectPathTakenError | RootError | ProjectInWslError

const NO_REPOSITORY_TTL = "1 minute"

export class Projects extends Context.Service<
  Projects,
  {
    readonly list: Effect.Effect<ReadonlyArray<Project>, PersistenceError>
    readonly listWithRepositories: Effect.Effect<ReadonlyArray<Project>, PersistenceError>
    readonly get: (id: string) => Effect.Effect<Project, PersistenceError | NotFoundError>
    readonly create: (
      input: CreateFolderProject,
    ) => Effect.Effect<Project, WriteError | CommandError | GitHubError | ProjectOriginTakenError>
    readonly clone: (
      input: CloneProject,
    ) => Effect.Effect<Project, WriteError | ProjectFolderNotEmptyError | ProjectCloneCancelledError | CommandError>
    readonly cancelClone: (cloneId: string) => Effect.Effect<void>
    readonly update: (input: UpdateProject) => Effect.Effect<Project, WriteError | NotFoundError | BotNameInvalidError>
    readonly remove: (id: string) => Effect.Effect<void, PersistenceError>
    readonly ensureChats: (rootPath: string) => Effect.Effect<Project, PersistenceError | RootError>
    readonly insertBot: (input: {
      readonly name: string
      readonly rootPath: string
      readonly folderIds: ReadonlyArray<string>
      readonly placement?: ProjectPlacement | null | undefined
      readonly icon?: string | null | undefined
    }) => Effect.Effect<Project, WriteError>
    readonly exchangeMessages: (senderId: string, receiverId: string) => Effect.Effect<boolean, PersistenceError>
    readonly countPeerMessage: (senderId: string, receiverId: string) => Effect.Effect<boolean, PersistenceError>
    readonly uncountPeerMessage: (senderId: string, receiverId: string) => Effect.Effect<void, PersistenceError>
    readonly resetPeerCount: (id: string) => Effect.Effect<void, PersistenceError>
    readonly icon: (id: string) => Effect.Effect<string | null, PersistenceError | NotFoundError>
    readonly repoConfig: (id: string) => Effect.Effect<RepoConfig | null, PersistenceError | NotFoundError>
  }
>()("hinacode/Projects") {}

const HOME_PREFIX = sep === "\\" ? /^~(?=$|[\\/])/ : /^~(?=$|\/)/

const WSL_SHARE = /^\\\\wsl(?:\.localhost|\$)\\/i

const resolveRoot = (rootPath: string) => {
  const expanded = rootPath.trim().replace(HOME_PREFIX, homedir())
  if (WSL_SHARE.test(expanded)) return Effect.fail(new ProjectInWslError({ rootPath }))
  return isAbsolute(expanded)
    ? Effect.succeed(resolve(expanded))
    : Effect.fail(new ProjectRootInvalidError({ rootPath }))
}

const rootError =
  (rootPath: string) =>
  ({ reason }: PlatformError): RootError =>
    reason._tag === "PermissionDenied"
      ? new ProjectRootDeniedError({ rootPath })
      : new ProjectRootInvalidError({ rootPath })

const succeeds = <E>(effect: Effect.Effect<unknown, E>) =>
  effect.pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  )

const mapWriteError = (operation: string, rootPath: string) => (cause: unknown) =>
  SqlError.isSqlError(cause) && cause.reason._tag === "UniqueViolation"
    ? new ProjectPathTakenError({ rootPath })
    : persistence(operation)(cause)

const ICON_TYPES: Record<string, string> = { ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" }
const ICON_NAMES = ["favicon.svg", "favicon.png", "favicon.ico", "icon.svg", "icon.png"]
const ICON_DIRS = ["", "public", "static", "app", "src/app", "assets", "apps/web/public", "apps/web/app"]
const ICON_PATHS = ICON_DIRS.flatMap((dir) => ICON_NAMES.map((name) => join(dir, name)))
const ICON_LIMIT_BYTES = 100 * 1024

const ProjectRow = Schema.Struct({
  ...Project.fields,
  linearReview: Schema.BooleanFromBit,
  peerMessages: Schema.BooleanFromBit,
  placement: Schema.NullOr(ProjectPlacement),
  threadModel: Schema.NullOr(Schema.fromJsonString(ProjectThreadModel)),
  defaultAccount: Schema.fromJsonString(ProjectAccounts),
  archivedAt: Schema.NullOr(Schema.String),
  icon: Schema.NullOr(Schema.String),
  actions: Schema.fromJsonString(Schema.Array(ProjectAction)),
  folderIds: Schema.fromJsonString(Schema.Array(Schema.String)),
})

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const fs = yield* FileSystem.FileSystem
  const git = yield* Git
  const github = yield* GitHub
  const events = yield* Events
  const cloneCancels = new Map<string, Deferred.Deferred<void>>()

  const folderIds = sql`(SELECT json_group_array(folder_id) FROM project_folder WHERE project_id = project.id) AS folder_ids`

  const findAll = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectRow,
    execute: () => sql`SELECT *, ${folderIds} FROM project ORDER BY created_at`,
  })
  const findById = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: ProjectRow,
    execute: (id) => sql`SELECT *, ${folderIds} FROM project WHERE id = ${id}`,
  })

  const get = (id: string) =>
    findById(id).pipe(
      Effect.mapError(persistence("projects.get")),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new NotFoundError({ entity: "project", id })),
          onSome: Effect.succeed,
        }),
      ),
    )

  const repositoryOf = (rootPath: string) =>
    Effect.all({
      url: git.run(rootPath, ["remote", "get-url", "origin"]),
      prefix: git.run(rootPath, ["rev-parse", "--show-prefix"]),
    }).pipe(
      Effect.map(({ url, prefix }) => {
        const origin = parseGitHubRepository(url)
        if (origin === null) return undefined
        const folder = prefix.trim().replace(/\/$/, "")
        return [origin.owner, origin.name, folder].filter(Boolean).join("/").toLowerCase()
      }),
      Effect.orElseSucceed(() => undefined),
    )
  const repositories = yield* Cache.makeWith(repositoryOf, {
    capacity: 256,
    timeToLive: (exit) => (Exit.isSuccess(exit) && exit.value !== undefined ? Duration.infinity : NO_REPOSITORY_TTL),
  })

  const ensureDirectory = (rootPath: string) =>
    fs.stat(rootPath).pipe(
      Effect.filterOrFail(
        (info) => info.type === "Directory",
        () => new ProjectRootInvalidError({ rootPath }),
      ),
      Effect.catchTag("PlatformError", (error) => Effect.fail(rootError(rootPath)(error))),
    )

  const makeDirectory = (rootPath: string) =>
    Effect.gen(function* () {
      if (yield* fs.exists(rootPath)) return yield* ensureDirectory(rootPath)
      yield* fs.makeDirectory(rootPath, { recursive: true })
    }).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(rootError(rootPath)(error))))

  const linkFolders = (projectId: string, folders: ReadonlyArray<string>) =>
    sql`INSERT OR IGNORE INTO project_folder (project_id, folder_id)
      SELECT ${projectId}, id FROM project WHERE kind = 'folder' AND ${sql.in("id", folders)}`

  const changeFolders = (projectId: string, seen: ReadonlyArray<string>, wanted: ReadonlyArray<string>) => {
    const removed = seen.filter((id) => !wanted.includes(id))
    const added = wanted.filter((id) => !seen.includes(id))
    return sql`DELETE FROM project_folder WHERE project_id = ${projectId} AND ${sql.in("folder_id", removed)}`.pipe(
      Effect.andThen(linkFolders(projectId, added)),
    )
  }

  const insert = (
    input: CreateProject,
    kind: ProjectKind = "folder",
    folders: ReadonlyArray<string> = [],
    placement: ProjectPlacement | null = null,
    icon: string | null = null,
  ) =>
    Effect.gen(function* () {
      const now = yield* nowIso
      const {
        linearReview,
        peerMessages,
        actions,
        folderIds: _,
        ...row
      }: Project = {
        id: randomUUID(),
        ...input,
        linearReview: false,
        peerMessages: false,
        placement: kind === "bot" ? placement : null,
        icon: kind === "bot" ? icon : null,
        kind,
        actions: [],
        folderIds: [],
        createdAt: now,
        updatedAt: now,
      }
      yield* sql`INSERT INTO project ${sql.insert(row)}`.pipe(
        Effect.andThen(linkFolders(row.id, folders)),
        sql.withTransaction,
        Effect.mapError(mapWriteError("projects.create", input.rootPath)),
      )
      yield* Cache.invalidate(repositories, input.rootPath)
      yield* events.publish({ type: "projects.changed" })
      return { ...row, linearReview, peerMessages, actions, folderIds: folders }
    })

  const publish = (rootPath: string, visibility: RepositoryVisibility) =>
    Effect.gen(function* () {
      if (!(yield* succeeds(git.run(rootPath, ["rev-parse", "--is-inside-work-tree"])))) {
        yield* git.run(rootPath, ["init"])
      } else if (yield* succeeds(git.run(rootPath, ["remote", "get-url", "origin"]))) {
        return yield* new ProjectOriginTakenError({ rootPath })
      }
      if (!(yield* succeeds(git.run(rootPath, ["rev-parse", "--verify", "HEAD"])))) {
        yield* git.run(rootPath, ["commit", "--only", "--allow-empty", "-m", "Initial commit"], {
          timeout: LONG_TIMEOUT,
        })
      }
      yield* github.createRepository(rootPath, visibility)
    })

  const create = ({ createRepository, ...input }: CreateFolderProject) =>
    Effect.gen(function* () {
      const rootPath = yield* resolveRoot(input.rootPath)
      yield* makeDirectory(rootPath)
      if (createRepository !== undefined) yield* publish(rootPath, createRepository)
      return yield* insert({ ...input, rootPath })
    })

  const holdsClone = (rootPath: string, { owner, name }: GitHubRepository) =>
    git.run(rootPath, ["remote", "get-url", "origin"]).pipe(
      Effect.map((url) => {
        const origin = parseGitHubRepository(url)
        return origin !== null && `${origin.owner}/${origin.name}`.toLowerCase() === `${owner}/${name}`.toLowerCase()
      }),
      Effect.orElseSucceed(() => false),
    )

  const list = findAll(undefined).pipe(Effect.mapError(persistence("projects.list")))

  const listWithRepositories = list.pipe(
    Effect.flatMap((projects) =>
      Effect.forEach(
        projects,
        (project) =>
          Cache.get(repositories, project.rootPath).pipe(
            Effect.map((repository) => (repository === undefined ? project : { ...project, repository })),
          ),
        { concurrency: "unbounded" },
      ),
    ),
  )

  const cloneInto = (cloneId: string, repository: GitHubRepository, rootPath: string) =>
    Effect.gen(function* () {
      if (yield* holdsClone(rootPath, repository)) return
      yield* makeDirectory(rootPath)
      const entries = yield* fs.readDirectory(rootPath).pipe(Effect.mapError(rootError(rootPath)))
      if (entries.length > 0) return yield* new ProjectFolderNotEmptyError({ rootPath })
      yield* github.clone(repository, rootPath, (progress) =>
        events.publish({ type: "project.cloneProgress", cloneId, progress }),
      )
    })

  const clone = ({ cloneId, repository, ...input }: CloneProject) =>
    Effect.gen(function* () {
      const cancel = yield* Deferred.make<void>()
      cloneCancels.set(cloneId, cancel)
      const rootPath = yield* resolveRoot(input.rootPath)
      const cancelled = Deferred.await(cancel).pipe(
        Effect.andThen(Effect.fail(new ProjectCloneCancelledError({ rootPath }))),
      )
      yield* Effect.raceFirst(cloneInto(cloneId, repository, rootPath), cancelled)
      return yield* insert({ ...input, rootPath })
    }).pipe(Effect.ensuring(Effect.sync(() => cloneCancels.delete(cloneId))))

  const cancelClone = (cloneId: string) =>
    Effect.suspend(() => {
      const cancel = cloneCancels.get(cloneId)
      return cancel === undefined ? Effect.void : Deferred.succeed(cancel, undefined)
    }).pipe(Effect.asVoid)

  const findChats = SqlSchema.findOne({
    Request: Schema.Void,
    Result: ProjectRow,
    execute: () => sql`SELECT *, ${folderIds} FROM project WHERE kind = 'chats'`,
  })

  const ensureChats = (rootPath: string) =>
    Effect.gen(function* () {
      yield* makeDirectory(rootPath)
      const now = yield* nowIso
      const row = {
        id: randomUUID(),
        name: "Chats",
        rootPath,
        setupScript: null,
        kind: "chats",
        createdAt: now,
        updatedAt: now,
      }
      yield* sql`
        INSERT INTO project ${sql.insert(row)}
        ON CONFLICT (kind) WHERE kind = 'chats' DO UPDATE SET root_path = excluded.root_path
      `.pipe(Effect.mapError(persistence("projects.ensureChats")))
      return yield* findChats(undefined).pipe(Effect.mapError(persistence("projects.ensureChats")))
    })

  const write = (input: UpdateProject, newRoot: string | undefined) =>
    Effect.gen(function* () {
      const current = yield* get(input.id)
      const now = yield* nowIso
      const isBot = current.kind === "bot"
      const next: Project = {
        ...current,
        name: input.name ?? current.name,
        rootPath: newRoot ?? current.rootPath,
        setupScript: input.setupScript === undefined ? current.setupScript : input.setupScript,
        linearReview: input.linearReview ?? current.linearReview,
        actions: input.actions ?? current.actions,
        peerMessages: isBot && (input.peerMessages ?? current.peerMessages ?? false),
        placement:
          current.kind === "bot"
            ? input.placement === undefined
              ? (current.placement ?? null)
              : input.placement
            : null,
        threadModel: isBot && input.threadModel !== undefined ? input.threadModel : (current.threadModel ?? null),
        defaultAccount: patchProjectAccounts(current.defaultAccount ?? {}, input.defaultAccount ?? {}),
        archivedAt:
          isBot && input.archived !== undefined
            ? input.archived
              ? (current.archivedAt ?? now)
              : null
            : (current.archivedAt ?? null),
        icon: isBot && input.icon !== undefined ? input.icon : (current.icon ?? null),
        updatedAt: now,
      }
      yield* sql`
        UPDATE project
        SET name = ${next.name}, root_path = ${next.rootPath}, setup_script = ${next.setupScript},
            linear_review = ${next.linearReview ? 1 : 0}, actions = ${JSON.stringify(next.actions)},
            peer_messages = ${next.peerMessages ? 1 : 0}, placement = ${next.placement ?? null},
            thread_model = ${next.threadModel === null ? null : JSON.stringify(next.threadModel)},
            default_account = ${JSON.stringify(next.defaultAccount)},
            archived_at = ${next.archivedAt ?? null}, icon = ${next.icon ?? null}, updated_at = ${next.updatedAt}
        WHERE id = ${next.id}
      `
      if (isBot && input.folderIds !== undefined) {
        yield* changeFolders(current.id, input.seenFolderIds ?? current.folderIds, input.folderIds)
      }
      return yield* get(current.id)
    })

  const update = (input: UpdateProject) =>
    Effect.gen(function* () {
      const before = yield* get(input.id)
      if (before.kind === "bot" && input.name !== undefined && !Schema.is(BotName)(input.name))
        return yield* new BotNameInvalidError({ name: input.name })
      const newRoot = input.rootPath === undefined ? undefined : yield* resolveRoot(input.rootPath)
      if (newRoot !== undefined && newRoot !== before.rootPath) yield* ensureDirectory(newRoot)
      const saved = yield* write(input, newRoot).pipe(
        sql.withTransaction,
        Effect.catchTag("SqlError", (error) =>
          Effect.fail(mapWriteError("projects.update", newRoot ?? before.rootPath)(error)),
        ),
      )
      yield* Cache.invalidate(repositories, before.rootPath)
      yield* Cache.invalidate(repositories, saved.rootPath)
      yield* events.publish({ type: "projects.changed" })
      return saved
    })

  const exchangeMessages = (senderId: string, receiverId: string) =>
    sql`
      SELECT 1 FROM project receiver JOIN project sender ON sender.id = ${senderId}
      WHERE receiver.id = ${receiverId} AND receiver.kind = 'bot' AND receiver.peer_messages = 1
        AND receiver.archived_at IS NULL
        AND (sender.kind != 'bot' OR sender.peer_messages = 1)
    `.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError(persistence("projects.exchangeMessages")),
    )

  const countPeerMessage = (senderId: string, receiverId: string) => {
    const [firstId, secondId] = [senderId, receiverId].toSorted()
    return sql`
      INSERT INTO project_peer_count ${sql.insert({ firstId, secondId, count: 1 })}
      ON CONFLICT (first_id, second_id) DO UPDATE SET count = count + 1 WHERE count < ${PEER_MESSAGE_LIMIT}
      RETURNING count
    `.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError(persistence("projects.countPeerMessage")),
    )
  }

  const uncountPeerMessage = (senderId: string, receiverId: string) => {
    const [firstId, secondId] = [senderId, receiverId].toSorted()
    return sql`
      UPDATE project_peer_count SET count = count - 1
      WHERE first_id = ${firstId} AND second_id = ${secondId} AND count > 0
    `.pipe(Effect.asVoid, Effect.mapError(persistence("projects.uncountPeerMessage")))
  }

  const resetPeerCount = (id: string) =>
    sql`DELETE FROM project_peer_count WHERE first_id = ${id} OR second_id = ${id}`.pipe(
      Effect.asVoid,
      Effect.mapError(persistence("projects.resetPeerCount")),
    )

  const readIcon = (path: string) =>
    Effect.gen(function* () {
      const info = yield* fs.stat(path)
      if (info.type !== "File" || Number(info.size) > ICON_LIMIT_BYTES) return null
      const bytes = yield* fs.readFile(path)
      return `data:${ICON_TYPES[extname(path)]};base64,${Buffer.from(bytes).toString("base64")}`
    }).pipe(Effect.orElseSucceed(() => null))

  const icon = (id: string) =>
    Effect.gen(function* () {
      const { rootPath } = yield* get(id)
      for (const path of ICON_PATHS) {
        const found = yield* readIcon(join(rootPath, path))
        if (found !== null) return found
      }
      return null
    })

  return Projects.of({
    list,
    listWithRepositories,
    get,
    create,
    clone,
    cancelClone,
    update,
    exchangeMessages,
    countPeerMessage,
    uncountPeerMessage,
    resetPeerCount,
    icon,
    repoConfig: (id) =>
      get(id).pipe(
        Effect.flatMap((project) =>
          project.kind === "folder" ? readRepoConfig(fs, project.rootPath) : Effect.succeed(null),
        ),
      ),
    ensureChats,
    insertBot: ({ name, rootPath, folderIds, placement = null, icon: chosenIcon = null }) =>
      insert({ name, rootPath, setupScript: null }, "bot", folderIds, placement, chosenIcon),
    remove: (id) =>
      sql`UPDATE thread SET owner_project_id = NULL, project_brief = NULL WHERE owner_project_id = ${id}`.pipe(
        Effect.andThen(sql`UPDATE routine SET owner_project_id = NULL WHERE owner_project_id = ${id}`),
        Effect.andThen(sql`DELETE FROM project WHERE id = ${id}`),
        sql.withTransaction,
        Effect.mapError(persistence("projects.delete")),
        Effect.andThen(events.publish({ type: "projects.changed" })),
      ),
  })
})

export const layer = Layer.effect(Projects, make)

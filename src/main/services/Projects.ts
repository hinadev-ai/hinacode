import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { basename, extname, isAbsolute, join, resolve, sep } from "node:path"
import { Cache, Context, Deferred, Effect, FileSystem, Layer, Option, Schema, SchemaTransformation } from "effect"
import type { PlatformError } from "effect/PlatformError"
import { SqlClient, SqlError, SqlSchema } from "effect/sql"
import {
  BotName,
  Project,
  ProjectAction,
  type ProjectRepository,
  RepositoryFolder,
  type ProjectKind,
} from "../../shared/domain.ts"
import { type GitHubRepository, parseGitHubRepository, type RepositoryVisibility } from "../../shared/github.ts"
import { isInside } from "../security.ts"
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
  RepositoryFolderInvalidError,
  persistence,
} from "./errors.ts"
import { type CommandError, Git, LONG_TIMEOUT } from "./Git.ts"
import { Events } from "./Events.ts"
import { GitHub, type GitHubError } from "./GitHub.ts"
import {
  describeRepository,
  isInsideWorkTree,
  isRepositoryRoot,
  isUsable,
  projectRepositories,
} from "./childRepositories.ts"
import type { RepositoryRoot } from "./SourceControl.ts"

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
}

type RootError = ProjectRootInvalidError | ProjectRootDeniedError

type WriteError = PersistenceError | ProjectPathTakenError | RootError | ProjectInWslError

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
    }) => Effect.Effect<Project, WriteError>
    readonly icon: (id: string) => Effect.Effect<string | null, PersistenceError | NotFoundError>
    readonly repositories: (
      id: string,
    ) => Effect.Effect<ReadonlyArray<ProjectRepository>, PersistenceError | NotFoundError>
    readonly repositoryRoots: (
      id: string,
    ) => Effect.Effect<ReadonlyArray<RepositoryRoot>, PersistenceError | NotFoundError>
    readonly addRepositoryFolder: (
      id: string,
      path: string,
    ) => Effect.Effect<
      ProjectRepository,
      PersistenceError | NotFoundError | RepositoryFolderInvalidError | ProjectInWslError
    >
    readonly removeRepositoryFolder: (id: string, name: string) => Effect.Effect<void, PersistenceError | NotFoundError>
    readonly rememberRepositories: (id: string, names: ReadonlyArray<string>) => Effect.Effect<void, PersistenceError>
    readonly setRepositoryIgnored: (
      id: string,
      name: string,
      ignored: boolean,
    ) => Effect.Effect<void, PersistenceError | NotFoundError>
  }
>()("hinacode/Projects") {}

const HOME_PREFIX = sep === "\\" ? /^~(?=$|[\\/])/ : /^~(?=$|\/)/

const WSL_SHARE = /^\\\\wsl(?:\.localhost|\$)\\/i

const resolveRoot = (rootPath: string): Effect.Effect<string, ProjectInWslError | ProjectRootInvalidError> => {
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
  actions: Schema.fromJsonString(Schema.Array(ProjectAction)),
  repositoryFolders: Schema.fromJsonString(Schema.Array(RepositoryFolder)),
  ignoredRepositories: Schema.fromJsonString(Schema.Array(Schema.String)),
  lastRepositories: Schema.NullOr(Schema.fromJsonString(Schema.Array(Schema.String))).pipe(
    Schema.decodeTo(
      Schema.optionalKey(Schema.Array(Schema.String)),
      SchemaTransformation.transformOptional<ReadonlyArray<string>, ReadonlyArray<string> | null>({
        decode: Option.flatMap(Option.fromNullOr),
        encode: (names) => Option.some(Option.getOrNull(names)),
      }),
    ),
  ),
})

const uniqueName = (base: string, taken: ReadonlyArray<string>) =>
  [base, ...taken.map((_, index) => `${base}-${index + 2}`)].find((name) => !taken.includes(name)) ?? base

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const fs = yield* FileSystem.FileSystem
  const git = yield* Git
  const github = yield* GitHub
  const events = yield* Events
  const cloneCancels = new Map<string, Deferred.Deferred<void>>()
  const gitContext = yield* Effect.context<Git | FileSystem.FileSystem>()

  const findAll = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectRow,
    execute: () => sql`SELECT * FROM project ORDER BY created_at`,
  })
  const findById = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: ProjectRow,
    execute: (id) => sql`SELECT * FROM project WHERE id = ${id}`,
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
  const repositoryNames = yield* Cache.make({ lookup: repositoryOf, capacity: 256 })

  const repositoriesOf = (project: Project) =>
    project.kind === "chats"
      ? Effect.succeed([])
      : projectRepositories(project.rootPath, project).pipe(Effect.provideContext(gitContext))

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

  const insert = (input: CreateProject, kind: ProjectKind = "folder") =>
    Effect.gen(function* () {
      const now = yield* nowIso
      const { linearReview, actions, repositoryFolders, ignoredRepositories, ...row }: Project = {
        id: randomUUID(),
        ...input,
        linearReview: false,
        kind,
        actions: [],
        repositoryFolders: [],
        ignoredRepositories: [],
        createdAt: now,
        updatedAt: now,
      }
      yield* sql`INSERT INTO project ${sql.insert(row)}`.pipe(
        Effect.mapError(mapWriteError("projects.create", input.rootPath)),
      )
      yield* Cache.invalidate(repositoryNames, input.rootPath)
      yield* events.publish({ type: "projects.changed" })
      return { ...row, linearReview, actions, repositoryFolders, ignoredRepositories }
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
          Effect.all({
            repository: Cache.get(repositoryNames, project.rootPath),
            usable: repositoriesOf(project).pipe(
              Effect.map((repositories) => repositories.filter(isUsable).map(({ name }) => name)),
            ),
          }).pipe(
            Effect.map(({ repository, usable }) => ({
              ...project,
              ...(repository === undefined ? {} : { repository }),
              ...(usable.length === 0 ? {} : { repositories: usable }),
            })),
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
    execute: () => sql`SELECT * FROM project WHERE kind = 'chats'`,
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

  const update = (input: UpdateProject) =>
    Effect.gen(function* () {
      const current = yield* get(input.id)
      if (current.kind === "bot" && input.name !== undefined && !Schema.is(BotName)(input.name))
        return yield* new BotNameInvalidError({ name: input.name })
      const rootPath = input.rootPath === undefined ? current.rootPath : yield* resolveRoot(input.rootPath)
      if (rootPath !== current.rootPath) yield* ensureDirectory(rootPath)
      const next: Project = {
        ...current,
        name: input.name ?? current.name,
        rootPath,
        setupScript: input.setupScript === undefined ? current.setupScript : input.setupScript,
        linearReview: input.linearReview ?? current.linearReview,
        actions: input.actions ?? current.actions,
        updatedAt: yield* nowIso,
      }
      yield* sql`
        UPDATE project
        SET name = ${next.name}, root_path = ${next.rootPath}, setup_script = ${next.setupScript},
            linear_review = ${next.linearReview ? 1 : 0}, actions = ${JSON.stringify(next.actions)},
            updated_at = ${next.updatedAt}
        WHERE id = ${next.id}
      `.pipe(Effect.mapError(mapWriteError("projects.update", next.rootPath)))
      yield* Cache.invalidate(repositoryNames, current.rootPath)
      yield* Cache.invalidate(repositoryNames, next.rootPath)
      yield* events.publish({ type: "projects.changed" })
      return next
    })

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

  const repositories = (id: string) => get(id).pipe(Effect.flatMap(repositoriesOf))

  const repositoryRoots = (id: string) =>
    Effect.gen(function* () {
      const project = yield* get(id)
      const usable = (yield* repositoriesOf(project)).filter(isUsable)
      return usable.length === 0
        ? [{ path: project.rootPath, folder: null }]
        : usable.map(({ path, name }) => ({ path, folder: name }))
    })

  const saveRepositorySettings = (project: Project) =>
    Effect.gen(function* () {
      yield* sql`
        UPDATE project
        SET repository_folders = ${JSON.stringify(project.repositoryFolders)},
            ignored_repositories = ${JSON.stringify(project.ignoredRepositories)}, updated_at = ${yield* nowIso}
        WHERE id = ${project.id}
      `.pipe(Effect.mapError(persistence("projects.saveRepositorySettings")))
      yield* events.publish({ type: "projects.changed" })
    })

  const addRepositoryFolder = (id: string, input: string) =>
    Effect.gen(function* () {
      const project = yield* get(id)
      const path = yield* resolveRoot(input).pipe(
        Effect.catchTag("ProjectRootInvalidError", () =>
          Effect.fail(new RepositoryFolderInvalidError({ path: input, reason: "relative" })),
        ),
      )
      const refuse = (reason: RepositoryFolderInvalidError["reason"]) =>
        Effect.fail(new RepositoryFolderInvalidError({ path, reason }))
      const rootIsRepository = yield* isRepositoryRoot(project.rootPath).pipe(Effect.provideContext(gitContext))
      if (!rootIsRepository && (yield* isInsideWorkTree(project.rootPath).pipe(Effect.provideContext(gitContext)))) {
        return yield* refuse("projectIsRepository")
      }
      if (isInside(project.rootPath, path)) return yield* refuse("insideProject")
      if (!(yield* isRepositoryRoot(path).pipe(Effect.provideContext(gitContext))))
        return yield* refuse("notRepository")
      if (project.repositoryFolders.some((folder) => folder.path === path)) return yield* refuse("alreadyAdded")
      const taken = [
        ...(rootIsRepository ? [basename(project.rootPath)] : []),
        ...(yield* repositoriesOf(project)).map(({ name }) => name),
      ]
      const folder = { name: uniqueName(basename(path).replaceAll(/[\\/]|\.\./g, "-"), taken), path }
      yield* saveRepositorySettings({ ...project, repositoryFolders: [...project.repositoryFolders, folder] })
      return yield* describeRepository(folder, "added", project).pipe(Effect.provideContext(gitContext))
    })

  const removeRepositoryFolder = (id: string, name: string) =>
    Effect.gen(function* () {
      const project = yield* get(id)
      if (!project.repositoryFolders.some((folder) => folder.name === name)) {
        return yield* new NotFoundError({ entity: "repository", id: name })
      }
      yield* saveRepositorySettings({
        ...project,
        repositoryFolders: project.repositoryFolders.filter((folder) => folder.name !== name),
      })
    })

  const setRepositoryIgnored = (id: string, name: string, ignored: boolean) =>
    Effect.gen(function* () {
      const project = yield* get(id)
      const others = project.ignoredRepositories.filter((ignoredName) => ignoredName !== name)
      yield* saveRepositorySettings({ ...project, ignoredRepositories: ignored ? [...others, name] : others })
    })

  const rememberRepositories = (id: string, names: ReadonlyArray<string>) =>
    sql`UPDATE project SET last_repositories = ${JSON.stringify(names)} WHERE id = ${id}`.pipe(
      Effect.mapError(persistence("projects.rememberRepositories")),
      Effect.andThen(events.publish({ type: "projects.changed" })),
    )

  return Projects.of({
    repositories,
    repositoryRoots,
    rememberRepositories,
    addRepositoryFolder,
    removeRepositoryFolder,
    setRepositoryIgnored,
    list,
    listWithRepositories,
    get,
    create,
    clone,
    cancelClone,
    update,
    icon,
    ensureChats,
    insertBot: ({ name, rootPath }) => insert({ name, rootPath, setupScript: null }, "bot"),
    remove: (id) =>
      sql`DELETE FROM project WHERE id = ${id}`.pipe(
        Effect.mapError(persistence("projects.delete")),
        Effect.andThen(events.publish({ type: "projects.changed" })),
      ),
  })
})

export const layer = Layer.effect(Projects, make)

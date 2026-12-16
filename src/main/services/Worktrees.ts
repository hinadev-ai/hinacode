import { randomUUID } from "node:crypto"
import { basename, dirname, join } from "node:path"
import {
  Cache,
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  type PlatformError,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { SqlClient, SqlSchema } from "effect/sql"
import {
  type Changes,
  type CheckoutState,
  isThreadBusy,
  type Project,
  type ProjectRepository,
  type PullRequest,
  type RepositoryFolder,
  type SetupNotice,
  ThreadStatus,
  Worktree,
  type WorktreeCheckout,
  WorktreeRepository,
  type WorktreeStatus,
} from "../../shared/domain.ts"
import { scriptShell } from "../scriptShell.ts"
import { nowIso } from "./clock.ts"
import {
  LinkReplacedError,
  MultiRepositoryUnsupportedError,
  NoRepositorySelectedError,
  NotFoundError,
  type PersistenceError,
  persistence,
  RepositoryGoneError,
  RootBusyError,
  WorktreeBusyError,
} from "./errors.ts"
import { Events } from "./Events.ts"
import { CommandError, Git, LONG_TIMEOUT } from "./Git.ts"
import type { PullRequestHead } from "./GitHub.ts"
import { SourceControl, type SourceControlError } from "./SourceControl.ts"
import { Projects } from "./Projects.ts"
import { makeProjectEnvironment } from "./projectEnvironment.ts"
import { Settings } from "./Settings.ts"
import { diffWorkingTree, joinChanges } from "./workingTree.ts"
import { isRepositoryRoot, isUsable } from "./childRepositories.ts"

interface CreateWorktree {
  readonly projectId: string
  readonly branch: string
  readonly baseRef: string
  readonly startPoint?: string
  readonly workingTree?: string
  readonly repositories?: ReadonlyArray<string> | undefined
}

type DeleteBranch = "keep" | "ifMerged" | "force"

interface RemoveOptions {
  readonly keepChanges?: boolean
  readonly restorable?: boolean
}

export interface SetupTiming {
  readonly timeout: Duration.Input
  readonly forceKillAfter: Duration.Input
  readonly outputDrainTimeout: Duration.Input
}

export const SETUP_TIMING: SetupTiming = {
  timeout: "60 seconds",
  forceKillAfter: "3 seconds",
  outputDrainTimeout: "1 second",
}
export const FETCH_INTERVAL: Duration.Input = "5 minutes"
const GIT_BASH_MISSING =
  "Setup scripts on Windows run in Git Bash, which comes with Git for Windows. Install it from https://git-scm.com, then try again."

type Failure = PersistenceError | NotFoundError | CommandError

export type CreateWorktreeError =
  | Failure
  | MultiRepositoryUnsupportedError
  | NoRepositorySelectedError
  | RepositoryGoneError
  | PlatformError.PlatformError

const DEFAULT_REPOSITORY_LIMIT = 8

export class Worktrees extends Context.Service<
  Worktrees,
  {
    readonly list: Effect.Effect<ReadonlyArray<Worktree>, PersistenceError>
    readonly checkouts: Effect.Effect<ReadonlyArray<WorktreeCheckout>, PersistenceError>
    readonly checkoutState: (id: string) => Effect.Effect<CheckoutState, Failure | PlatformError.PlatformError>
    readonly get: (id: string) => Effect.Effect<Worktree, PersistenceError | NotFoundError>
    readonly create: (input: CreateWorktree) => Effect.Effect<Worktree, CreateWorktreeError>
    readonly addRepositories: (
      id: string,
      names: ReadonlyArray<string>,
    ) => Effect.Effect<Worktree, Failure | RepositoryGoneError | LinkReplacedError | PlatformError.PlatformError>
    readonly createFromPullRequest: (
      projectId: string,
      head: PullRequestHead,
    ) => Effect.Effect<Worktree, CreateWorktreeError>
    readonly restore: (
      id: string,
    ) => Effect.Effect<Worktree, Failure | RepositoryGoneError | PlatformError.PlatformError>
    readonly checkout: (
      projectId: string,
      ref: string,
      owner: string,
    ) => Effect.Effect<void, Failure | RootBusyError | MultiRepositoryUnsupportedError>
    readonly checkoutPullRequest: (
      projectId: string,
      head: PullRequestHead,
      owner: string,
    ) => Effect.Effect<void, Failure | RootBusyError | MultiRepositoryUnsupportedError>
    readonly remove: (
      id: string,
      deleteBranch: DeleteBranch,
      owner?: string,
    ) => Effect.Effect<Worktree, Failure | WorktreeBusyError>
    readonly removeWhileExclusive: (
      id: string,
      deleteBranch: DeleteBranch,
      owner?: string,
      options?: RemoveOptions,
    ) => Effect.Effect<Worktree, Failure | WorktreeBusyError>
    readonly exclusive: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
    readonly renameBranch: (id: string, branch: string) => Effect.Effect<Worktree, Failure | RepositoryGoneError>
    readonly changes: (id: string) => Effect.Effect<Changes | null, Failure | PlatformError.PlatformError>
    readonly pullRequest: (
      id: string,
    ) => Effect.Effect<PullRequest | null, PersistenceError | NotFoundError | SourceControlError | Schema.SchemaError>
    readonly pullRequests: (
      id: string,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly name: string; readonly pullRequest: PullRequest }>,
      PersistenceError | NotFoundError
    >
    readonly currentBranch: (projectId: string) => Effect.Effect<string, Failure>
    readonly branches: (projectId: string) => Effect.Effect<ReadonlyArray<string>, Failure>
    readonly defaultBranch: (projectId: string) => Effect.Effect<string, PersistenceError | NotFoundError>
    readonly fetch: (projectId: string) => Effect.Effect<number, Failure>
    readonly whenPrepared: (id: string) => Effect.Effect<Worktree, PersistenceError | NotFoundError>
    readonly stopSetup: (id: string) => Effect.Effect<void>
  }
>()("hinacode/Worktrees") {}

const checkoutsDir = (rootPath: string, worktreeRoot: string | null) =>
  join(worktreeRoot ?? join(dirname(rootPath), ".hinacode-worktrees"), basename(rootPath))

const checkoutPath = (checkouts: string, branch: string, id: string) =>
  join(checkouts, `${branch.replaceAll("/", "-")}-${id.slice(0, 8)}`)

export const forkPullRequestBranch = (number: number) => `hinacode/pr-${number}`

const removalKey = (projectId: string, branch: string) => `${projectId}\0${branch}`

const parseCheckouts = (output: string) =>
  output
    .split("\0\0")
    .map((record) => {
      const fields = record.split("\0")
      const value = (key: string) => fields.find((field) => field.startsWith(`${key} `))?.slice(key.length + 1)
      return { path: value("worktree") ?? "", ref: value("branch") ?? null }
    })
    .filter((checkout) => checkout.path !== "")

const WorktreeRow = Schema.Struct({
  ...Worktree.fields,
  repositories: Schema.fromJsonString(Schema.Array(WorktreeRepository)),
  links: Schema.fromJsonString(Schema.Array(Schema.String)),
  setupEntries: Schema.fromJsonString(Schema.Array(Schema.String)),
})

const pickRepositories = (all: ReadonlyArray<ProjectRepository>, names: ReadonlyArray<string> | undefined) =>
  Effect.gen(function* () {
    const usable = all.filter(isUsable)
    if (names === undefined) return usable.length <= DEFAULT_REPOSITORY_LIMIT ? usable : []
    const unknown = names.find((name) => !usable.some((repository) => repository.name === name))
    if (unknown !== undefined) return yield* new NotFoundError({ entity: "repository", id: unknown })
    return usable.filter((repository) => names.includes(repository.name))
  })

const childPath = (dir: string, entry: string) => (dir === "" ? entry : `${dir}/${entry}`)

const isAncestor = (dir: string, path: string) => path.startsWith(`${dir}/`)

const topLevel = (path: string) => path.split("/")[0]

const maskValues = (values: ReadonlyArray<string>) => {
  const secrets = values.filter((value) => value.length >= 6).toSorted((a, b) => b.length - a.length)
  return (chunk: string) => secrets.reduce((text, secret) => text.replaceAll(secret, "***"), chunk)
}

const capped = (text: string) => (text.length > 200 ? `${text.slice(0, 199)}…` : text)

const make = Effect.fnUntraced(function* (setupTiming: SetupTiming) {
  const sql = yield* SqlClient.SqlClient
  const projects = yield* Projects
  const git = yield* Git
  const sourceControl = yield* SourceControl
  const events = yield* Events
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const fs = yield* FileSystem.FileSystem
  const settings = yield* Settings
  const projectEnvironment = yield* makeProjectEnvironment
  const resolve = (path: string) => fs.realPath(path).pipe(Effect.orElseSucceed(() => path))
  const gitContext = yield* Effect.context<Git | FileSystem.FileSystem>()
  const isRepository = (path: string) => isRepositoryRoot(path).pipe(Effect.provideService(Git, git))
  const requireRepository = (path: string) =>
    isRepository(path).pipe(
      Effect.flatMap((root) => (root ? Effect.void : Effect.fail(new RepositoryGoneError({ path })))),
    )
  const isLinkAt = (path: string) =>
    fs.readLink(path).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    )

  const findAll = SqlSchema.findAll({
    Request: Schema.Void,
    Result: WorktreeRow,
    execute: () => sql`
      SELECT id, project_id, path, branch, base_ref, status, created_at, repositories, links, setup_entries,
        CASE status WHEN 'removed' THEN '' ELSE setup_log END AS setup_log
      FROM worktree ORDER BY created_at
    `,
  })
  const findById = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: WorktreeRow,
    execute: (id) => sql`SELECT * FROM worktree WHERE id = ${id}`,
  })
  const findByPath = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: WorktreeRow,
    execute: (path) => sql`SELECT * FROM worktree WHERE path = ${path}`,
  })
  const findRootUsers = SqlSchema.findAll({
    Request: Schema.String,
    Result: Schema.Struct({ id: Schema.String, status: ThreadStatus }),
    execute: (projectId) => sql`SELECT id, status FROM thread WHERE project_id = ${projectId} AND worktree_id IS NULL`,
  })
  const findUsers = SqlSchema.findAll({
    Request: Schema.String,
    Result: Schema.Struct({
      id: Schema.String,
      status: ThreadStatus,
      sideOf: Schema.NullOr(Schema.String),
      settledAt: Schema.NullOr(Schema.String),
    }),
    execute: (worktreeId) => sql`SELECT id, status, side_of, settled_at FROM thread WHERE worktree_id = ${worktreeId}`,
  })

  yield* sql`
    UPDATE worktree SET status = 'failed', setup_log = setup_log || ${"\nSetup was interrupted when HinaCode quit.\n"}
    WHERE status = 'preparing'
  `.pipe(Effect.mapError(persistence("worktrees.failInterrupted")))

  const usableRepositories = (projectId: string) =>
    projects.repositories(projectId).pipe(Effect.map((repositories) => repositories.filter(isUsable)))

  const refuseMultiRepository = (projectId: string, operation: string) =>
    Effect.gen(function* () {
      if ((yield* projects.repositories(projectId)).length > 0) {
        return yield* new MultiRepositoryUnsupportedError({ operation })
      }
    })

  const lock = Semaphore.makeUnsafe(1)
  const exclusive = <A, E, R>(effect: Effect.Effect<A, E, R>) => lock.withPermit(effect)

  const get = (id: string) =>
    findById(id).pipe(
      Effect.mapError(persistence("worktrees.get")),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new NotFoundError({ entity: "worktree", id })),
          onSome: Effect.succeed,
        }),
      ),
    )

  const publishCurrent = (id: string) =>
    get(id).pipe(Effect.tap((worktree) => events.publish({ type: "worktree.updated", worktree })))

  const setStatus = (id: string, status: WorktreeStatus) =>
    sql`UPDATE worktree SET status = ${status} WHERE id = ${id}`.pipe(
      Effect.mapError(persistence("worktrees.setStatus")),
      Effect.andThen(publishCurrent(id)),
    )

  const appendLog = (id: string, chunk: string) =>
    sql`UPDATE worktree SET setup_log = setup_log || ${chunk} WHERE id = ${id}`.pipe(
      Effect.mapError(persistence("worktrees.appendLog")),
      Effect.andThen(events.publish({ type: "worktree.setupLog", id, chunk })),
    )

  const reportSetup = (worktree: Worktree, notice: SetupNotice, log: string) =>
    appendLog(worktree.id, log).pipe(
      Effect.andThen(
        events.publish({ type: "worktree.setupNotice", id: worktree.id, branch: worktree.branch, notice }),
      ),
    )

  const currentBranchAt = (rootPath: string) =>
    Effect.gen(function* () {
      const branch = (yield* git.run(rootPath, ["rev-parse", "--abbrev-ref", "HEAD"])).trim()
      if (branch !== "HEAD") return branch
      return (yield* git.run(rootPath, ["rev-parse", "HEAD"])).trim()
    })

  const registeredCheckouts = (rootPath: string) =>
    git.run(rootPath, ["worktree", "list", "--porcelain", "-z"]).pipe(Effect.map(parseCheckouts))

  const refExists = (rootPath: string, ref: string) =>
    git
      .run(rootPath, ["rev-parse", "--verify", "--quiet", ref], { okExitCodes: [1] })
      .pipe(Effect.map((output) => output.trim() !== ""))

  const branchExists = (rootPath: string, branch: string) => refExists(rootPath, `refs/heads/${branch}`)

  const defaultBranchAt = (repository: string) =>
    Effect.gen(function* () {
      const originHead = yield* git.run(
        repository,
        ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
        { okExitCodes: [1] },
      )
      const remote = originHead.trim()
      if (remote === "") return yield* currentBranchAt(repository)
      const local = remote.slice("origin/".length)
      return (yield* branchExists(repository, local)) ? local : remote
    })

  const baseIn = (repository: string, requested: string) =>
    Effect.gen(function* () {
      if (requested !== "" && (yield* refExists(repository, requested))) return requested
      return yield* defaultBranchAt(repository)
    })

  const isMerged = (rootPath: string, branch: string, baseRef: string) =>
    git.run(rootPath, ["branch", "--merged", baseRef, "--format=%(refname:short)"]).pipe(
      Effect.map((output) => output.split("\n").includes(branch)),
      Effect.orElseSucceed(() => false),
    )

  const runSetupScript = (worktree: Worktree, project: Project, script: string) =>
    Effect.gen(function* () {
      const shell = yield* Effect.promise(scriptShell)
      if (shell === undefined) {
        yield* appendLog(worktree.id, `${GIT_BASH_MISSING}\n`)
        return -1
      }
      const variables = yield* projectEnvironment.values(project.id)
      const mask = maskValues(Object.values(variables))
      const handle = yield* spawner.spawn(
        ChildProcess.make(shell, ["-lc", script], {
          cwd: worktree.path,
          env: {
            ...variables,
            HINACODE_ROOT_PATH: project.rootPath,
            HINACODE_WORKTREE_PATH: worktree.path,
            HINACODE_BRANCH: worktree.branch,
            ...(worktree.repositories.length === 0
              ? {}
              : { HINACODE_REPOSITORIES: worktree.repositories.map(({ name }) => name).join("\n") }),
          },
          extendEnv: true,
          stdin: "ignore",
          forceKillAfter: setupTiming.forceKillAfter,
        }),
      )
      const logging = yield* handle.all.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) => appendLog(worktree.id, mask(chunk))),
        Effect.forkScoped,
      )
      const exitCode = yield* handle.exitCode
      const drained = yield* Fiber.join(logging).pipe(Effect.timeoutOption(setupTiming.outputDrainTimeout))
      if (Option.isNone(drained)) {
        yield* reportSetup(
          worktree,
          "backgroundOutput",
          "\nSetup script exited, but a background process it started still held the output open. HinaCode stopped that process.\n",
        )
      }
      return exitCode
    }).pipe(
      Effect.scoped,
      Effect.catchTag("PlatformError", (error) => appendLog(worktree.id, `${error.message}\n`).pipe(Effect.as(-1))),
    )

  const setup = (worktree: Worktree, project: Project) =>
    Effect.gen(function* () {
      const script = project.setupScript?.trim()
      if (!script) return yield* setStatus(worktree.id, "ready")
      const finished = yield* runSetupScript(worktree, project, script).pipe(
        Effect.timeoutOption(setupTiming.timeout),
        Effect.ensuring(recordSetupEntries(worktree)),
      )
      if (Option.isNone(finished)) {
        const after = Duration.format(Duration.fromInputUnsafe(setupTiming.timeout))
        yield* reportSetup(worktree, "timedOut", `\nSetup script timed out after ${after} and was stopped.\n`)
        return yield* setStatus(worktree.id, "failed")
      }
      const exitCode = finished.value
      if (exitCode === 0) return yield* setStatus(worktree.id, "ready")
      yield* appendLog(worktree.id, `\nSetup script exited with code ${exitCode}\n`)
      return yield* setStatus(worktree.id, "failed")
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("worktree setup failed", cause).pipe(
          Effect.andThen(setStatus(worktree.id, "failed")),
          Effect.ignore,
        ),
      ),
      Effect.onInterrupt(() =>
        appendLog(worktree.id, "\nSetup script was stopped.\n").pipe(
          Effect.andThen(setStatus(worktree.id, "failed")),
          Effect.ignore,
        ),
      ),
    )

  const recordSetupEntries = (worktree: Worktree) =>
    Effect.gen(function* () {
      if (worktree.repositories.length === 0) return
      const expected = new Set([...worktree.repositories.map(({ name }) => name), ...worktree.links].map(topLevel))
      const entries = (yield* fs.readDirectory(worktree.path)).filter((entry) => !expected.has(entry))
      yield* sql`UPDATE worktree SET setup_entries = ${JSON.stringify(entries)} WHERE id = ${worktree.id}`
    }).pipe(Effect.ignore)

  const setups = new Map<string, Fiber.Fiber<unknown>>()

  const whenPrepared = (id: string) =>
    Effect.gen(function* () {
      const running = setups.get(id)
      if (running !== undefined) {
        yield* Fiber.await(running)
        setups.delete(id)
      }
      return yield* get(id)
    })

  const stopSetup = (id: string) => {
    const running = setups.get(id)
    return running === undefined ? Effect.void : Fiber.interrupt(running)
  }

  const removals = new Map<string, Fiber.Fiber<void>>()

  const findCheckout = (rootPath: string, checkouts: string, branch: string) =>
    Effect.gen(function* () {
      const checkout = (yield* registeredCheckouts(rootPath)).find(({ ref }) => ref === `refs/heads/${branch}`)
      if (!checkout) return { _tag: "free" } as const
      const orphan = dirname(checkout.path) === checkouts
      const recorded = yield* findByPath(checkout.path).pipe(Effect.mapError(persistence("worktrees.create")))
      return orphan && Option.isNone(recorded)
        ? ({ _tag: "orphan", path: checkout.path } as const)
        : ({ _tag: "taken" } as const)
    })

  const worktreeAddArgs = (
    rootPath: string,
    path: string,
    { branch, baseRef, startPoint }: Pick<CreateWorktree, "branch" | "baseRef" | "startPoint">,
  ) =>
    Effect.gen(function* () {
      if (yield* branchExists(rootPath, branch)) return ["worktree", "add", path, branch]
      if (startPoint !== undefined) return ["worktree", "add", "-b", branch, path, startPoint]
      // FIXME: forking from `origin/main` makes it the upstream, and a plain `git push` then fails
      return ["worktree", "add", "--no-track", "-b", branch, path, baseRef]
    })

  const record = (worktree: Worktree, project: Project) =>
    Effect.gen(function* () {
      const row = {
        ...worktree,
        repositories: JSON.stringify(worktree.repositories),
        links: JSON.stringify(worktree.links),
        setupEntries: JSON.stringify(worktree.setupEntries),
      }
      yield* sql`INSERT INTO worktree ${sql.insert(row)}`.pipe(Effect.mapError(persistence("worktrees.create")))
      yield* events.publish({ type: "worktree.updated", worktree })
      setups.set(worktree.id, yield* Effect.forkDetach(setup(worktree, project)))
      return worktree
    })

  const removeCheckout = (folder: string, { name, path }: RepositoryFolder) =>
    Effect.gen(function* () {
      yield* requireRepository(path)
      const checkout = join(folder, name)
      const registered = (yield* registeredCheckouts(path)).some((candidate) => candidate.path === checkout)
      if (registered)
        yield* git.run(path, ["worktree", "remove", "--force", "--force", checkout], { timeout: LONG_TIMEOUT })
      yield* git.run(path, ["worktree", "prune"])
      if (!registered && (yield* fs.exists(checkout))) return [{ name, reason: `not registered in ${path}` }]
      return []
    }).pipe(
      Effect.catchTag("CommandError", (error) =>
        Effect.succeed([{ name, reason: capped(error.stderr.trim() || error.message) }]),
      ),
      Effect.catchTag("RepositoryGoneError", (error) => Effect.succeed([{ name, reason: capped(error.message) }])),
    )

  const removeCheckouts = (folder: string, repositories: ReadonlyArray<RepositoryFolder>) =>
    Effect.forEach(repositories, (repository) => removeCheckout(folder, repository)).pipe(
      Effect.map((skipped) => skipped.flat()),
    )

  const addCheckouts = (
    folder: string,
    branch: string,
    requestedBase: string,
    repositories: ReadonlyArray<RepositoryFolder>,
    createdBranches: Array<string>,
  ) =>
    Effect.forEach(repositories, ({ name, path }) =>
      Effect.gen(function* () {
        yield* requireRepository(path)
        const baseRef = yield* baseIn(path, requestedBase)
        const existed = yield* branchExists(path, branch)
        yield* git.run(path, yield* worktreeAddArgs(path, join(folder, name), { branch, baseRef }), {
          timeout: LONG_TIMEOUT,
        })
        if (!existed) createdBranches.push(path)
        return { name, path, baseRef }
      }),
    )

  const undoCheckouts = (
    folder: string,
    branch: string,
    repositories: ReadonlyArray<RepositoryFolder>,
    createdBranches: ReadonlyArray<string>,
  ) =>
    removeCheckouts(folder, repositories).pipe(
      Effect.andThen(
        Effect.forEach(createdBranches, (path) => git.run(path, ["branch", "-D", branch]), { discard: true }),
      ),
      Effect.ignore,
    )

  const holdsGit = (path: string) => fs.exists(join(path, ".git")).pipe(Effect.orElseSucceed(() => false))

  const stillLinked = (folder: string, link: string) =>
    Effect.gen(function* () {
      const segments = link.split("/")
      for (let depth = 1; depth < segments.length; depth++) {
        if (yield* isLinkAt(join(folder, ...segments.slice(0, depth)))) return false
      }
      return yield* isLinkAt(join(folder, link))
    })

  const linkOutside = (
    rootPath: string,
    folder: string,
    repositories: ReadonlyArray<string>,
    dir = "",
  ): Effect.Effect<ReadonlyArray<string>, PlatformError.PlatformError> =>
    Effect.gen(function* () {
      const links: Array<string> = []
      for (const entry of yield* fs.readDirectory(join(rootPath, dir))) {
        const name = childPath(dir, entry)
        if (repositories.includes(name) || (yield* holdsGit(join(rootPath, name)))) continue
        if (repositories.some((repository) => isAncestor(name, repository))) {
          links.push(...(yield* linkOutside(rootPath, folder, repositories, name)))
          continue
        }
        yield* fs.makeDirectory(join(folder, dir), { recursive: true })
        yield* fs.symlink(join(rootPath, name), join(folder, name))
        links.push(name)
      }
      return links
    })

  const createInRepositories = (
    input: CreateWorktree,
    project: Project,
    {
      rootPath,
      checkouts,
      id,
      all,
      selected,
    }: {
      rootPath: string
      checkouts: string
      id: string
      all: ReadonlyArray<ProjectRepository>
      selected: ReadonlyArray<ProjectRepository>
    },
  ) =>
    Effect.gen(function* () {
      if (input.startPoint !== undefined || input.workingTree !== undefined) {
        return yield* new MultiRepositoryUnsupportedError({ operation: "forking a thread" })
      }
      const held = yield* Effect.forEach(selected, ({ path }) =>
        registeredCheckouts(path).pipe(
          Effect.map((registered) => registered.some(({ ref }) => ref === `refs/heads/${input.branch}`)),
        ),
      )
      const usedByThread = yield* branchUsedInProject(project.id, input.branch)
      const branch = usedByThread || held.includes(true) ? `${input.branch}-${id.slice(0, 5)}` : input.branch
      const path = checkoutPath(checkouts, branch, id)
      const createdBranches: Array<string> = []
      return yield* Effect.gen(function* () {
        const { repositories, links } = yield* Effect.all({
          repositories: addCheckouts(path, branch, input.baseRef, selected, createdBranches),
          links: (yield* isRepository(rootPath))
            ? Effect.succeed([])
            : linkOutside(
                rootPath,
                path,
                all.map(({ name }) => name),
              ),
        })
        return yield* record(
          {
            id,
            projectId: project.id,
            path: yield* resolve(path),
            branch,
            baseRef: input.baseRef,
            status: "preparing",
            setupLog: "",
            createdAt: yield* nowIso,
            repositories,
            links,
            setupEntries: [],
          },
          project,
        )
      }).pipe(
        Effect.onError(() =>
          undoCheckouts(path, branch, selected, createdBranches).pipe(
            Effect.andThen(fs.remove(path, { recursive: true, force: true })),
            Effect.ignore,
          ),
        ),
      )
    })

  const addRepositories = (id: string, names: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      if (worktree.status === "removed" || worktree.repositories.length === 0) {
        return yield* new NotFoundError({ entity: "worktree", id })
      }
      const rootPath = yield* resolve((yield* projects.get(worktree.projectId)).rootPath)
      const all = yield* projects.repositories(worktree.projectId)
      const added = yield* pickRepositories(
        all,
        names.filter((name) => !worktree.repositories.some((repository) => repository.name === name)),
      )
      const replaced = worktree.links.filter((link) =>
        added.some(({ name }) => name === link || isAncestor(link, name)),
      )
      for (const link of replaced) {
        if (!(yield* stillLinked(worktree.path, link))) return yield* new LinkReplacedError({ path: link })
      }
      const restoreLinks = Effect.forEach(
        replaced,
        (link) =>
          fs
            .remove(join(worktree.path, link), { recursive: true, force: true })
            .pipe(Effect.andThen(fs.symlink(join(rootPath, link), join(worktree.path, link)))),
        { discard: true },
      )
      yield* Effect.forEach(replaced, (link) => fs.remove(join(worktree.path, link)), { discard: true })
      const createdBranches: Array<string> = []
      yield* Effect.gen(function* () {
        const { repositories, links } = yield* Effect.all({
          repositories: addCheckouts(worktree.path, worktree.branch, worktree.baseRef, added, createdBranches),
          links: Effect.forEach(
            replaced.filter((link) => !added.some(({ name }) => name === link)),
            (link) =>
              linkOutside(
                rootPath,
                worktree.path,
                all.map(({ name }) => name),
                link,
              ),
          ),
        })
        yield* sql`
          UPDATE worktree
          SET repositories = ${JSON.stringify([...worktree.repositories, ...repositories])},
              links = ${JSON.stringify([...worktree.links.filter((link) => !replaced.includes(link)), ...links.flat()])}
          WHERE id = ${id}
        `.pipe(Effect.mapError(persistence("worktrees.addRepositories")))
      }).pipe(
        Effect.onError(() =>
          undoCheckouts(worktree.path, worktree.branch, added, createdBranches).pipe(
            Effect.andThen(restoreLinks),
            Effect.ignore,
          ),
        ),
      )
      return yield* publishCurrent(id)
    }).pipe(exclusive)

  const create = (input: CreateWorktree) =>
    Effect.gen(function* () {
      const project = yield* projects.get(input.projectId)
      const removal = removals.get(removalKey(project.id, input.branch))
      if (removal) yield* Fiber.await(removal)
      // FIXME: git reports checkouts by their resolved path
      const rootPath = yield* resolve(project.rootPath)
      const { worktreeRoot } = yield* settings.get
      const checkouts = checkoutsDir(rootPath, worktreeRoot === null ? null : yield* resolve(worktreeRoot))
      const id = randomUUID()
      const all = yield* projects.repositories(project.id)
      if (all.length > 0) {
        const selected = yield* pickRepositories(all, input.repositories)
        if (selected.length === 0) return yield* new NoRepositorySelectedError()
        return yield* createInRepositories(input, project, { rootPath, checkouts, id, all, selected })
      }
      const checkout = yield* findCheckout(rootPath, checkouts, input.branch)
      const branch = checkout._tag === "taken" ? `${input.branch}-${id.slice(0, 5)}` : input.branch
      const path = checkout._tag === "orphan" ? checkout.path : checkoutPath(checkouts, branch, id)
      if (checkout._tag !== "orphan") {
        const startPoint = checkout._tag === "taken" ? (input.startPoint ?? input.branch) : input.startPoint
        yield* git.run(rootPath, yield* worktreeAddArgs(rootPath, path, { ...input, branch, startPoint }), {
          timeout: LONG_TIMEOUT,
        })
        if (input.workingTree !== undefined) {
          yield* git.run(path, ["read-tree", "-m", "-u", "HEAD", input.workingTree], { timeout: LONG_TIMEOUT })
          yield* git.run(path, ["reset", "--quiet"])
        }
      }

      return yield* record(
        {
          id,
          projectId: project.id,
          path: yield* resolve(path),
          branch,
          baseRef: input.baseRef,
          status: "preparing",
          setupLog: "",
          createdAt: yield* nowIso,
          repositories: [],
          links: [],
          setupEntries: [],
        },
        project,
      )
    }).pipe(exclusive)

  const restoreCheckouts = (worktree: Worktree, rootPath: string, heads: Partial<Record<string, string>>) =>
    Effect.gen(function* () {
      for (const { name, path, baseRef } of worktree.repositories) {
        yield* requireRepository(path)
        yield* git.run(path, ["worktree", "prune"])
        const args = yield* worktreeAddArgs(path, join(worktree.path, name), {
          branch: worktree.branch,
          baseRef,
          startPoint: heads[name],
        })
        yield* git.run(path, args, { timeout: LONG_TIMEOUT })
      }
      for (const link of worktree.links) {
        yield* fs.makeDirectory(dirname(join(worktree.path, link)), { recursive: true })
        yield* fs.symlink(join(rootPath, link), join(worktree.path, link))
      }
    })

  const archivedHead = (id: string) =>
    sql<{ readonly head: string | null }>`SELECT archived_head AS head FROM worktree WHERE id = ${id}`.pipe(
      Effect.mapError(persistence("worktrees.restore")),
      Effect.map(([row]) => row?.head ?? null),
    )

  const restoreWhileExclusive = (id: string) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      const head = yield* archivedHead(id)
      const present = fs.exists(worktree.path).pipe(Effect.orElseSucceed(() => true))
      if (worktree.status === "removed" ? head === null : yield* present) return worktree
      const project = yield* projects.get(worktree.projectId)
      const rootPath = yield* resolve(project.rootPath)
      if (worktree.repositories.length > 0) {
        const heads: Partial<Record<string, string>> = head === null ? {} : JSON.parse(head)
        yield* restoreCheckouts(worktree, rootPath, heads)
      } else {
        yield* git.run(rootPath, ["worktree", "prune"])
        const source = head === null ? worktree : { ...worktree, startPoint: head }
        yield* git.run(rootPath, yield* worktreeAddArgs(rootPath, worktree.path, source), { timeout: LONG_TIMEOUT })
      }
      yield* sql`UPDATE worktree SET archived_head = NULL WHERE id = ${id}`.pipe(
        Effect.mapError(persistence("worktrees.restore")),
      )
      const preparing = yield* setStatus(id, "preparing")
      setups.set(id, yield* Effect.forkDetach(setup(preparing, project)))
      return preparing
    })

  const restore = (id: string) =>
    Effect.gen(function* () {
      const { projectId, branch } = yield* get(id)
      const removal = removals.get(removalKey(projectId, branch))
      if (removal) yield* Fiber.await(removal)
      return yield* exclusive(restoreWhileExclusive(id))
    })

  const fetchPullRequest = (rootPath: string, head: PullRequestHead) =>
    Effect.gen(function* () {
      const [branch, source, fetched] = head.isCrossRepository
        ? [forkPullRequestBranch(head.number), `refs/pull/${head.number}/head`, `refs/hinacode/pull/${head.number}`]
        : [head.headRefName, `refs/heads/${head.headRefName}`, `refs/remotes/origin/${head.headRefName}`]
      yield* git.remote(rootPath, ["fetch", "--quiet", "origin", `+${source}:${fetched}`])
      return { branch, startPoint: fetched }
    })

  const createFromPullRequest = (projectId: string, head: PullRequestHead) =>
    Effect.gen(function* () {
      const { rootPath } = yield* projects.get(projectId)
      yield* refuseMultiRepository(projectId, "starting from a pull request")
      const { branch, startPoint } = yield* fetchPullRequest(rootPath, head)
      return yield* create({ projectId, branch, baseRef: head.baseRefName, startPoint })
    })

  const switchRoot = (projectId: string, rootPath: string, owner: string, args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const users = yield* findRootUsers(projectId).pipe(Effect.mapError(persistence("worktrees.checkout")))
      if (users.some((thread) => thread.id !== owner && isThreadBusy(thread.status))) {
        return yield* new RootBusyError({ path: rootPath })
      }
      yield* git.run(rootPath, ["switch", ...args], { timeout: LONG_TIMEOUT })
    }).pipe(exclusive)

  const checkout = (projectId: string, ref: string, owner: string) =>
    Effect.gen(function* () {
      const { rootPath } = yield* projects.get(projectId)
      yield* refuseMultiRepository(projectId, "switching branches")
      const remote =
        ref.startsWith("origin/") &&
        (yield* git
          .run(rootPath, ["rev-parse", "--verify", "--quiet", `refs/remotes/${ref}`], { okExitCodes: [1] })
          .pipe(Effect.map((output) => output.trim() !== "")))
      yield* switchRoot(projectId, rootPath, owner, remote ? ["--track", ref] : [ref])
    })

  const checkoutPullRequest = (projectId: string, head: PullRequestHead, owner: string) =>
    Effect.gen(function* () {
      const { rootPath } = yield* projects.get(projectId)
      yield* refuseMultiRepository(projectId, "starting from a pull request")
      const { branch, startPoint } = yield* fetchPullRequest(rootPath, head)
      const args = (yield* branchExists(rootPath, branch)) ? [branch] : ["-c", branch, startPoint]
      yield* switchRoot(projectId, rootPath, owner, args)
    })

  const branchUsedInProject = (projectId: string, branch: string) =>
    findAll(undefined).pipe(
      Effect.mapError(persistence("worktrees.branchUsedInProject")),
      Effect.map((all) =>
        all.some(
          (worktree) => worktree.projectId === projectId && worktree.status !== "removed" && worktree.branch === branch,
        ),
      ),
    )

  const renameInRepositories = (worktree: Worktree, branch: string) =>
    Effect.gen(function* () {
      if (yield* branchUsedInProject(worktree.projectId, branch)) {
        return yield* new CommandError({
          command: "git",
          args: ["branch", "-m", worktree.branch, branch],
          exitCode: 128,
          stderr: `another thread of this project uses the branch '${branch}'`,
        })
      }
      const repositories = worktree.repositories.map(({ path }) => path)
      yield* Effect.forEach(repositories, requireRepository, { discard: true })
      const renamed: Array<string> = []
      yield* Effect.gen(function* () {
        for (const repository of repositories) {
          yield* git.run(repository, ["branch", "-m", worktree.branch, branch])
          renamed.push(repository)
        }
      }).pipe(
        Effect.onError(() =>
          Effect.forEach(renamed, (repository) => git.run(repository, ["branch", "-m", branch, worktree.branch]), {
            discard: true,
          }).pipe(Effect.ignore),
        ),
      )
    })

  const renameBranch = (id: string, branch: string) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      const { rootPath } = yield* projects.get(worktree.projectId)
      if (worktree.repositories.length === 0) yield* git.run(rootPath, ["branch", "-m", worktree.branch, branch])
      else yield* renameInRepositories(worktree, branch)
      yield* sql`UPDATE worktree SET branch = ${branch} WHERE id = ${id}`.pipe(
        Effect.mapError(persistence("worktrees.renameBranch")),
      )
      return yield* publishCurrent(id)
    }).pipe(exclusive)

  const ensureRemovable = (worktree: Worktree, owner: string | undefined) =>
    Effect.gen(function* () {
      const users = yield* findUsers(worktree.id).pipe(Effect.mapError(persistence("worktrees.remove")))
      if (users.some((thread) => isThreadBusy(thread.status))) {
        return yield* new WorktreeBusyError({ path: worktree.path, reason: "turn" })
      }
      const othersOpen = users.some(
        (thread) =>
          thread.id !== owner && thread.sideOf !== owner && thread.status !== "archived" && thread.settledAt === null,
      )
      if (owner !== undefined && othersOpen) {
        return yield* new WorktreeBusyError({ path: worktree.path, reason: "shared" })
      }
    })

  const mergedOnHost = (rootPath: string, branch: string) =>
    Effect.gen(function* () {
      const pullRequest = yield* sourceControl.branchPullRequest(rootPath, branch)
      if (pullRequest?.status !== "merged") return false
      const { head } = yield* sourceControl.pullRequestDetail(pullRequest.url)
      yield* git.run(rootPath, ["merge-base", "--is-ancestor", `refs/heads/${branch}`, head])
      return true
    }).pipe(Effect.orElseSucceed(() => false))

  const deleteIfMerged = (rootPath: string, worktree: Worktree) =>
    Effect.gen(function* () {
      if (!(yield* branchExists(rootPath, worktree.branch))) return
      const merged =
        (yield* isMerged(rootPath, worktree.branch, worktree.baseRef)) ||
        (yield* mergedOnHost(rootPath, worktree.branch))
      // FIXME: `git branch -d` checks against the root checkout's HEAD, which may not be the base ref
      if (merged) yield* git.run(rootPath, ["branch", "-D", worktree.branch])
    })

  const deleteMergedBranches = (rootPath: string, worktree: Worktree) =>
    worktree.repositories.length === 0
      ? Effect.ignore(deleteIfMerged(rootPath, worktree))
      : Effect.forEach(
          worktree.repositories,
          ({ path, baseRef }) =>
            Effect.ignore(requireRepository(path).pipe(Effect.andThen(deleteIfMerged(path, { ...worktree, baseRef })))),
          { discard: true },
        )

  const pruneMergedBranches = (rootPath: string, projectId: string) =>
    Effect.gen(function* () {
      const all = (yield* findAll(undefined)).filter((worktree) => worktree.projectId === projectId)
      const live = all.filter((worktree) => worktree.status !== "removed")
      const inUse = new Set(
        live.flatMap((worktree) => [
          worktree.branch,
          worktree.baseRef,
          ...worktree.repositories.map(({ baseRef }) => baseRef),
        ]),
      )
      const removed = new Map(
        all
          .filter((worktree) => worktree.status === "removed" && !inUse.has(worktree.branch))
          .map((worktree) => [worktree.branch, worktree]),
      )
      yield* Effect.forEach(removed.values(), (worktree) => deleteMergedBranches(rootPath, worktree), {
        discard: true,
      })
    })

  const deleteCheckout = (rootPath: string, worktree: Worktree, deleteBranch: DeleteBranch) =>
    Effect.gen(function* () {
      if ((yield* registeredCheckouts(rootPath)).some((registered) => registered.path === worktree.path)) {
        // FIXME: only a second `--force` removes a locked checkout
        yield* git.run(rootPath, ["worktree", "remove", "--force", "--force", worktree.path], { timeout: LONG_TIMEOUT })
      }
      yield* git.run(rootPath, ["worktree", "prune"])

      if (deleteBranch === "force" && (yield* branchExists(rootPath, worktree.branch))) {
        yield* git.run(rootPath, ["branch", "-D", worktree.branch])
      }
      if (deleteBranch !== "keep") yield* pruneMergedBranches(rootPath, worktree.projectId)
    })

  const deleteRepositoryBranches = (rootPath: string, worktree: Worktree, deleteBranch: DeleteBranch) =>
    Effect.gen(function* () {
      if (deleteBranch === "force") {
        for (const { path } of worktree.repositories) {
          if (!(yield* isRepository(path))) continue
          if (yield* branchExists(path, worktree.branch)) yield* git.run(path, ["branch", "-D", worktree.branch])
        }
      }
      if (deleteBranch !== "keep") yield* pruneMergedBranches(rootPath, worktree.projectId)
    })

  const deleteCheckouts = (rootPath: string, worktree: Worktree, deleteBranch: DeleteBranch) =>
    Effect.gen(function* () {
      const skipped = yield* removeCheckouts(worktree.path, worktree.repositories)
      yield* deleteRepositoryBranches(rootPath, worktree, deleteBranch).pipe(
        Effect.catchCause((cause) => Effect.logError("worktree branch deletion failed", cause)),
      )
      if (skipped.length === 0) return yield* fs.remove(worktree.path, { recursive: true, force: true })
      yield* events.publish({
        type: "worktree.removalSkipped",
        id: worktree.id,
        branch: worktree.branch,
        repositories: skipped,
      })
    })

  const deleteFiles = (rootPath: string, worktree: Worktree, deleteBranch: DeleteBranch) =>
    Effect.gen(function* () {
      if (worktree.repositories.length === 0) return yield* deleteCheckout(rootPath, worktree, deleteBranch)
      yield* deleteCheckouts(rootPath, worktree, deleteBranch)
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("worktree removal failed", cause).pipe(
          Effect.andThen(fs.exists(worktree.path)),
          Effect.flatMap((exists) => (exists ? setStatus(worktree.id, worktree.status) : Effect.void)),
        ),
      ),
      Effect.ignore,
      Effect.ensuring(Effect.sync(() => removals.delete(removalKey(worktree.projectId, worktree.branch)))),
    )

  const branchHead = (path: string, branch: string) =>
    git
      .run(path, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { okExitCodes: [1] })
      .pipe(Effect.map((output) => output.trim() || null))

  const archivedHeadOf = (worktree: Worktree, rootPath: string) =>
    worktree.repositories.length === 0
      ? branchHead(rootPath, worktree.branch)
      : Effect.forEach(worktree.repositories, ({ name, path }) =>
          branchHead(path, worktree.branch).pipe(
            Effect.orElseSucceed(() => null),
            Effect.map((head) => [name, head] as const),
          ),
        ).pipe(Effect.map((heads) => JSON.stringify(Object.fromEntries(heads.filter(([, head]) => head !== null)))))

  const removeWhileExclusive = (
    id: string,
    deleteBranch: DeleteBranch,
    owner?: string,
    { keepChanges = false, restorable = false }: RemoveOptions = {},
  ) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      if (worktree.status === "removed") return worktree
      yield* ensureRemovable(worktree, owner)
      yield* stopSetup(id)
      const stopped = yield* get(id)
      if (keepChanges && (yield* stateOf(stopped).pipe(Effect.orElseSucceed(() => "dirty" as const))) === "dirty")
        return stopped
      const { rootPath } = yield* projects.get(worktree.projectId)
      if (restorable) {
        const head = yield* archivedHeadOf(worktree, rootPath)
        yield* sql`UPDATE worktree SET archived_head = ${head} WHERE id = ${id}`.pipe(
          Effect.mapError(persistence("worktrees.remove")),
        )
      }
      const removed = yield* setStatus(id, "removed")
      const deletion = yield* Effect.forkDetach(deleteFiles(rootPath, stopped, deleteBranch))
      removals.set(removalKey(worktree.projectId, worktree.branch), deletion)
      return removed
    })

  const remove = (id: string, deleteBranch: DeleteBranch, owner?: string) =>
    exclusive(removeWhileExclusive(id, deleteBranch, owner))

  const stateOf = (worktree: Worktree) =>
    Effect.gen(function* () {
      if (!(yield* fs.exists(worktree.path))) return "missing"
      if (worktree.repositories.length > 0) return yield* stateOfRepositories(worktree)
      const status = yield* git.run(worktree.path, ["status", "--porcelain", "--untracked-files=normal"])
      return status.trim() === "" ? "clean" : "dirty"
    })

  const holdsOnly = (
    folder: string,
    expected: ReadonlyArray<string>,
    dir = "",
  ): Effect.Effect<boolean, PlatformError.PlatformError> =>
    Effect.gen(function* () {
      for (const entry of yield* fs.readDirectory(join(folder, dir))) {
        const name = childPath(dir, entry)
        if (expected.includes(name)) continue
        if (!expected.some((path) => isAncestor(name, path))) return false
        if (!(yield* holdsOnly(folder, expected, name))) return false
      }
      return true
    })

  const replacedLink = (folder: string, link: string) =>
    Effect.gen(function* () {
      if (yield* isLinkAt(join(folder, link))) return false
      return yield* fs.exists(join(folder, link))
    })

  const stateOfRepositories = (worktree: Worktree) =>
    Effect.gen(function* () {
      const names = worktree.repositories.map(({ name }) => name)
      const replacedLinks = yield* Effect.filter(worktree.links, (link) => replacedLink(worktree.path, link))
      if (replacedLinks.length > 0) return "dirty"
      if (!(yield* holdsOnly(worktree.path, [...names, ...worktree.links, ...worktree.setupEntries]))) return "dirty"
      const statuses = yield* Effect.forEach(
        names,
        (name) => git.run(join(worktree.path, name), ["status", "--porcelain", "--untracked-files=normal"]),
        { concurrency: "unbounded" },
      )
      return statuses.every((status) => status.trim() === "") ? "clean" : "dirty"
    })

  const checkoutOf = (worktree: Worktree) =>
    stateOf(worktree).pipe(
      Effect.map((state) => Option.some<WorktreeCheckout>({ id: worktree.id, state })),
      Effect.orElseSucceed(Option.none<WorktreeCheckout>),
    )

  const checkoutState = (id: string) => Effect.flatMap(get(id), stateOf)

  const checkouts = findAll(undefined).pipe(
    Effect.mapError(persistence("worktrees.checkouts")),
    Effect.flatMap((all) =>
      Effect.forEach(
        all.filter((worktree) => worktree.status !== "removed"),
        checkoutOf,
        { concurrency: 8 },
      ),
    ),
    Effect.map((states) => states.flatMap(Option.toArray)),
  )

  const changes = (id: string) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      if (worktree.status === "removed") return null
      if (worktree.repositories.length > 0) return yield* changesInRepositories(worktree)
      const mergeBase = git
        .run(worktree.path, ["merge-base", worktree.baseRef, "HEAD"])
        .pipe(Effect.map((output) => output.trim()))
      return yield* diffWorkingTree(worktree.path, mergeBase)
    }).pipe(Effect.provideContext(gitContext))

  const changesInRepositories = (worktree: Worktree) =>
    Effect.forEach(
      worktree.repositories,
      ({ name, baseRef }) => {
        const cwd = join(worktree.path, name)
        const mergeBase = git.run(cwd, ["merge-base", baseRef, "HEAD"]).pipe(Effect.map((output) => output.trim()))
        return diffWorkingTree(cwd, mergeBase, `${name}/`)
      },
      { concurrency: "unbounded" },
    ).pipe(Effect.map(joinChanges))

  const pullRequest = (id: string) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      if (worktree.repositories.length > 0) return null
      const { rootPath } = yield* projects.get(worktree.projectId)
      return yield* sourceControl.branchPullRequest(rootPath, worktree.branch)
    })

  const pullRequests = (id: string) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      const found = yield* Effect.forEach(
        worktree.repositories,
        ({ name, path }) =>
          requireRepository(path).pipe(
            Effect.andThen(sourceControl.branchPullRequest(path, worktree.branch)),
            Effect.map((open) => (open === null ? [] : [{ name, pullRequest: open }])),
            Effect.orElseSucceed(() => []),
          ),
        { concurrency: "unbounded" },
      )
      return found.flat()
    })

  const currentBranch = (projectId: string) =>
    projects.get(projectId).pipe(Effect.flatMap(({ rootPath }) => currentBranchAt(rootPath)))

  const branchesInRepositories = (repositories: ReadonlyArray<ProjectRepository>) =>
    Effect.forEach(
      repositories,
      ({ path }) => git.run(path, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"]),
      { concurrency: "unbounded" },
    ).pipe(Effect.map((outputs) => [...new Set(outputs.flatMap((output) => output.split("\n")))].filter(Boolean)))

  const branches = (projectId: string) =>
    Effect.gen(function* () {
      const repositories = yield* usableRepositories(projectId)
      return repositories.length > 0 ? yield* branchesInRepositories(repositories) : yield* branchesAtRoot(projectId)
    })

  const branchesAtRoot = (projectId: string) =>
    projects.get(projectId).pipe(
      Effect.flatMap(({ rootPath }) =>
        git.run(rootPath, [
          "for-each-ref",
          "--sort=-committerdate",
          "--format=%(refname)",
          "refs/heads",
          "refs/remotes/origin",
        ]),
      ),
      Effect.map((output) => {
        const refs = output.split("\n").filter((ref) => ref !== "" && ref !== "refs/remotes/origin/HEAD")
        const local = refs.flatMap((ref) => (ref.startsWith("refs/heads/") ? [ref.slice("refs/heads/".length)] : []))
        const remote = refs.flatMap((ref) => {
          const name = ref.startsWith("refs/remotes/origin/") ? ref.slice("refs/remotes/origin/".length) : null
          return name === null || local.includes(name) ? [] : [`origin/${name}`]
        })
        return [...local, ...remote]
      }),
    )

  const defaultBranch = (projectId: string) =>
    projects.get(projectId).pipe(
      Effect.flatMap(({ rootPath }) =>
        git.run(rootPath, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).pipe(
          Effect.map((output) => output.trim()),
          Effect.orElseSucceed(() => "main"),
        ),
      ),
    )

  const fastForwardDefaultBranch = (projectId: string, rootPath: string) =>
    Effect.gen(function* () {
      const upstream = (yield* git.run(rootPath, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"])).trim()
      const branch = `refs/heads/${upstream.slice("refs/remotes/origin/".length)}`
      const checkedOut = (yield* registeredCheckouts(rootPath)).find((candidate) => candidate.ref === branch)
      if (checkedOut === undefined) {
        yield* git.run(rootPath, ["fetch", "--quiet", ".", `${upstream}:${branch}`])
        return
      }
      if (checkedOut.path !== (yield* resolve(rootPath))) return
      const users = yield* findRootUsers(projectId).pipe(Effect.mapError(persistence("worktrees.fetch")))
      if (users.some((thread) => isThreadBusy(thread.status))) return
      if ((yield* git.run(rootPath, ["status", "--porcelain"])).trim() !== "") return
      yield* git.run(rootPath, ["merge", "--ff-only", "--quiet", upstream], { timeout: LONG_TIMEOUT })
    }).pipe(exclusive, Effect.ignore)

  const fetches = yield* Cache.makeWith(
    (projectId: string) =>
      Effect.gen(function* () {
        const { rootPath } = yield* projects.get(projectId)
        yield* git.remote(rootPath, ["fetch", "--quiet", "origin"])
        yield* fastForwardDefaultBranch(projectId, rootPath)
        return yield* Clock.currentTimeMillis
      }),
    { capacity: 64, timeToLive: (exit) => (Exit.isSuccess(exit) ? FETCH_INTERVAL : Duration.zero) },
  )

  const fetch = (projectId: string) => Cache.get(fetches, projectId)

  return Worktrees.of({
    list: findAll(undefined).pipe(Effect.mapError(persistence("worktrees.list"))),
    checkouts,
    checkoutState,
    get,
    create,
    addRepositories,
    createFromPullRequest,
    restore,
    checkout,
    checkoutPullRequest,
    remove,
    removeWhileExclusive,
    exclusive,
    changes,
    pullRequest,
    pullRequests,
    currentBranch,
    branches,
    defaultBranch,
    fetch,
    renameBranch,
    whenPrepared,
    stopSetup,
  })
})

export const layerWithSetupTiming = (setupTiming: SetupTiming) => Layer.effect(Worktrees, make(setupTiming))

export const layer = layerWithSetupTiming(SETUP_TIMING)

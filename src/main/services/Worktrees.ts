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
  Schedule,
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
  type PullRequest,
  type SetupNotice,
  ThreadStatus,
  Worktree,
  type WorktreeCheckout,
  type WorktreeStatus,
} from "../../shared/domain.ts"
import { scriptShell } from "../scriptShell.ts"
import { nowIso } from "./clock.ts"
import { NotFoundError, type PersistenceError, persistence, RootBusyError, WorktreeBusyError } from "./errors.ts"
import { Events } from "./Events.ts"
import { type CommandError, Git, LONG_TIMEOUT } from "./Git.ts"
import type { PullRequestHead } from "./GitHub.ts"
import { stopListenersIn } from "./Ports.ts"
import { SourceControl, type SourceControlError } from "./SourceControl.ts"
import { Projects } from "./Projects.ts"
import { readRepoConfigWithFallback, resolveSettleScript, resolveSetupScript } from "./projectConfig.ts"
import { Settings } from "./Settings.ts"
import { diffWorkingTree } from "./workingTree.ts"

interface CreateWorktree {
  readonly projectId: string
  readonly branch: string
  readonly baseRef: string
  readonly startPoint?: string
  readonly workingTree?: string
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
  readonly logFlushInterval?: Duration.Input
  readonly logFlushBytes?: number
}

export const SETUP_TIMING: SetupTiming = {
  timeout: "60 seconds",
  forceKillAfter: "3 seconds",
  outputDrainTimeout: "1 second",
  logFlushInterval: "250 millis",
  logFlushBytes: 16 * 1024,
}
export const FETCH_INTERVAL: Duration.Input = "5 minutes"
const GIT_BASH_MISSING =
  "Setup scripts on Windows run in Git Bash, which comes with Git for Windows. Install it from https://git-scm.com, then try again."

type Failure = PersistenceError | NotFoundError | CommandError

export class Worktrees extends Context.Service<
  Worktrees,
  {
    readonly list: Effect.Effect<ReadonlyArray<Worktree>, PersistenceError>
    readonly checkouts: Effect.Effect<ReadonlyArray<WorktreeCheckout>, PersistenceError>
    readonly checkoutState: (id: string) => Effect.Effect<CheckoutState, Failure | PlatformError.PlatformError>
    readonly get: (id: string) => Effect.Effect<Worktree, PersistenceError | NotFoundError>
    readonly create: (input: CreateWorktree) => Effect.Effect<Worktree, Failure>
    readonly createFromPullRequest: (projectId: string, head: PullRequestHead) => Effect.Effect<Worktree, Failure>
    readonly restore: (id: string) => Effect.Effect<Worktree, Failure>
    readonly headOf: (id: string) => Effect.Effect<string | null, PersistenceError | NotFoundError>
    readonly fetchCommit: (
      projectId: string,
      commit: string,
    ) => Effect.Effect<boolean, PersistenceError | NotFoundError>
    readonly adoptRemoved: (worktree: Worktree, head: string) => Effect.Effect<void, Failure>
    readonly checkout: (projectId: string, ref: string, owner: string) => Effect.Effect<void, Failure | RootBusyError>
    readonly checkoutPullRequest: (
      projectId: string,
      head: PullRequestHead,
      owner: string,
    ) => Effect.Effect<void, Failure | RootBusyError>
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
    readonly renameBranch: (id: string, branch: string) => Effect.Effect<Worktree, Failure>
    readonly changes: (id: string) => Effect.Effect<Changes | null, Failure | PlatformError.PlatformError>
    readonly pullRequest: (
      id: string,
    ) => Effect.Effect<PullRequest | null, PersistenceError | NotFoundError | SourceControlError | Schema.SchemaError>
    readonly currentBranch: (projectId: string) => Effect.Effect<string, Failure>
    readonly branches: (projectId: string) => Effect.Effect<ReadonlyArray<string>, Failure>
    readonly defaultBranch: (projectId: string) => Effect.Effect<string, PersistenceError | NotFoundError>
    readonly fetch: (projectId: string) => Effect.Effect<number, Failure>
    readonly whenPrepared: (id: string) => Effect.Effect<Worktree, PersistenceError | NotFoundError>
    readonly stopSetup: (id: string) => Effect.Effect<void>
    readonly retrySetup: (id: string) => Effect.Effect<Worktree, PersistenceError | NotFoundError>
    readonly runSettleScript: (id: string) => Effect.Effect<void>
  }
>()("hinacode/Worktrees") {}

const checkoutsDir = (rootPath: string, worktreeRoot: string | null) =>
  join(worktreeRoot ?? join(dirname(rootPath), ".hinacode-worktrees"), basename(rootPath))

const checkoutPath = (checkouts: string, branch: string, id: string) =>
  join(checkouts, `${branch.replaceAll("/", "-")}-${id.slice(0, 8)}`)

export const forkPullRequestBranch = (number: number) => `hinacode/pr-${number}`

const COMMIT = /^[0-9a-f]{40,64}$/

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

const make = Effect.fnUntraced(function* (setupTiming: SetupTiming) {
  const sql = yield* SqlClient.SqlClient
  const projects = yield* Projects
  const git = yield* Git
  const sourceControl = yield* SourceControl
  const events = yield* Events
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const fs = yield* FileSystem.FileSystem
  const settings = yield* Settings
  const resolve = (path: string) => fs.realPath(path).pipe(Effect.orElseSucceed(() => path))
  const gitContext = yield* Effect.context<Git | FileSystem.FileSystem>()

  const findAll = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Worktree,
    execute: () => sql`
      SELECT id, project_id, path, branch, base_ref, status, created_at,
        CASE status WHEN 'removed' THEN '' ELSE setup_log END AS setup_log
      FROM worktree ORDER BY created_at
    `,
  })
  const findActivePaths = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ id: Schema.String, path: Schema.String }),
    execute: () => sql`SELECT id, path FROM worktree WHERE status != 'removed' ORDER BY created_at`,
  })
  const findProjectBranches = SqlSchema.findAll({
    Request: Schema.String,
    Result: Schema.Struct({ branch: Schema.String, baseRef: Schema.String, status: Worktree.fields.status }),
    execute: (projectId) => sql`SELECT branch, base_ref, status FROM worktree WHERE project_id = ${projectId}`,
  })
  const findById = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Worktree,
    execute: (id) => sql`SELECT * FROM worktree WHERE id = ${id}`,
  })
  const findByPath = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Worktree,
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

  const registeredCheckouts = (rootPath: string) =>
    git.run(rootPath, ["worktree", "list", "--porcelain", "-z"]).pipe(Effect.map(parseCheckouts))

  const branchExists = (rootPath: string, branch: string) =>
    git
      .run(rootPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { okExitCodes: [1] })
      .pipe(Effect.map((output) => output.trim() !== ""))

  const isMerged = (rootPath: string, branch: string, baseRef: string) =>
    git.run(rootPath, ["branch", "--merged", baseRef, "--format=%(refname:short)"]).pipe(
      Effect.map((output) => output.split("\n").includes(branch)),
      Effect.orElseSucceed(() => false),
    )

  const logFlushInterval = setupTiming.logFlushInterval ?? SETUP_TIMING.logFlushInterval!
  const logFlushIntervalMs = Duration.toMillis(Duration.fromInputUnsafe(logFlushInterval))
  const logFlushBytes = setupTiming.logFlushBytes ?? SETUP_TIMING.logFlushBytes!

  const makeLogCoalescer = (id: string) => {
    const flushLock = Semaphore.makeUnsafe(1)
    let pending: Array<string> = []
    let pendingLength = 0
    let lastFlushedAt: number | undefined
    const flush = flushLock.withPermit(
      Effect.uninterruptible(
        Effect.gen(function* () {
          if (pending.length === 0) return
          const chunk = pending.join("")
          pending = []
          pendingLength = 0
          lastFlushedAt = yield* Clock.currentTimeMillis
          yield* appendLog(id, chunk)
        }),
      ),
    )
    const push = (chunk: string) =>
      Effect.gen(function* () {
        if (chunk === "") return
        pending.push(chunk)
        pendingLength += chunk.length
        const now = yield* Clock.currentTimeMillis
        if (
          lastFlushedAt === undefined ||
          pendingLength >= logFlushBytes ||
          now - lastFlushedAt >= logFlushIntervalMs
        ) {
          yield* flush
        }
      })
    return { push, flush }
  }

  const runSetupScript = (worktree: Worktree, project: Project, script: string) =>
    Effect.gen(function* () {
      const shell = yield* Effect.promise(scriptShell)
      if (shell === undefined) {
        yield* appendLog(worktree.id, `${GIT_BASH_MISSING}\n`)
        return -1
      }
      const handle = yield* spawner.spawn(
        ChildProcess.make(shell, ["-lc", script], {
          cwd: worktree.path,
          env: {
            HINACODE_ROOT_PATH: project.rootPath,
            HINACODE_WORKTREE_PATH: worktree.path,
            HINACODE_BRANCH: worktree.branch,
          },
          extendEnv: true,
          stdin: "ignore",
          forceKillAfter: setupTiming.forceKillAfter,
        }),
      )
      const coalescer = makeLogCoalescer(worktree.id)
      const flusher = yield* coalescer.flush.pipe(Effect.schedule(Schedule.spaced(logFlushInterval)), Effect.forkScoped)
      const logging = yield* handle.all.pipe(
        Stream.decodeText(),
        Stream.runForEach(coalescer.push),
        Effect.ensuring(Fiber.interrupt(flusher).pipe(Effect.andThen(coalescer.flush), Effect.ignore)),
        Effect.forkScoped,
      )
      const exitCode = yield* handle.exitCode
      const drained = yield* Fiber.join(logging).pipe(Effect.timeoutOption(setupTiming.outputDrainTimeout))
      if (Option.isNone(drained)) {
        yield* Fiber.interrupt(logging)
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
      const repoConfig = yield* readRepoConfigWithFallback(fs, worktree.path, project.rootPath)
      const script = resolveSetupScript(project, repoConfig)
      if (!script) return yield* setStatus(worktree.id, "ready")
      const finished = yield* runSetupScript(worktree, project, script).pipe(Effect.timeoutOption(setupTiming.timeout))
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

  const retrySetup = (id: string) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      if (worktree.status === "preparing") return worktree
      if (worktree.status === "removed") return worktree
      if (!(yield* fs.exists(worktree.path).pipe(Effect.orElseSucceed(() => false)))) return worktree
      const project = yield* projects.get(worktree.projectId)
      yield* sql`UPDATE worktree SET status = 'preparing', setup_log = '' WHERE id = ${id}`.pipe(
        Effect.mapError(persistence("worktrees.retrySetup")),
      )
      const preparing: Worktree = { ...worktree, status: "preparing", setupLog: "" }
      yield* events.publish({ type: "worktree.updated", worktree: preparing })
      setups.set(id, yield* Effect.forkDetach(setup(preparing, project)))
      return preparing
    }).pipe(exclusive)

  const runSettleScript = (id: string) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      if (worktree.status === "removed") return
      if (!(yield* fs.exists(worktree.path).pipe(Effect.orElseSucceed(() => false)))) return
      const project = yield* projects.get(worktree.projectId)
      const repoConfig = yield* readRepoConfigWithFallback(fs, worktree.path, project.rootPath)
      const script = resolveSettleScript(repoConfig)
      if (!script) return
      const shell = yield* Effect.promise(scriptShell)
      if (shell === undefined) return
      const handle = yield* spawner.spawn(
        ChildProcess.make(shell, ["-lc", script], {
          cwd: worktree.path,
          env: {
            HINACODE_ROOT_PATH: project.rootPath,
            HINACODE_WORKTREE_PATH: worktree.path,
            HINACODE_BRANCH: worktree.branch,
          },
          extendEnv: true,
          stdin: "ignore",
          forceKillAfter: setupTiming.forceKillAfter,
        }),
      )
      yield* handle.exitCode.pipe(Effect.timeoutOption("30 seconds"))
    }).pipe(
      Effect.scoped,
      Effect.catchCause((cause) => Effect.logWarning("worktree settle script failed", id, cause)),
    )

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

  const worktreeAddArgs = (rootPath: string, path: string, { branch, baseRef, startPoint }: CreateWorktree) =>
    Effect.gen(function* () {
      if (yield* branchExists(rootPath, branch)) return ["worktree", "add", path, branch]
      if (startPoint !== undefined) return ["worktree", "add", "-b", branch, path, startPoint]
      // FIXME: forking from `origin/main` makes it the upstream, and a plain `git push` then fails
      return ["worktree", "add", "--no-track", "-b", branch, path, baseRef]
    })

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

      const worktree: Worktree = {
        id,
        projectId: project.id,
        path: yield* resolve(path),
        branch,
        baseRef: input.baseRef,
        status: "preparing",
        setupLog: "",
        createdAt: yield* nowIso,
      }
      yield* sql`INSERT INTO worktree ${sql.insert(worktree)}`.pipe(Effect.mapError(persistence("worktrees.create")))
      yield* events.publish({ type: "worktree.updated", worktree })
      setups.set(worktree.id, yield* Effect.forkDetach(setup(worktree, project)))
      return worktree
    }).pipe(exclusive)

  const archivedHead = (id: string) =>
    sql<{ readonly head: string | null }>`SELECT archived_head AS head FROM worktree WHERE id = ${id}`.pipe(
      Effect.mapError(persistence("worktrees.restore")),
      Effect.map(([row]) => row?.head ?? null),
    )

  const branchAt = (rootPath: string, { id, branch }: Worktree, head: string) =>
    Effect.gen(function* () {
      if (!(yield* branchExists(rootPath, branch))) return branch
      const ref = `refs/heads/${branch}`
      const contains = (descendant: string, ancestor: string) =>
        git
          .run(rootPath, ["rev-list", "--count", ancestor, `^${descendant}`])
          .pipe(Effect.map((missing) => missing.trim() === "0"))
      const isCheckedOut = (yield* registeredCheckouts(rootPath)).some((checkout) => checkout.ref === ref)
      if (!isCheckedOut && (yield* contains(ref, head))) return branch
      if (isCheckedOut || !(yield* contains(head, ref))) return `${branch}-${id.slice(0, 5)}`
      yield* git.run(rootPath, ["branch", "--force", branch, head])
      return branch
    })

  const restoreWhileExclusive = (id: string) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      const head = yield* archivedHead(id)
      const present = fs.exists(worktree.path).pipe(Effect.orElseSucceed(() => true))
      if (worktree.status === "removed" ? head === null : yield* present) return worktree
      const project = yield* projects.get(worktree.projectId)
      const rootPath = yield* resolve(project.rootPath)
      yield* git.run(rootPath, ["worktree", "prune"])
      const source =
        head === null ? worktree : { ...worktree, branch: yield* branchAt(rootPath, worktree, head), startPoint: head }
      yield* git.run(rootPath, yield* worktreeAddArgs(rootPath, worktree.path, source), { timeout: LONG_TIMEOUT })
      yield* sql`UPDATE worktree SET archived_head = NULL, branch = ${source.branch} WHERE id = ${id}`.pipe(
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
      const head = yield* archivedHead(id)
      if (head !== null) yield* fetchCommit(projectId, head)
      return yield* exclusive(restoreWhileExclusive(id))
    })

  const headOf = (id: string) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      if (worktree.status === "removed") return yield* archivedHead(id)
      const output = yield* git
        .run(worktree.path, ["rev-parse", "--verify", "--quiet", "HEAD"])
        .pipe(Effect.orElseSucceed(() => ""))
      return output.trim() || null
    })

  const fetchCommit = (projectId: string, commit: string) =>
    Effect.gen(function* () {
      if (!COMMIT.test(commit)) return false
      const { rootPath } = yield* projects.get(projectId)
      const isHere = git.run(rootPath, ["cat-file", "-e", `${commit}^{commit}`]).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
      if (yield* isHere) return true
      yield* Effect.ignore(git.remote(rootPath, ["fetch", "--quiet", "origin", commit]))
      return yield* isHere
    })

  const adoptRemoved = (worktree: Worktree, head: string) =>
    Effect.gen(function* () {
      const { rootPath } = yield* projects.get(worktree.projectId)
      const root = yield* resolve(rootPath)
      const { worktreeRoot } = yield* settings.get
      const checkouts = checkoutsDir(root, worktreeRoot === null ? null : yield* resolve(worktreeRoot))
      yield* sql`INSERT INTO worktree ${sql.insert({
        ...worktree,
        path: checkoutPath(checkouts, worktree.branch, worktree.id),
        status: "removed",
        setupLog: "",
        archivedHead: head,
      })}`.pipe(Effect.mapError(persistence("worktrees.adopt")))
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
      const { branch, startPoint } = yield* fetchPullRequest(rootPath, head)
      const args = (yield* branchExists(rootPath, branch)) ? [branch] : ["-c", branch, startPoint]
      yield* switchRoot(projectId, rootPath, owner, args)
    })

  const renameBranch = (id: string, branch: string) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      const { rootPath } = yield* projects.get(worktree.projectId)
      yield* git.run(rootPath, ["branch", "-m", worktree.branch, branch])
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

  const deleteIfMerged = (rootPath: string, worktree: Pick<Worktree, "branch" | "baseRef">) =>
    Effect.gen(function* () {
      if (!(yield* branchExists(rootPath, worktree.branch))) return
      const merged =
        (yield* isMerged(rootPath, worktree.branch, worktree.baseRef)) ||
        (yield* mergedOnHost(rootPath, worktree.branch))
      // FIXME: `git branch -d` checks against the root checkout's HEAD, which may not be the base ref
      if (merged) yield* git.run(rootPath, ["branch", "-D", worktree.branch])
    })

  const pruneMergedBranches = (rootPath: string, projectId: string) =>
    Effect.gen(function* () {
      const all = yield* findProjectBranches(projectId)
      const live = all.filter((worktree) => worktree.status !== "removed")
      const inUse = new Set(live.flatMap((worktree) => [worktree.branch, worktree.baseRef]))
      const removed = new Map(
        all
          .filter((worktree) => worktree.status === "removed" && !inUse.has(worktree.branch))
          .map((worktree) => [worktree.branch, worktree]),
      )
      yield* Effect.forEach(removed.values(), (worktree) => Effect.ignore(deleteIfMerged(rootPath, worktree)), {
        discard: true,
      })
    })

  const deleteFiles = (rootPath: string, worktree: Worktree, deleteBranch: DeleteBranch) =>
    Effect.gen(function* () {
      yield* stopListenersIn(worktree.path)
      if ((yield* registeredCheckouts(rootPath)).some((registered) => registered.path === worktree.path)) {
        // FIXME: only a second `--force` removes a locked checkout
        yield* git.run(rootPath, ["worktree", "remove", "--force", "--force", worktree.path], { timeout: LONG_TIMEOUT })
      }
      yield* git.run(rootPath, ["worktree", "prune"])

      if (deleteBranch === "force" && (yield* branchExists(rootPath, worktree.branch))) {
        yield* git.run(rootPath, ["branch", "-D", worktree.branch])
      }
      if (deleteBranch !== "keep") yield* pruneMergedBranches(rootPath, worktree.projectId)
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
        const head = yield* git
          .run(rootPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${worktree.branch}`], { okExitCodes: [1] })
          .pipe(Effect.map((output) => output.trim() || null))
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

  const stateOf = (worktree: Pick<Worktree, "path">) =>
    Effect.gen(function* () {
      if (!(yield* fs.exists(worktree.path))) return "missing"
      const status = yield* git.run(worktree.path, ["status", "--porcelain", "--untracked-files=normal"])
      return status.trim() === "" ? "clean" : "dirty"
    })

  const checkoutOf = (worktree: Pick<Worktree, "id" | "path">) =>
    stateOf(worktree).pipe(
      Effect.map((state) => Option.some<WorktreeCheckout>({ id: worktree.id, state })),
      Effect.orElseSucceed(Option.none<WorktreeCheckout>),
    )

  const checkoutState = (id: string) => Effect.flatMap(get(id), stateOf)

  const checkouts = findActivePaths(undefined).pipe(
    Effect.mapError(persistence("worktrees.checkouts")),
    Effect.flatMap((active) => Effect.forEach(active, checkoutOf, { concurrency: 8 })),
    Effect.map((states) => states.flatMap(Option.toArray)),
  )

  const changes = (id: string) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      if (worktree.status === "removed") return null
      const mergeBase = git
        .run(worktree.path, ["merge-base", worktree.baseRef, "HEAD"])
        .pipe(Effect.map((output) => output.trim()))
      return yield* diffWorkingTree(worktree.path, mergeBase)
    }).pipe(Effect.provideContext(gitContext))

  const pullRequest = (id: string) =>
    Effect.gen(function* () {
      const worktree = yield* get(id)
      const { rootPath } = yield* projects.get(worktree.projectId)
      return yield* sourceControl.branchPullRequest(rootPath, worktree.branch)
    })

  const currentBranch = (projectId: string) =>
    Effect.gen(function* () {
      const { rootPath } = yield* projects.get(projectId)
      const branch = (yield* git.run(rootPath, ["rev-parse", "--abbrev-ref", "HEAD"])).trim()
      if (branch !== "HEAD") return branch
      return (yield* git.run(rootPath, ["rev-parse", "HEAD"])).trim()
    })

  const branches = (projectId: string) =>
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
    createFromPullRequest,
    restore,
    headOf,
    fetchCommit,
    adoptRemoved,
    checkout,
    checkoutPullRequest,
    remove,
    removeWhileExclusive,
    exclusive,
    changes,
    pullRequest,
    currentBranch,
    branches,
    defaultBranch,
    fetch,
    renameBranch,
    whenPrepared,
    stopSetup,
    retrySetup,
    runSettleScript,
  })
})

export const layerWithSetupTiming = (setupTiming: SetupTiming) => Layer.effect(Worktrees, make(setupTiming))

export const layer = layerWithSetupTiming(SETUP_TIMING)

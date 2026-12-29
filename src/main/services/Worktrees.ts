import { randomUUID } from "node:crypto"
import { basename, dirname, join, normalize } from "node:path"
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
  type Thread,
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
import {
  BranchTakenError,
  NotFoundError,
  type PersistenceError,
  persistence,
  RootBusyError,
  WorktreeBusyError,
  WorktreesChangingError,
  WorktreeUnreachableError,
} from "./errors.ts"
import { Events } from "./Events.ts"
import { CommandError, Git, LONG_TIMEOUT } from "./Git.ts"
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
type CheckoutFailure = Failure | WorktreesChangingError

export class Worktrees extends Context.Service<
  Worktrees,
  {
    readonly list: Effect.Effect<ReadonlyArray<Worktree>, PersistenceError>
    readonly checkouts: Effect.Effect<ReadonlyArray<WorktreeCheckout>, PersistenceError>
    readonly checkoutState: (id: string) => Effect.Effect<CheckoutState, Failure | PlatformError.PlatformError>
    readonly get: (id: string) => Effect.Effect<Worktree, PersistenceError | NotFoundError>
    readonly create: (input: CreateWorktree) => Effect.Effect<Worktree, CheckoutFailure>
    readonly createFromPullRequest: (
      projectId: string,
      head: PullRequestHead,
    ) => Effect.Effect<Worktree, CheckoutFailure>
    readonly restore: (id: string) => Effect.Effect<Worktree, CheckoutFailure | BranchTakenError>
    readonly headOf: (id: string) => Effect.Effect<string | null, PersistenceError | NotFoundError>
    readonly fetchCommit: (
      projectId: string,
      commit: string,
    ) => Effect.Effect<boolean, PersistenceError | NotFoundError>
    readonly adoptRemoved: (worktree: Worktree, head: string) => Effect.Effect<void, Failure>
    readonly checkout: (
      projectId: string,
      ref: string,
      owner: string,
    ) => Effect.Effect<Worktree | null, CheckoutFailure | RootBusyError | WorktreeUnreachableError>
    readonly checkoutPullRequest: (
      projectId: string,
      head: PullRequestHead,
      owner: string,
    ) => Effect.Effect<Worktree | null, CheckoutFailure | RootBusyError | WorktreeUnreachableError>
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
    readonly takenBranches: (projectId: string) => Effect.Effect<ReadonlyArray<string>, CheckoutFailure>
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

const HEADS = "refs/heads/"

const ENGLISH = { LC_ALL: "C" }

const RECORD_GONE =
  /^fatal: (?:Invalid path|failed to read|could not create directory of) '?(?:.*\/)?worktrees(?:\/[^/]+){0,2}'?: No such file or directory\s*$/m
// FIXME: git reports an empty `commondir` with the error left from an earlier call, so these are ones that reading a file cannot cause
const RECORD_HALF_WRITTEN =
  /^fatal: failed to read (?:.*\/)?worktrees\/[^/]+\/commondir: (?:Success|No error|Undefined error: 0|Numerical result out of range|Result too large|Inappropriate ioctl for device)\s*$/m

const isRecordChanged = (error: unknown): error is CommandError =>
  error instanceof CommandError && (RECORD_GONE.test(error.stderr) || RECORD_HALF_WRITTEN.test(error.stderr))

// FIXME: git reads the records of all worktrees and stops when another git is adding or removing one of them
const besideWorktreeChanges = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({ while: isRecordChanged, schedule: Schedule.exponential("10 millis"), times: 6 }),
    Effect.catchIf(isRecordChanged, (error) =>
      Effect.logWarning("git worktree records kept changing", error).pipe(
        Effect.andThen(Effect.fail(new WorktreesChangingError())),
      ),
    ),
  )

const refusedFor = (error: CommandError) => {
  const path = /(?:used by worktree|checked out) at '(.+)'/.exec(error.stderr)?.[1]
  return path === undefined ? undefined : normalize(path)
}

const forkedBranch = ({ id, branch }: Pick<Worktree, "id" | "branch">) => `${branch}-${id.slice(0, 5)}`

const COMMIT = /^[0-9a-f]{40,64}$/

const removalKey = (projectId: string, branch: string) => `${projectId}\0${branch}`

const parseCheckouts = (output: string) =>
  output
    .split("\0\0")
    .map((record) => {
      const fields = record.split("\0")
      const value = (key: string) => fields.find((field) => field.startsWith(`${key} `))?.slice(key.length + 1)
      const has = (key: string) => fields.some((field) => field === key || field.startsWith(`${key} `))
      return {
        path: value("worktree") ?? "",
        ref: value("branch") ?? null,
        locked: has("locked"),
        prunable: has("prunable"),
      }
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
    execute: (projectId) =>
      sql`SELECT branch, base_ref, status FROM worktree WHERE project_id = ${projectId} ORDER BY created_at`,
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
    git
      .run(rootPath, ["worktree", "list", "--porcelain", "-z"], { env: ENGLISH })
      .pipe(besideWorktreeChanges, Effect.map(parseCheckouts))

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
          const batch = pending
          const batchLength = pendingLength
          const chunk = batch.join("")
          pending = []
          pendingLength = 0
          yield* appendLog(id, chunk).pipe(
            Effect.tapError(() =>
              Effect.sync(() => {
                pending = [...batch, ...pending]
                pendingLength += batchLength
              }),
            ),
          )
          lastFlushedAt = yield* Clock.currentTimeMillis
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
      const flusher = yield* coalescer.flush.pipe(
        Effect.catchCause((cause) => Effect.logWarning("worktree setup log flush failed", cause)),
        Effect.schedule(Schedule.spaced(logFlushInterval)),
        Effect.forkScoped,
      )
      const logging = yield* handle.all.pipe(
        Stream.decodeText(),
        Stream.runForEach(coalescer.push),
        Effect.andThen(Fiber.interrupt(flusher)),
        Effect.andThen(coalescer.flush),
        Effect.onInterrupt(() => Fiber.interrupt(flusher).pipe(Effect.andThen(coalescer.flush), Effect.ignore)),
        Effect.forkScoped,
      )
      const exitCode = yield* handle.exitCode
      const drained = yield* Fiber.join(logging).pipe(Effect.timeoutOption(setupTiming.outputDrainTimeout))
      if (Option.isNone(drained)) {
        yield* Fiber.interrupt(logging)
        yield* coalescer.flush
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
      while (true) {
        const running = setups.get(id)
        if (running === undefined) break
        yield* Fiber.await(running)
        if (setups.get(id) === running) setups.delete(id)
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

  const addWorktree = (rootPath: string, path: string, source: CreateWorktree) =>
    worktreeAddArgs(rootPath, path, source).pipe(
      Effect.flatMap((args) => git.run(rootPath, args, { timeout: LONG_TIMEOUT, env: ENGLISH })),
      besideWorktreeChanges,
    )

  const checkoutsOf = (rootPath: string) =>
    Effect.gen(function* () {
      const { worktreeRoot } = yield* settings.get
      return checkoutsDir(rootPath, worktreeRoot === null ? null : yield* resolve(worktreeRoot))
    })

  const addCheckout = (input: CreateWorktree, refused: boolean) =>
    Effect.gen(function* () {
      const project = yield* projects.get(input.projectId)
      const removal = removals.get(removalKey(project.id, input.branch))
      if (removal) yield* Fiber.await(removal)
      // FIXME: git reports checkouts by their resolved path
      const rootPath = yield* resolve(project.rootPath)
      const checkouts = yield* checkoutsOf(rootPath)
      const id = randomUUID()
      const checkout = refused ? ({ _tag: "taken" } as const) : yield* findCheckout(rootPath, checkouts, input.branch)
      const branch = checkout._tag === "taken" ? forkedBranch({ id, branch: input.branch }) : input.branch
      const path = checkout._tag === "orphan" ? checkout.path : checkoutPath(checkouts, branch, id)
      if (checkout._tag !== "orphan") {
        const startPoint = checkout._tag === "taken" ? (input.startPoint ?? input.branch) : input.startPoint
        yield* addWorktree(rootPath, path, { ...input, branch, startPoint })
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
    })

  const create = (input: CreateWorktree) =>
    addCheckout(input, false).pipe(
      Effect.catchIf(
        (error) => error._tag === "CommandError" && refusedFor(error) !== undefined,
        () => addCheckout(input, true),
      ),
      exclusive,
    )

  const archivedHead = (id: string) =>
    sql<{ readonly head: string | null }>`SELECT archived_head AS head FROM worktree WHERE id = ${id}`.pipe(
      Effect.mapError(persistence("worktrees.restore")),
      Effect.map(([row]) => row?.head ?? null),
    )

  const holderOf = (rootPath: string, { branch, path }: Worktree) =>
    registeredCheckouts(rootPath).pipe(
      Effect.map(
        (all) =>
          all.find((checkout) => checkout.ref === `${HEADS}${branch}` && normalize(checkout.path) !== path)?.path,
      ),
    )

  const branchAt = (rootPath: string, worktree: Worktree, head: string) =>
    Effect.gen(function* () {
      const { branch } = worktree
      if (!(yield* branchExists(rootPath, branch))) return branch
      const ref = `refs/heads/${branch}`
      const contains = (descendant: string, ancestor: string) =>
        git
          .run(rootPath, ["rev-list", "--count", ancestor, `^${descendant}`])
          .pipe(Effect.map((missing) => missing.trim() === "0"))
      const isCheckedOut = (yield* holderOf(rootPath, worktree)) !== undefined
      if (!isCheckedOut && (yield* contains(ref, head))) return branch
      if (isCheckedOut || !(yield* contains(head, ref))) return forkedBranch(worktree)
      yield* git.run(rootPath, ["branch", "--force", branch, head], { env: ENGLISH }).pipe(besideWorktreeChanges)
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
      const add = (source: CreateWorktree) =>
        addWorktree(rootPath, worktree.path, source).pipe(Effect.as(source.branch))
      const branch = yield* Effect.gen(function* () {
        if (head !== null) {
          return yield* add({ ...worktree, branch: yield* branchAt(rootPath, worktree, head), startPoint: head })
        }
        const holder = yield* holderOf(rootPath, worktree)
        if (holder !== undefined) return yield* new BranchTakenError({ branch: worktree.branch, path: holder })
        return yield* add(worktree)
      }).pipe(
        Effect.catchTag("CommandError", (error) =>
          Effect.gen(function* () {
            const path = refusedFor(error)
            if (path === undefined) return yield* error
            if (head === null) return yield* new BranchTakenError({ branch: worktree.branch, path })
            return yield* add({ ...worktree, branch: forkedBranch(worktree), startPoint: head })
          }),
        ),
      )
      yield* sql`UPDATE worktree SET archived_head = NULL, branch = ${branch} WHERE id = ${id}`.pipe(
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
      const checkouts = yield* checkoutsOf(root)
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

  const otherCheckouts = (rootPath: string) =>
    Effect.gen(function* () {
      const root = (yield* git.run(rootPath, ["rev-parse", "--show-toplevel"])).trim()
      return (yield* registeredCheckouts(rootPath))
        .filter(({ path }) => path !== root)
        .map((checkout) => ({ ...checkout, path: normalize(checkout.path) }))
    })

  const isDeleted = (rootPath: string, path: string) =>
    Effect.gen(function* () {
      const parent = dirname(path)
      if (parent === checkoutsDir(rootPath, null)) return true
      // FIXME: an unmounted drive leaves an empty mount point or none, which looks like a deleted worktree
      const siblings = yield* fs.readDirectory(parent).pipe(Effect.option)
      if (Option.isNone(siblings)) return false
      return siblings.value.length > 0 || parent === (yield* checkoutsOf(rootPath))
    })

  const recordExisting = (projectId: string, rootPath: string, path: string, branch: string) =>
    Effect.gen(function* () {
      const recorded = yield* findByPath(path).pipe(Effect.mapError(persistence("worktrees.checkout")))
      if (Option.isSome(recorded)) {
        const { id, status, branch: before } = recorded.value
        if (status !== "removed" && before === branch) return recorded.value
        yield* sql`
          UPDATE worktree SET branch = ${branch}, status = ${status === "removed" ? "ready" : status}, archived_head = NULL
          WHERE id = ${id}
        `.pipe(Effect.mapError(persistence("worktrees.checkout")))
        return yield* publishCurrent(id)
      }
      const worktree: Worktree = {
        id: randomUUID(),
        projectId,
        path,
        branch,
        baseRef: yield* defaultBranch(projectId),
        status: "ready",
        setupLog: "",
        createdAt: yield* nowIso,
      }
      const external = dirname(path) === (yield* checkoutsOf(rootPath)) ? 0 : 1
      yield* sql`INSERT INTO worktree ${sql.insert({ ...worktree, external })}`.pipe(
        Effect.mapError(persistence("worktrees.checkout")),
      )
      yield* events.publish({ type: "worktree.updated", worktree })
      return worktree
    })

  const existingAt = (projectId: string, rootPath: string, path: string, branch: string) =>
    Effect.gen(function* () {
      const recorded = yield* findByPath(path).pipe(Effect.mapError(persistence("worktrees.checkout")))
      const removal = Option.match(recorded, {
        onNone: () => undefined,
        onSome: (worktree) => removals.get(removalKey(worktree.projectId, worktree.branch)),
      })
      if (removal) yield* Fiber.await(removal)
      if (yield* fs.exists(path).pipe(Effect.orElseSucceed(() => true))) {
        return yield* recordExisting(projectId, rootPath, path, branch)
      }
      const registered = (yield* otherCheckouts(rootPath)).find((checkout) => checkout.path === path)
      if (registered === undefined) return null
      const unreachable = new WorktreeUnreachableError({ branch, path })
      if (registered.locked || !(yield* isDeleted(rootPath, path))) return yield* unreachable
      yield* git.run(rootPath, ["worktree", "remove", path], { env: ENGLISH }).pipe(
        besideWorktreeChanges,
        Effect.catchTag("CommandError", () => Effect.fail(unreachable)),
      )
      return null
    })

  const switchRoot = (
    projectId: string,
    projectRoot: string,
    owner: string,
    branch: string,
    args: ReadonlyArray<string>,
  ) =>
    Effect.gen(function* () {
      const rootPath = yield* resolve(projectRoot)
      const holder = (yield* otherCheckouts(rootPath)).find(({ ref }) => ref === `${HEADS}${branch}`)
      const existing = holder && (yield* existingAt(projectId, rootPath, holder.path, branch))
      if (existing) return existing
      const users = yield* findRootUsers(projectId).pipe(Effect.mapError(persistence("worktrees.checkout")))
      if (users.some((thread) => thread.id !== owner && isThreadBusy(thread.status))) {
        return yield* new RootBusyError({ path: rootPath })
      }
      const switchBranch = git
        .run(rootPath, ["switch", ...args], { timeout: LONG_TIMEOUT, env: ENGLISH })
        .pipe(besideWorktreeChanges, Effect.as(null))
      return yield* switchBranch.pipe(
        Effect.catch((error) => {
          const path = error._tag === "CommandError" ? refusedFor(error) : undefined
          if (path === undefined) return Effect.fail(error)
          return existingAt(projectId, rootPath, path, branch).pipe(
            Effect.flatMap((found) => (found === null ? switchBranch : Effect.succeed(found))),
          )
        }),
      )
    }).pipe(exclusive)

  const checkout = (projectId: string, ref: string, owner: string) =>
    Effect.gen(function* () {
      const { rootPath } = yield* projects.get(projectId)
      const remote =
        ref.startsWith("origin/") &&
        (yield* git
          .run(rootPath, ["rev-parse", "--verify", "--quiet", `refs/remotes/${ref}`], { okExitCodes: [1] })
          .pipe(Effect.map((output) => output.trim() !== "")))
      const branch = remote ? ref.slice("origin/".length) : ref
      return yield* switchRoot(projectId, rootPath, owner, branch, remote ? ["--track", ref] : [ref])
    })

  const checkoutPullRequest = (projectId: string, head: PullRequestHead, owner: string) =>
    Effect.gen(function* () {
      const { rootPath } = yield* projects.get(projectId)
      const { branch, startPoint } = yield* fetchPullRequest(rootPath, head)
      const args = (yield* branchExists(rootPath, branch)) ? [branch] : ["-c", branch, startPoint]
      return yield* switchRoot(projectId, rootPath, owner, branch, args)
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

  const ensureRemovable = (
    worktree: Worktree,
    users: ReadonlyArray<Pick<Thread, "id" | "status" | "sideOf" | "settledAt">>,
    owner: string | undefined,
    keepChanges: boolean,
  ) =>
    Effect.gen(function* () {
      if (users.some((thread) => isThreadBusy(thread.status))) {
        return yield* new WorktreeBusyError({ path: worktree.path, reason: "turn" })
      }
      const isArchivedOwner = users.some((thread) => thread.id === owner && thread.status === "archived")
      const neededByOthers = users.some((thread) => {
        if (thread.id === owner || thread.sideOf !== null) return false
        if (keepChanges) return thread.status !== "archived" && thread.settledAt === null
        return thread.status !== "archived" || isArchivedOwner
      })
      if (owner !== undefined && neededByOthers) {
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
        yield* git
          .run(rootPath, ["worktree", "remove", "--force", "--force", worktree.path], {
            timeout: LONG_TIMEOUT,
            env: ENGLISH,
          })
          .pipe(besideWorktreeChanges)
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

  const isExternal = (id: string) =>
    sql<{ readonly external: number }>`SELECT external FROM worktree WHERE id = ${id}`.pipe(
      Effect.mapError(persistence("worktrees.remove")),
      Effect.map(([row]) => row?.external === 1),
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
      if (yield* isExternal(id)) return owner === undefined ? yield* setStatus(id, "removed") : worktree
      const users = yield* findUsers(id).pipe(Effect.mapError(persistence("worktrees.remove")))
      yield* ensureRemovable(worktree, users, owner, keepChanges)
      const leavesUsers = owner !== undefined && users.some((thread) => thread.id !== owner && thread.sideOf !== owner)
      yield* stopSetup(id)
      const stopped = yield* get(id)
      if (keepChanges && (yield* stateOf(stopped).pipe(Effect.orElseSucceed(() => "dirty" as const))) === "dirty")
        return stopped
      const { rootPath } = yield* projects.get(worktree.projectId)
      if (restorable || leavesUsers) {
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

  const takenBranches = (projectId: string) =>
    Effect.gen(function* () {
      const { rootPath } = yield* projects.get(projectId)
      const elsewhere = yield* otherCheckouts(rootPath)
      return elsewhere.flatMap(({ ref, prunable }) =>
        !prunable && ref?.startsWith(HEADS) ? [ref.slice(HEADS.length)] : [],
      )
    })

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
    takenBranches,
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

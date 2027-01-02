import { execFileSync, spawn } from "node:child_process"
import * as SourceControl from "./SourceControl.ts"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, watch, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { afterAll, describe, expect, it } from "@effect/vitest"
import { NodeServices } from "@effect/platform-node"
import { Context, Deferred, Effect, Fiber, Layer, ManagedRuntime, PubSub, Schedule } from "effect"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import type { PushEvent } from "../../shared/contract.ts"
import type { CheckoutTarget, Thread, Worktree } from "../../shared/domain.ts"
import * as Db from "../db/client.ts"
import * as AgentAccounts from "./AgentAccounts.ts"
import { Events } from "./Events.ts"
import * as Git from "./Git.ts"
import * as GitHub from "./GitHub.ts"
import { Messages } from "./Messages.ts"
import * as MessagesLayer from "./Messages.ts"
import { Projects } from "./Projects.ts"
import * as ProjectsLayer from "./Projects.ts"
import * as Terminals from "./Terminals.ts"
import { Threads } from "./Threads.ts"
import { Settings } from "./Settings.ts"
import * as SettingsLayer from "./Settings.ts"
import * as ThreadsLayer from "./Threads.ts"
import { Worktrees } from "./Worktrees.ts"
import * as WorktreesLayer from "./Worktrees.ts"
import * as Scratch from "./Scratch.ts"
import * as Secrets from "./Secrets.ts"

const git = (cwd: string, ...args: Array<string>) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" })

type Services = Threads | Messages | Worktrees | Projects | Settings | SqlClient.SqlClient | Pushes

class Pushes extends Context.Service<Pushes, PubSub.PubSub<PushEvent>>()("test/Pushes") {}

const makeLayer = (
  dbPath: string,
  pushes: PubSub.PubSub<PushEvent>,
  events: Events["Service"] = Events.of({ publish: (event) => Effect.asVoid(PubSub.publish(pushes, event)) }),
  setupTiming: WorktreesLayer.SetupTiming = WorktreesLayer.SETUP_TIMING,
  wrapGit: (git: Git.Git["Service"]) => Git.Git["Service"] = (git) => git,
) =>
  ThreadsLayer.layer.pipe(
    Layer.provideMerge(Scratch.layer(mkdtempSync(join(tmpdir(), "kk-scratch-")))),
    Layer.provideMerge(Secrets.layer.pipe(Layer.provide(Secrets.noKeyring))),
    Layer.provide(Terminals.layer),
    Layer.provideMerge(WorktreesLayer.layerWithSetupTiming(setupTiming)),
    Layer.provideMerge(ProjectsLayer.layer),
    Layer.provideMerge(MessagesLayer.layer),
    Layer.provide(AgentAccounts.layer),
    Layer.provideMerge(SettingsLayer.layer(dirname(dbPath))),
    Layer.provide(
      SourceControl.layer
        .pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.effect(Git.Git, Effect.map(Git.Git, wrapGit)).pipe(Layer.provide(Git.layer)),
              GitHub.layer,
            ),
          ),
        )
        .pipe(Layer.provideMerge(Layer.succeed(Events, events))),
    ),
    Layer.provideMerge(Db.layer(dbPath)),
    Layer.provideMerge(Layer.succeed(Pushes, pushes)),
    Layer.provide(NodeServices.layer),
  )

interface Repo {
  readonly root: string
  readonly projectId: string
  readonly restart: Effect.Effect<ReadonlyArray<Worktree>>
}

const worktreeOf = (worktreeId: string | null) => Worktrees.use((worktrees) => worktrees.get(worktreeId!))

const waitUntilSetUp = (worktreeId: string | null) =>
  Effect.gen(function* () {
    const updates = yield* PubSub.subscribe(yield* Pushes)
    if ((yield* worktreeOf(worktreeId)).status !== "preparing") return
    while (true) {
      const event = yield* PubSub.take(updates)
      if (
        event.type === "worktree.updated" &&
        event.worktree.id === worktreeId &&
        event.worktree.status !== "preparing"
      )
        return
    }
  }).pipe(Effect.scoped)

const waitUntilDeleted = (path: string) =>
  Effect.callback<void>((resume) => {
    let done = false
    const check = () => {
      if (done || existsSync(path)) return
      done = true
      watcher.close()
      resume(Effect.void)
    }
    const watcher = watch(dirname(path), check)
    check()
    return Effect.sync(() => watcher.close())
  })

// FIXME: `git worktree list` fails while another git deletes `.git/worktrees` along with its last worktree.
const waitUntilUnregistered = (root: string, path: string) =>
  Effect.try(() => git(root, "worktree", "list", "--porcelain")).pipe(
    Effect.retry({ times: 3, schedule: Schedule.spaced("10 millis") }),
    Effect.orDie,
    Effect.repeat({ until: (list) => !list.includes(basename(path)), schedule: Schedule.spaced("10 millis") }),
  )

const LISTENER = "require('net').createServer().listen(0, '127.0.0.1', () => console.log(process.pid))"

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const listenerPids: Array<number> = []
afterAll(() => listenerPids.filter(isAlive).forEach((pid) => process.kill(pid, "SIGKILL")))

const detachedListenerIn = (cwd: string) =>
  Effect.promise(
    () =>
      new Promise<number>((resolve, reject) => {
        const shell = spawn("sh", ["-c", `"$0" -e "$1" &`, process.execPath, LISTENER], {
          cwd,
          stdio: ["ignore", "pipe", "inherit"],
        })
        shell.once("error", reject)
        shell.stdout.once("data", (chunk) => {
          listenerPids.push(Number(chunk))
          resolve(Number(chunk))
        })
      }),
  )

const waitForAllSetups = Worktrees.use((worktrees) => worktrees.list).pipe(
  Effect.flatMap(Effect.forEach((worktree) => waitUntilSetUp(worktree.id))),
  Effect.orDie,
)

const withRepo = <A, E>(
  f: (repo: Repo) => Effect.Effect<A, E, Services>,
  options: {
    readonly events?: (pushes: PubSub.PubSub<PushEvent>) => Events["Service"]
    readonly setupTiming?: Partial<WorktreesLayer.SetupTiming>
    readonly wrapGit?: (git: Git.Git["Service"]) => Git.Git["Service"]
  } = {},
) =>
  Effect.gen(function* () {
    const dir = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "kk-worktrees-test-"))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    )
    // FIXME: kept unresolved, since macOS's temp dir is behind the /var symlink and git reports resolved paths
    const root = join(dir, "repo")
    execFileSync("git", ["init", "-q", "-b", "main", root])
    git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init")
    const dbPath = join(dir, "hinacode.sqlite")
    const pushes = yield* PubSub.unbounded<PushEvent>()
    // FIXME: `Effect.provide` would reuse the open layers instead of relaunching
    const restart = Effect.acquireUseRelease(
      Effect.sync(() => ManagedRuntime.make(makeLayer(dbPath, pushes))),
      (runtime) => Effect.promise(() => runtime.runPromise(Worktrees.use((worktrees) => worktrees.list))),
      (runtime) => Effect.promise(() => runtime.dispose()),
    )
    return yield* Effect.gen(function* () {
      const project = yield* Projects.use((projects) =>
        projects.create({ name: "repo", rootPath: root, setupScript: null }),
      )
      return yield* f({ root, projectId: project.id, restart })
    }).pipe(
      Effect.ensuring(waitForAllSetups),
      Effect.provide(
        makeLayer(
          dbPath,
          pushes,
          options.events?.(pushes),
          { ...WorktreesLayer.SETUP_TIMING, ...options.setupTiming },
          options.wrapGit,
        ),
      ),
    )
  })

const createThread = (projectId: string, title: string, branch?: string) =>
  Threads.use((threads) =>
    threads.create({
      projectId,
      title,
      provider: "claude",
      model: "claude-sonnet-5-5",
      worktree: branch === undefined ? undefined : { branch, baseRef: "main" },
    }),
  )

const archiveRemovingWorktree = (threadId: string, options?: { readonly discardChanges?: boolean }) =>
  Settings.use((settings) =>
    settings.set({
      archive: { whenMerged: false, removeWorktree: true, settleAfterIdleDays: null, archiveAfterSettledDays: null },
    }),
  ).pipe(Effect.andThen(Threads.use((threads) => threads.archive(threadId, options))))

const forkThread = (threadId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const messageId = randomUUID()
    yield* sql`
      INSERT INTO message (id, thread_id, role, parts, created_at, completed_at, usage, fork_point)
      VALUES (${messageId}, ${threadId}, 'assistant', '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
              NULL, ${JSON.stringify({ sessionId: "session-1", checkpoint: "turn-1" })})
    `
    return yield* Threads.use((threads) => threads.fork(threadId, messageId))
  })

const shareWorktree = (threadId: string, worktreeId: string | null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`UPDATE thread SET worktree_id = ${worktreeId} WHERE id = ${threadId}`
  })

describe("background setup", () => {
  for (const exitCode of [0, 7]) {
    const status = exitCode === 0 ? "ready" : "failed"
    it(`returns from thread creation before setup finishes, then streams logs and becomes ${status}`, async () => {
      const dir = mkdtempSync(join(tmpdir(), "kk-worktrees-background-test-"))
      const root = join(dir, "repo")
      execFileSync("git", ["init", "-q", "-b", "main", root])
      git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init")
      const releasePath = join(root, "setup-release")
      const events: Array<PushEvent> = []
      const started = Promise.withResolvers<void>()
      const finished = Promise.withResolvers<Worktree>()
      const runtime = ManagedRuntime.make(
        makeLayer(
          join(dir, "hinacode.sqlite"),
          Effect.runSync(PubSub.unbounded<PushEvent>()),
          Events.of({
            publish: (event) =>
              Effect.sync(() => {
                events.push(event)
                if (event.type === "worktree.setupLog" && event.chunk.includes("setup started")) started.resolve()
                if (event.type === "worktree.updated" && event.worktree.status !== "preparing") {
                  finished.resolve(event.worktree)
                }
              }),
          }),
        ),
      )
      let creation: Promise<Thread> | undefined
      try {
        const project = await runtime.runPromise(
          Projects.use((projects) =>
            projects.create({
              name: "repo",
              rootPath: root,
              setupScript: [
                'printf "setup started\\n"',
                "attempt=0",
                'while [ ! -f "$HINACODE_ROOT_PATH/setup-release" ]; do',
                "  attempt=$((attempt + 1))",
                '  if [ "$attempt" -ge 1000 ]; then exit 70; fi',
                "  sleep 0.02",
                "done",
                'printf "setup finished\\n"',
                `exit ${exitCode}`,
              ].join("\n"),
            }),
          ),
        )
        creation = runtime.runPromise(createThread(project.id, "background", "kk/background"))
        const thread = await creation
        expect(existsSync(releasePath)).toBe(false)
        expect(thread.worktreeId).not.toBeNull()
        expect(await runtime.runPromise(Threads.use((threads) => threads.get(thread.id)))).toStrictEqual(thread)
        const preparing = await runtime.runPromise(worktreeOf(thread.worktreeId))
        expect(preparing.status).toBe("preparing")
        expect(existsSync(join(preparing.path, ".git"))).toBe(true)

        await started.promise
        expect(await runtime.runPromise(Worktrees.use((worktrees) => worktrees.get(preparing.id)))).toMatchObject({
          status: "preparing",
          setupLog: "setup started\n",
        })
        writeFileSync(releasePath, "")
        const completed = await finished.promise
        const expectedLog = `setup started\nsetup finished\n${exitCode === 0 ? "" : `\nSetup script exited with code ${exitCode}\n`}`
        expect(completed).toMatchObject({ id: preparing.id, status, setupLog: expectedLog })
        expect(await runtime.runPromise(worktreeOf(thread.worktreeId))).toStrictEqual(completed)
        const streamedLog = events
          .flatMap((event) => (event.type === "worktree.setupLog" && event.id === preparing.id ? [event.chunk] : []))
          .join("")
        expect(streamedLog).toBe(expectedLog)
      } finally {
        writeFileSync(releasePath, "")
        try {
          if (creation) {
            await creation
            await finished.promise
          }
        } finally {
          await runtime.dispose()
          rmSync(dir, { recursive: true, force: true })
        }
      }
    })
  }
  it("whenPrepared stays pending while setup runs and resolves with the ready worktree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kk-worktrees-when-prepared-test-"))
    const root = join(dir, "repo")
    execFileSync("git", ["init", "-q", "-b", "main", root])
    git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init")
    const releasePath = join(root, "setup-release")
    const started = Promise.withResolvers<void>()
    const runtime = ManagedRuntime.make(
      makeLayer(
        join(dir, "hinacode.sqlite"),
        Effect.runSync(PubSub.unbounded<PushEvent>()),
        Events.of({
          publish: (event) =>
            Effect.sync(() => {
              if (event.type === "worktree.setupLog" && event.chunk.includes("setup started")) started.resolve()
            }),
        }),
      ),
    )
    try {
      const project = await runtime.runPromise(
        Projects.use((projects) =>
          projects.create({
            name: "repo",
            rootPath: root,
            setupScript: [
              'printf "setup started\\n"',
              "attempt=0",
              'while [ ! -f "$HINACODE_ROOT_PATH/setup-release" ]; do',
              "  attempt=$((attempt + 1))",
              '  if [ "$attempt" -ge 1000 ]; then exit 70; fi',
              "  sleep 0.02",
              "done",
            ].join("\n"),
          }),
        ),
      )
      const thread = await runtime.runPromise(createThread(project.id, "waiting", "kk/waiting"))
      const preparing = await runtime.runPromise(worktreeOf(thread.worktreeId))
      expect(preparing.status).toBe("preparing")

      let settled = false
      const prepared = runtime
        .runPromise(Worktrees.use((worktrees) => worktrees.whenPrepared(preparing.id)))
        .then((worktree) => {
          settled = true
          return worktree
        })
      await started.promise
      expect(settled).toBe(false)

      writeFileSync(releasePath, "")
      expect(await prepared).toMatchObject({ id: preparing.id, status: "ready" })
      expect(settled).toBe(true)
      expect(
        await runtime.runPromise(Worktrees.use((worktrees) => worktrees.whenPrepared(preparing.id))),
      ).toMatchObject({ id: preparing.id, status: "ready" })
    } finally {
      writeFileSync(releasePath, "")
      await runtime.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.live("archiving stops a setup script that never finishes and removes its checkout", () =>
    withRepo(
      ({ root, projectId }) =>
        Effect.gen(function* () {
          const pidPath = join(root, "setup.pid")
          yield* startHangingSetup(projectId, pidPath)
          const thread = yield* createThread(projectId, "hung", "kk/hung")
          yield* waitForSetupOutput(thread.worktreeId)
          const { path } = yield* worktreeOf(thread.worktreeId)

          const archived = yield* archiveRemovingWorktree(thread.id)
          expect(archived.status).toBe("archived")
          expect((yield* worktreeOf(thread.worktreeId)).status).toBe("removed")
          expect(isAlive(Number(readFileSync(pidPath, "utf8")))).toBe(false)
          yield* waitUntilDeleted(path)
        }),
      { setupTiming: quickForceKill },
    ),
  )

  it.live("archiving stops a setup script that never finishes even when it keeps the dirty checkout", () =>
    withRepo(
      ({ root, projectId }) =>
        Effect.gen(function* () {
          const pidPath = join(root, "setup.pid")
          yield* startHangingSetup(projectId, pidPath)
          const thread = yield* createThread(projectId, "hung", "kk/hung")
          yield* waitForSetupOutput(thread.worktreeId)
          const { path } = yield* worktreeOf(thread.worktreeId)
          writeFileSync(join(path, "draft.txt"), "unsaved")

          expect((yield* archiveRemovingWorktree(thread.id)).status).toBe("archived")
          expect(isAlive(Number(readFileSync(pidPath, "utf8")))).toBe(false)
          expect(readFileSync(join(path, "draft.txt"), "utf8")).toBe("unsaved")
          expect((yield* worktreeOf(thread.worktreeId)).status).not.toBe("removed")
        }),
      { setupTiming: quickForceKill },
    ),
  )

  it.live("stopping a setup script that never finishes fails the worktree and releases a send waiting on it", () =>
    withRepo(
      ({ root, projectId }) =>
        Effect.gen(function* () {
          const pidPath = join(root, "setup.pid")
          yield* startHangingSetup(projectId, pidPath)
          const thread = yield* createThread(projectId, "hung", "kk/hung")
          yield* waitForSetupOutput(thread.worktreeId)
          const waiting = yield* Effect.forkChild(
            Worktrees.use((worktrees) => worktrees.whenPrepared(thread.worktreeId!)),
          )

          yield* Worktrees.use((worktrees) => worktrees.stopSetup(thread.worktreeId!))
          const prepared = yield* Fiber.join(waiting)
          expect(prepared.status).toBe("failed")
          expect(prepared.setupLog).toMatch(/Setup script was stopped\.\n$/)
          expect(isAlive(Number(readFileSync(pidPath, "utf8")))).toBe(false)
          expect(existsSync(prepared.path)).toBe(true)
        }),
      { setupTiming: quickForceKill },
    ),
  )

  it.live("a background process holding the setup output does not keep the worktree preparing", () =>
    withRepo(
      ({ root, projectId }) =>
        Effect.gen(function* () {
          const pidPath = join(root, "background.pid")
          const notices = yield* PubSub.subscribe(yield* Pushes)
          yield* Projects.use((projects) =>
            projects.update({
              id: projectId,
              setupScript: ['printf "setup started\\n"', "sleep 20 &", `echo $! > "${pidPath}"`].join("\n"),
            }),
          )
          const thread = yield* createThread(projectId, "background", "kk/background")
          const prepared = yield* Worktrees.use((worktrees) => worktrees.whenPrepared(thread.worktreeId!))

          expect(prepared.status).toBe("ready")
          expect(prepared.setupLog).toMatch(/background process/)
          expect(isAlive(Number(readFileSync(pidPath, "utf8")))).toBe(false)
          expect(yield* takeSetupNotice(notices, prepared.id)).toBe("backgroundOutput")
        }).pipe(Effect.scoped),
      { setupTiming: { outputDrainTimeout: "100 millis" } },
    ),
  )

  it.effect("a setup script that runs past the timeout fails the worktree and stops the script", () =>
    withRepo(
      ({ root, projectId }) =>
        Effect.gen(function* () {
          const pidPath = join(root, "setup.pid")
          const notices = yield* PubSub.subscribe(yield* Pushes)
          yield* startHangingSetup(projectId, pidPath)
          const thread = yield* createThread(projectId, "slow", "kk/slow")
          yield* waitForSetupOutput(thread.worktreeId)
          yield* TestClock.adjust(WorktreesLayer.SETUP_TIMING.timeout)
          const prepared = yield* Worktrees.use((worktrees) => worktrees.whenPrepared(thread.worktreeId!))

          expect(prepared.status).toBe("failed")
          expect(prepared.setupLog).toMatch(/timed out after 1m/)
          expect(isAlive(Number(readFileSync(pidPath, "utf8")))).toBe(false)
          expect(yield* takeSetupNotice(notices, prepared.id)).toBe("timedOut")
        }).pipe(Effect.scoped),
      { setupTiming: quickForceKill },
    ),
  )

  it.live("coalesces bursty setup script output into fewer writes while preserving every line", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const events = yield* PubSub.subscribe(yield* Pushes)
        yield* Projects.use((projects) =>
          projects.update({
            id: projectId,
            setupScript: `node -e 'let i = 0; const timer = setInterval(() => { process.stdout.write("line-" + i + "\\n"); i += 1; if (i >= 25) clearInterval(timer); }, 10)'`,
          }),
        )
        const thread = yield* createThread(projectId, "bursty", "kk/bursty")
        const prepared = yield* Worktrees.use((worktrees) => worktrees.whenPrepared(thread.worktreeId!))
        const collected: Array<PushEvent> = []
        while (true) {
          const next = yield* PubSub.take(events).pipe(Effect.timeoutOption("50 millis"))
          if (next._tag === "None") break
          collected.push(next.value)
        }
        const logChunks = collected.flatMap((event) =>
          event.type === "worktree.setupLog" && event.id === prepared.id ? [event.chunk] : [],
        )
        const expected = Array.from({ length: 25 }, (_, i) => `line-${i}\n`).join("")

        expect(prepared.status).toBe("ready")
        expect(prepared.setupLog).toBe(expected)
        expect(logChunks.join("")).toBe(expected)
        expect(logChunks.length).toBeLessThan(8)
      }).pipe(Effect.scoped),
    ),
  )

  it.live("fails the worktree if flushing trailing setup log output fails", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`
          CREATE TRIGGER fail_trailing_log
          BEFORE UPDATE OF setup_log ON worktree
          WHEN NEW.setup_log LIKE '%second%'
          BEGIN
            SELECT RAISE(ABORT, 'disk full');
          END
        `
        yield* Projects.use((projects) =>
          projects.update({
            id: projectId,
            setupScript: `node -e 'process.stdout.write("first\\n"); setTimeout(() => process.stdout.write("second\\n"), 20)'`,
          }),
        )
        const thread = yield* createThread(projectId, "fail-flush", "kk/fail-flush")
        const prepared = yield* Worktrees.use((worktrees) => worktrees.whenPrepared(thread.worktreeId!))

        expect(prepared.status).toBe("failed")
        expect(prepared.setupLog).toBe("first\n")
      }),
    ),
  )

  it.live("fails the worktree if flushing trailing setup log output fails on drain timeout", () =>
    withRepo(
      ({ projectId }) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`
            CREATE TRIGGER fail_drain_log
            BEFORE UPDATE OF setup_log ON worktree
            WHEN NEW.setup_log LIKE '%second%'
            BEGIN
              SELECT RAISE(ABORT, 'disk full');
            END
          `
          yield* Projects.use((projects) =>
            projects.update({
              id: projectId,
              setupScript: `node -e 'const { spawn } = require("node:child_process"); process.stdout.write("first\\n"); setTimeout(() => { process.stdout.write("second\\n"); const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", 1, 2] }); child.unref(); process.exit(0); }, 20)'`,
            }),
          )
          const thread = yield* createThread(projectId, "fail-drain", "kk/fail-drain")
          const prepared = yield* Worktrees.use((worktrees) => worktrees.whenPrepared(thread.worktreeId!))

          expect(prepared.status).toBe("failed")
        }),
      { setupTiming: { outputDrainTimeout: "100 millis" } },
    ),
  )

  it.live("prunes removed branches using the newest created_at baseRef even when rows are inserted out of order", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        git(root, "branch", "release")
        git(root, "branch", "kk/pruned-sentinel", "main")
        git(root, "checkout", "-q", "-b", "kk/reused", "main")
        writeFileSync(join(root, "release-only.txt"), "not in release\n")
        git(root, "add", "release-only.txt")
        git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "on reused")
        git(root, "checkout", "-q", "main")
        git(root, "merge", "--ff-only", "-q", "kk/reused")

        yield* sql`INSERT INTO worktree ${sql.insert({
          id: "wt-newer",
          projectId,
          path: join(root, "..", "wt-newer"),
          branch: "kk/reused",
          baseRef: "release",
          status: "removed",
          setupLog: "",
          createdAt: "2026-12-20T00:00:00.000Z",
        })}`
        yield* sql`INSERT INTO worktree ${sql.insert({
          id: "wt-older-imported",
          projectId,
          path: join(root, "..", "wt-older"),
          branch: "kk/reused",
          baseRef: "main",
          status: "removed",
          setupLog: "",
          createdAt: "2026-12-10T00:00:00.000Z",
        })}`
        yield* sql`INSERT INTO worktree ${sql.insert({
          id: "wt-sentinel",
          projectId,
          path: join(root, "..", "wt-sentinel"),
          branch: "kk/pruned-sentinel",
          baseRef: "main",
          status: "removed",
          setupLog: "",
          createdAt: "2026-12-25T00:00:00.000Z",
        })}`

        const trigger = yield* Worktrees.use((worktrees) =>
          worktrees.create({ projectId, branch: "kk/trigger", baseRef: "main" }),
        )
        yield* Worktrees.use((worktrees) => worktrees.whenPrepared(trigger.id))
        yield* Worktrees.use((worktrees) => worktrees.remove(trigger.id, "ifMerged"))
        yield* Effect.sync(() => git(root, "branch", "--format=%(refname:short)").split("\n")).pipe(
          Effect.repeat({
            until: (list) => !list.includes("kk/pruned-sentinel"),
            schedule: Schedule.spaced("10 millis"),
          }),
        )

        const branches = git(root, "branch", "--format=%(refname:short)").split("\n")
        expect(branches).toContain("kk/reused")
      }),
    ),
  )
})

const quickForceKill = { forceKillAfter: "50 millis" } as const

const takeSetupNotice = (updates: PubSub.Subscription<PushEvent>, worktreeId: string) =>
  Effect.gen(function* () {
    while (true) {
      const event = yield* PubSub.take(updates)
      if (event.type === "worktree.setupNotice" && event.id === worktreeId) return event.notice
    }
  })

const startHangingSetup = (projectId: string, pidPath: string) =>
  Projects.use((projects) =>
    projects.update({
      id: projectId,
      setupScript: [
        `echo $$ > "${pidPath}"`,
        "trap '' TERM",
        'printf "setup started\\n"',
        "attempt=0",
        'while [ "$attempt" -lt 200 ]; do attempt=$((attempt + 1)); sleep 0.1; done',
      ].join("\n"),
    }),
  )

const waitForSetupOutput = (worktreeId: string | null) =>
  Effect.gen(function* () {
    const updates = yield* PubSub.subscribe(yield* Pushes)
    if ((yield* worktreeOf(worktreeId)).setupLog !== "") return
    while (true) {
      const event = yield* PubSub.take(updates)
      if (event.type === "worktree.setupLog" && event.id === worktreeId) return
    }
  }).pipe(Effect.scoped)

describe("worktree ownership", () => {
  it.live("a second thread on a taken branch gets its own branch and checkout", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const first = yield* createThread(projectId, "first", "kk/shared")
        const second = yield* createThread(projectId, "second", "kk/shared")
        const [a, b] = yield* Effect.all([worktreeOf(first.worktreeId), worktreeOf(second.worktreeId)])
        expect(a.branch).toBe("kk/shared")
        expect(b.branch).toMatch(/^kk\/shared-[0-9a-f]{5}$/)
        expect(b.path).not.toBe(a.path)
        expect(git(b.path, "rev-parse", "HEAD")).toBe(git(a.path, "rev-parse", "HEAD"))
      }),
    ),
  )

  it.live("concurrent creation of the same branch gives each thread its own checkout", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const threads = yield* Effect.all(
          [createThread(projectId, "a", "kk/race"), createThread(projectId, "b", "kk/race")],
          {
            concurrency: "unbounded",
          },
        )
        const worktrees = yield* Effect.all(threads.map((thread) => worktreeOf(thread.worktreeId)))
        expect(new Set(worktrees.map((worktree) => worktree.branch)).size).toBe(2)
        expect(worktrees.map((worktree) => worktree.branch)).toContain("kk/race")
      }),
    ),
  )

  it.live("archiving leaves a checkout another open thread still uses, and the last thread removes it", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const first = yield* createThread(projectId, "first", "kk/legacy")
        const second = yield* createThread(projectId, "second")
        yield* waitUntilSetUp(first.worktreeId)
        yield* shareWorktree(second.id, first.worktreeId)
        const worktree = yield* worktreeOf(first.worktreeId)
        writeFileSync(join(worktree.path, "sentinel"), "work in progress")

        expect((yield* archiveRemovingWorktree(first.id)).status).toBe("archived")
        expect(existsSync(join(worktree.path, "sentinel"))).toBe(true)

        yield* archiveRemovingWorktree(second.id, { discardChanges: true })
        yield* waitUntilDeleted(worktree.path)
      }),
    ),
  )

  for (const status of ["running", "awaiting_approval"] as const) {
    it.live(`archiving with worktree removal refuses while the thread is ${status}`, () =>
      withRepo(({ projectId }) =>
        Effect.gen(function* () {
          const thread = yield* createThread(projectId, "busy", "kk/busy")
          yield* waitUntilSetUp(thread.worktreeId)
          const worktree = yield* worktreeOf(thread.worktreeId)
          writeFileSync(join(worktree.path, "sentinel"), "work in progress")
          yield* Threads.use((threads) => threads.update({ id: thread.id, status }))

          const error = yield* Effect.flip(archiveRemovingWorktree(thread.id))
          expect(error._tag).toBe("ThreadBusyError")
          expect(existsSync(join(worktree.path, "sentinel"))).toBe(true)
          expect((yield* Threads.use((threads) => threads.get(thread.id))).status).toBe(status)
        }),
      ),
    )
  }

  it.live("deleting a thread with its worktree refuses while another open thread uses it", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const first = yield* createThread(projectId, "first", "kk/legacy-delete")
        const second = yield* createThread(projectId, "second")
        yield* waitUntilSetUp(first.worktreeId)
        yield* shareWorktree(second.id, first.worktreeId)
        const worktree = yield* worktreeOf(first.worktreeId)

        const error = yield* Effect.flip(Threads.use((threads) => threads.remove(first.id, { removeWorktree: true })))
        expect(error._tag).toBe("WorktreeBusyError")
        expect(existsSync(worktree.path)).toBe(true)
      }),
    ),
  )

  it.live("deleting the conversation a reset archived never removes the thread's worktree", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const live = yield* createThread(projectId, "live", "kk/reset")
        const old = yield* createThread(projectId, "old")
        yield* waitUntilSetUp(live.worktreeId)
        yield* shareWorktree(old.id, live.worktreeId)
        yield* Threads.use((threads) => threads.update({ id: old.id, status: "archived" }))
        yield* Threads.use((threads) => threads.settle(live.id))
        const worktree = yield* worktreeOf(live.worktreeId)
        writeFileSync(join(worktree.path, "draft.txt"), "uncommitted")

        const error = yield* Effect.flip(Threads.use((threads) => threads.remove(old.id, { removeWorktree: true })))
        expect(error._tag).toBe("WorktreeBusyError")
        expect(existsSync(join(worktree.path, "draft.txt"))).toBe(true)
      }),
    ),
  )

  for (const act of ["deleting", "force-archiving"] as const) {
    it.live(`${act} a reopened old conversation keeps the settled thread's uncommitted work`, () =>
      withRepo(({ projectId }) =>
        Effect.gen(function* () {
          const live = yield* createThread(projectId, "live", "kk/reset-settled")
          const reopened = yield* createThread(projectId, "reopened")
          yield* waitUntilSetUp(live.worktreeId)
          yield* shareWorktree(reopened.id, live.worktreeId)
          const worktree = yield* worktreeOf(live.worktreeId)
          writeFileSync(join(worktree.path, "draft.txt"), "uncommitted")
          yield* Threads.use((threads) => threads.settle(live.id))

          if (act === "deleting") {
            yield* Effect.flip(Threads.use((threads) => threads.remove(reopened.id, { removeWorktree: true })))
          } else yield* archiveRemovingWorktree(reopened.id, { discardChanges: true })
          expect((yield* worktreeOf(live.worktreeId)).status).toBe("ready")
          expect(existsSync(join(worktree.path, "draft.txt"))).toBe(true)
        }),
      ),
    )
  }

  it.live("deleting an archived conversation keeps the uncommitted work of the thread archived beside it", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const live = yield* createThread(projectId, "live", "kk/both-archived")
        const old = yield* createThread(projectId, "old")
        yield* waitUntilSetUp(live.worktreeId)
        yield* shareWorktree(old.id, live.worktreeId)
        yield* Threads.use((threads) => threads.update({ id: old.id, status: "archived" }))
        const { path } = yield* worktreeOf(live.worktreeId)
        writeFileSync(join(path, "draft.txt"), "uncommitted")
        yield* archiveRemovingWorktree(live.id)

        const error = yield* Effect.flip(Threads.use((threads) => threads.remove(old.id, { removeWorktree: true })))
        expect(error._tag).toBe("WorktreeBusyError")
        expect((yield* worktreeOf(live.worktreeId)).status).not.toBe("removed")
        expect(existsSync(join(path, "draft.txt"))).toBe(true)
      }),
    ),
  )

  for (const act of ["deleting", "archiving"] as const) {
    it.live(`${act} a reset thread removes its worktree although the old conversation had a side chat`, () =>
      withRepo(({ projectId }) =>
        Effect.gen(function* () {
          const live = yield* createThread(projectId, "live", "kk/reset-side")
          yield* waitUntilSetUp(live.worktreeId)
          yield* Threads.use((threads) => threads.sidechat(live.id))
          const { archived } = yield* Threads.use((threads) => threads.reset(live.id))
          expect(archived).not.toBeNull()

          if (act === "deleting") yield* Threads.use((threads) => threads.remove(live.id, { removeWorktree: true }))
          else yield* archiveRemovingWorktree(live.id)
          expect((yield* worktreeOf(live.worktreeId)).status).toBe("removed")
        }),
      ),
    )
  }

  it.live("an archived conversation gets its checkout back after the reset thread was deleted with it", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const live = yield* createThread(projectId, "live", "kk/reset-deleted")
        const old = yield* createThread(projectId, "old")
        yield* waitUntilSetUp(live.worktreeId)
        yield* shareWorktree(old.id, live.worktreeId)
        yield* Threads.use((threads) => threads.update({ id: old.id, status: "archived" }))
        const { path } = yield* worktreeOf(live.worktreeId)

        yield* Threads.use((threads) => threads.remove(live.id, { removeWorktree: true }))
        yield* Threads.use((threads) => threads.unarchive(old.id))
        yield* waitUntilSetUp(live.worktreeId)
        expect(existsSync(path)).toBe(true)
        expect((yield* worktreeOf(live.worktreeId)).branch).toBe("kk/reset-deleted")
      }),
    ),
  )

  it.live("a fork gets its own checkout with the source's uncommitted work, so either can be archived", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const source = yield* createThread(projectId, "source", "kk/forked-source")
        yield* waitUntilSetUp(source.worktreeId)
        const sourceCheckout = yield* worktreeOf(source.worktreeId)
        writeFileSync(join(sourceCheckout.path, "draft.txt"), "uncommitted\n")

        const fork = yield* forkThread(source.id)
        expect(fork.worktreeId).not.toBe(source.worktreeId)
        yield* waitUntilSetUp(fork.worktreeId)
        const forkCheckout = yield* worktreeOf(fork.worktreeId)
        expect(readFileSync(join(forkCheckout.path, "draft.txt"), "utf8")).toBe("uncommitted\n")

        yield* archiveRemovingWorktree(fork.id, { discardChanges: true })
        yield* archiveRemovingWorktree(source.id, { discardChanges: true })
        expect((yield* worktreeOf(fork.worktreeId)).status).toBe("removed")
        expect((yield* worktreeOf(source.worktreeId)).status).toBe("removed")
      }),
    ),
  )

  it.live("archiving keeps the checkout unless the settings remove it, and unarchiving brings the thread back", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "paused", "kk/paused")
        yield* waitUntilSetUp(thread.worktreeId)
        yield* Settings.use((settings) => settings.set({ archive: { removeWorktree: false } }))
        const archived = yield* Threads.use((threads) => threads.archive(thread.id))
        expect(archived.status).toBe("archived")
        const worktree = yield* worktreeOf(thread.worktreeId)
        expect(worktree.status).toBe("ready")
        expect(existsSync(worktree.path)).toBe(true)

        const restored = yield* Threads.use((threads) => threads.unarchive(thread.id))
        expect(restored.status).toBe("idle")
      }),
    ),
  )

  it.live("archiving an idle thread with worktree removal on removes its own checkout", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "done", "kk/done")
        yield* waitUntilSetUp(thread.worktreeId)
        const { path } = yield* worktreeOf(thread.worktreeId)
        expect(git(root, "worktree", "list", "--porcelain")).toContain(`worktree ${path}\n`)
        const archived = yield* archiveRemovingWorktree(thread.id)
        expect(archived.status).toBe("archived")
        const worktree = yield* worktreeOf(thread.worktreeId)
        expect(worktree.status).toBe("removed")
        yield* waitUntilDeleted(worktree.path)
      }),
    ),
  )

  it.live.skipIf(process.platform === "win32")(
    "archiving stops a dev server left in the checkout it removes, and no other",
    () =>
      withRepo(({ root, projectId }) =>
        Effect.gen(function* () {
          const thread = yield* createThread(projectId, "served", "kk/served")
          yield* waitUntilSetUp(thread.worktreeId)
          const { path } = yield* worktreeOf(thread.worktreeId)
          const inCheckout = yield* detachedListenerIn(path)
          const inRoot = yield* detachedListenerIn(root)

          yield* archiveRemovingWorktree(thread.id)
          yield* waitUntilDeleted(path)

          expect({ inCheckout: isAlive(inCheckout), inRoot: isAlive(inRoot) }).toStrictEqual({
            inCheckout: false,
            inRoot: true,
          })
        }),
      ),
  )

  it.live("archiving keeps a checkout with uncommitted changes unless the caller confirmed losing them", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const kept = yield* createThread(projectId, "from the phone", "kk/from-the-phone")
        const discarded = yield* createThread(projectId, "confirmed", "kk/confirmed")
        yield* waitUntilSetUp(kept.worktreeId)
        yield* waitUntilSetUp(discarded.worktreeId)
        const keptCheckout = yield* worktreeOf(kept.worktreeId)
        const discardedCheckout = yield* worktreeOf(discarded.worktreeId)
        writeFileSync(join(keptCheckout.path, "draft.txt"), "unsaved")
        writeFileSync(join(discardedCheckout.path, "draft.txt"), "unsaved")

        expect((yield* archiveRemovingWorktree(kept.id)).status).toBe("archived")
        expect((yield* worktreeOf(kept.worktreeId)).status).toBe("ready")
        expect(readFileSync(join(keptCheckout.path, "draft.txt"), "utf8")).toBe("unsaved")

        expect((yield* archiveRemovingWorktree(discarded.id, { discardChanges: true })).status).toBe("archived")
        expect((yield* worktreeOf(discarded.worktreeId)).status).toBe("removed")
        yield* waitUntilDeleted(discardedCheckout.path)
      }),
    ),
  )

  const asTester = ["-c", "user.email=t@t", "-c", "user.name=t"]

  const archivedWithTwoCommits = (root: string, projectId: string, branch: string) =>
    Effect.gen(function* () {
      const thread = yield* createThread(projectId, "back again", branch)
      yield* waitUntilSetUp(thread.worktreeId)
      const { path } = yield* worktreeOf(thread.worktreeId)
      for (const message of ["first", "second"]) git(path, ...asTester, "commit", "--allow-empty", "-qm", message)
      const head = git(path, "rev-parse", "HEAD").trim()
      yield* archiveRemovingWorktree(thread.id)
      yield* waitUntilUnregistered(root, path)
      return { thread, path, head }
    })

  it.live.each([
    { local: "is behind", moves: [["branch", "-f", "kk/back", "kk/back~1"]], keepsBranch: true },
    { local: "is checked out in the project folder", moves: [["switch", "-q", "kk/back"]], keepsBranch: false },
    {
      local: "went another way",
      moves: [
        ["branch", "-f", "kk/back", "kk/back~1"],
        ["switch", "-q", "kk/back"],
        [...asTester, "commit", "--allow-empty", "-qm", "other"],
        ["switch", "-q", "-"],
      ],
      keepsBranch: false,
    },
  ])("a thread comes back at the commit it left when its local branch $local", ({ moves, keepsBranch }) =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const { thread, head } = yield* archivedWithTwoCommits(root, projectId, "kk/back")
        for (const move of moves) git(root, ...move)
        yield* Threads.use((threads) => threads.unarchive(thread.id))
        const restored = yield* worktreeOf(thread.worktreeId)
        expect(restored.branch).toBe(keepsBranch ? "kk/back" : `kk/back-${restored.id.slice(0, 5)}`)
        expect(git(restored.path, "branch", "--show-current").trim()).toBe(restored.branch)
        expect(git(restored.path, "rev-parse", "HEAD").trim()).toBe(head)
      }),
    ),
  )

  it.live("a thread comes back with the commits its local branch gained meanwhile", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const { thread } = yield* archivedWithTwoCommits(root, projectId, "kk/ahead")
        git(root, "switch", "-q", "kk/ahead")
        git(root, ...asTester, "commit", "--allow-empty", "-qm", "third")
        git(root, "switch", "-q", "-")
        yield* Threads.use((threads) => threads.unarchive(thread.id))
        const restored = yield* worktreeOf(thread.worktreeId)
        expect(restored.branch).toBe("kk/ahead")
        expect(git(restored.path, "log", "-1", "--format=%s").trim()).toBe("third")
      }),
    ),
  )

  it.live("a thread whose worktree cannot come back stays in the project folder for good", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const { thread, path } = yield* archivedWithTwoCommits(root, projectId, "kk/blocked")
        mkdirSync(path, { recursive: true })
        writeFileSync(join(path, "in-the-way.txt"), "mine")
        yield* Threads.use((threads) => threads.unarchive(thread.id))
        rmSync(path, { recursive: true })
        yield* Worktrees.use((worktrees) => worktrees.restore(thread.worktreeId!))
        expect((yield* worktreeOf(thread.worktreeId)).status).toBe("removed")
      }),
    ),
  )

  it.live("lists a removed worktree without the setup log of its deleted checkout", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const kept = yield* createThread(projectId, "kept", "kk/kept")
        const done = yield* createThread(projectId, "done", "kk/done")
        yield* waitUntilSetUp(kept.worktreeId)
        yield* waitUntilSetUp(done.worktreeId)
        yield* sql`UPDATE worktree SET setup_log = 'installed\n'`
        yield* archiveRemovingWorktree(done.id)

        const listed = yield* Worktrees.use((worktrees) => worktrees.list)
        const logOf = (id: string | null) => listed.find((worktree) => worktree.id === id)?.setupLog
        expect(logOf(kept.worktreeId)).toBe("installed\n")
        expect(logOf(done.worktreeId)).toBe("")
        expect((yield* worktreeOf(done.worktreeId)).setupLog).toMatch(/^installed\n/)
      }),
    ),
  )

  it.live("archiving keeps the title, model and access mode saved while it removed the worktree", () =>
    Effect.gen(function* () {
      const removed = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const holdRemoval = (pushes: PubSub.PubSub<PushEvent>) =>
        Events.of({
          publish: (event) =>
            Effect.gen(function* () {
              if (event.type === "worktree.updated" && event.worktree.status === "removed") {
                yield* Deferred.succeed(removed, undefined)
                yield* Deferred.await(release)
              }
              yield* PubSub.publish(pushes, event)
            }),
        })
      yield* withRepo(
        ({ projectId }) =>
          Effect.gen(function* () {
            const thread = yield* createThread(projectId, "before", "kk/renamed")
            yield* waitUntilSetUp(thread.worktreeId)
            const archiving = yield* archiveRemovingWorktree(thread.id).pipe(Effect.forkChild)
            yield* Deferred.await(removed)
            yield* Threads.use((threads) =>
              threads.update({ id: thread.id, title: "after", model: "claude-opus-5-5", accessMode: "supervised" }),
            )
            yield* Deferred.succeed(release, undefined)

            const archived = yield* Fiber.join(archiving)
            const saved = yield* Threads.use((threads) => threads.get(thread.id))
            for (const result of [archived, saved]) {
              expect(result).toMatchObject({
                status: "archived",
                title: "after",
                model: "claude-opus-5-5",
                accessMode: "supervised",
              })
            }
            yield* waitUntilDeleted((yield* worktreeOf(thread.worktreeId)).path)
          }),
        { events: holdRemoval },
      )
    }),
  )

  it.live("an archived branch can start a new thread without reviving the old one's worktree", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const old = yield* createThread(projectId, "old", "kk/again")
        yield* waitUntilSetUp(old.worktreeId)
        yield* archiveRemovingWorktree(old.id)

        const fresh = yield* createThread(projectId, "fresh", "kk/again")
        expect(fresh.worktreeId).not.toBe(old.worktreeId)
        expect((yield* worktreeOf(old.worktreeId)).status).toBe("removed")
      }),
    ),
  )

  it.live("slash and dash branch names get distinct checkouts", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const slash = yield* createThread(projectId, "slash", "kk/fix")
        const dash = yield* createThread(projectId, "dash", "kk-fix")
        expect(slash.worktreeId).not.toBe(dash.worktreeId)
        const [a, b] = yield* Effect.all([worktreeOf(slash.worktreeId), worktreeOf(dash.worktreeId)])
        expect(a.path).not.toBe(b.path)
        expect(git(a.path, "branch", "--show-current").trim()).toBe("kk/fix")
        expect(git(b.path, "branch", "--show-current").trim()).toBe("kk-fix")
      }),
    ),
  )

  it.live("adopts a checkout a crash left between `git worktree add` and the insert", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const orphan = join(dirname(root), ".hinacode-worktrees", basename(root), "kk-orphan")
        git(root, "worktree", "add", "-q", "-b", "kk/orphan", orphan, "main")
        writeFileSync(join(orphan, "sentinel"), "recovered")

        const thread = yield* createThread(projectId, "recovered", "kk/orphan")
        const worktree = yield* worktreeOf(thread.worktreeId)
        expect(worktree.path).toBe(realpathSync(orphan))
        expect(existsSync(join(orphan, "sentinel"))).toBe(true)
      }),
    ),
  )

  it.live("forks a new branch when the project root has the requested branch checked out", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        git(root, "switch", "-q", "-c", "feat/artifact")
        git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "root work")

        const worktree = yield* Worktrees.use((worktrees) =>
          worktrees.create({ projectId, branch: "feat/artifact", baseRef: "main" }),
        )
        expect(worktree.branch).toMatch(/^feat\/artifact-[0-9a-f]{5}$/)
        expect(git(worktree.path, "branch", "--show-current").trim()).toBe(worktree.branch)
        expect(git(worktree.path, "rev-parse", "HEAD")).toBe(git(root, "rev-parse", "feat/artifact"))
        expect(git(root, "branch", "--show-current").trim()).toBe("feat/artifact")
      }),
    ),
  )

  it.live("puts new checkouts in the worktree root setting, in a folder named after the project", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const worktreeRoot = join(dirname(root), "checkouts")
        yield* Settings.use((settings) => settings.set({ worktreeRoot }))

        const thread = yield* createThread(projectId, "rooted", "kk/rooted")
        const worktree = yield* worktreeOf(thread.worktreeId)
        expect(dirname(worktree.path)).toBe(join(realpathSync(worktreeRoot), basename(root)))
        expect(git(worktree.path, "branch", "--show-current").trim()).toBe("kk/rooted")
      }),
    ),
  )
})

describe("removal", () => {
  it.live("keeps the row removed when deleting the branch fails after its checkout is gone", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "locked", "kk/locked")
        yield* waitUntilSetUp(thread.worktreeId)
        const worktree = yield* worktreeOf(thread.worktreeId)
        writeFileSync(join(root, ".git", "refs", "heads", "kk", "locked.lock"), "")

        yield* Worktrees.use((worktrees) => worktrees.remove(worktree.id, "force"))
        yield* Effect.exit(
          Worktrees.use((worktrees) => worktrees.create({ projectId, branch: "kk/locked", baseRef: "main" })),
        )

        expect(existsSync(worktree.path)).toBe(false)
        expect((yield* worktreeOf(worktree.id)).status).toBe("removed")
      }),
    ),
  )
})

describe("force removal", () => {
  const cases: ReadonlyArray<readonly [string, (root: string, path: string) => void]> = [
    ["has uncommitted changes", (_root, path) => writeFileSync(join(path, "draft.txt"), "unsaved")],
    ["is locked", (root, path) => void git(root, "worktree", "lock", path)],
    ["is already gone from disk", (_root, path) => rmSync(path, { recursive: true, force: true })],
    [
      "is locked and already gone from disk",
      (root, path) => {
        git(root, "worktree", "lock", path)
        rmSync(path, { recursive: true, force: true })
      },
    ],
  ]
  for (const [state, arrange] of cases) {
    it.live(`deletes a checkout that ${state}`, () =>
      withRepo(({ root, projectId }) =>
        Effect.gen(function* () {
          const thread = yield* createThread(projectId, "old", "kk/old")
          yield* waitUntilSetUp(thread.worktreeId)
          const worktree = yield* worktreeOf(thread.worktreeId)
          arrange(root, worktree.path)

          yield* Worktrees.use((worktrees) => worktrees.remove(worktree.id, "keep"))
          yield* Worktrees.use((worktrees) => worktrees.create({ projectId, branch: "kk/old", baseRef: "main" }))

          expect((yield* worktreeOf(worktree.id)).status).toBe("removed")
          expect(existsSync(worktree.path)).toBe(false)
          expect(git(root, "worktree", "list", "--porcelain")).not.toContain(`worktree ${worktree.path}\n`)
        }),
      ),
    )
  }
})

describe("checkout states", () => {
  it.live("reports clean, dirty and missing checkouts, and leaves removed worktrees out", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const ids: Record<string, string> = {}
        for (const name of ["clean", "dirty", "missing", "removed"]) {
          const thread = yield* createThread(projectId, name, `kk/${name}`)
          yield* waitUntilSetUp(thread.worktreeId)
          ids[name] = thread.worktreeId!
        }
        writeFileSync(join((yield* worktreeOf(ids["dirty"]!)).path, "draft.txt"), "unsaved")
        rmSync((yield* worktreeOf(ids["missing"]!)).path, { recursive: true, force: true })
        yield* Worktrees.use((worktrees) => worktrees.remove(ids["removed"]!, "keep"))

        const checkouts = yield* Worktrees.use((worktrees) => worktrees.checkouts)

        expect(checkouts).toHaveLength(3)
        expect(checkouts).toEqual(
          expect.arrayContaining([
            { id: ids["clean"], state: "clean" },
            { id: ids["dirty"], state: "dirty" },
            { id: ids["missing"], state: "missing" },
          ]),
        )
      }),
    ),
  )

  it.live("reports one worktree as clean once its changes are committed", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "commit", "kk/commit")
        yield* waitUntilSetUp(thread.worktreeId)
        const { id, path } = yield* worktreeOf(thread.worktreeId)
        const stateOf = Worktrees.use((worktrees) => worktrees.checkoutState(id))

        writeFileSync(join(path, "draft.txt"), "work")
        expect(yield* stateOf).toBe("dirty")

        git(path, "add", "draft.txt")
        git(path, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "work")
        expect(yield* stateOf).toBe("clean")
      }),
    ),
  )

  it.live("reports untracked files as dirty when git status hides them", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "untracked", "kk/untracked")
        yield* waitUntilSetUp(thread.worktreeId)
        const { id, path } = yield* worktreeOf(thread.worktreeId)
        git(path, "config", "status.showUntrackedFiles", "no")
        writeFileSync(join(path, "draft.txt"), "work")

        expect(yield* Worktrees.use((worktrees) => worktrees.checkoutState(id))).toBe("dirty")
      }),
    ),
  )
})

describe("startup", () => {
  it.live("fails setup a quit or crash interrupted, the same way on every start", () =>
    withRepo(({ projectId, restart }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "interrupted", "kk/interrupted")
        yield* waitUntilSetUp(thread.worktreeId)
        const sql = yield* SqlClient.SqlClient
        yield* sql`UPDATE worktree SET status = 'preparing', setup_log = 'installing' WHERE id = ${thread.worktreeId}`

        const [first] = yield* restart
        expect(first?.status).toBe("failed")
        expect(first?.setupLog ?? "").toMatch(/^installing\n.*interrupted/)

        const [second] = yield* restart
        expect(second).toStrictEqual(first)
      }),
    ),
  )
})

describe("thread changes", () => {
  it.live("a worktree made from a detached root keeps the root's commit as its base", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const base = commit(root, "base")
        git(root, "checkout", "-q", "--detach")
        const baseRef = yield* Worktrees.use((worktrees) => worktrees.currentBranch(projectId))
        expect(baseRef).toBe(base)

        const thread = yield* Threads.use((threads) =>
          threads.create({
            projectId,
            title: "detached",
            provider: "claude",
            model: "claude-sonnet-5-5",
            worktree: { branch: "kk/detached", baseRef },
          }),
        )
        yield* waitUntilSetUp(thread.worktreeId)
        const { path } = yield* worktreeOf(thread.worktreeId)
        writeFileSync(join(path, "committed.txt"), "one\n")
        git(path, "add", "committed.txt")
        git(path, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "work")

        const changes = yield* Threads.use((threads) => threads.changes(thread.id, "worktree"))
        expect(changes?.files).toStrictEqual([{ path: "committed.txt", status: "added" }])
      }),
    ),
  )

  it.live("the worktree scope covers commits, edits and new files since the fork, and is null without a worktree", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "diff", "kk/diff")
        yield* waitUntilSetUp(thread.worktreeId)
        const { path } = yield* worktreeOf(thread.worktreeId)
        writeFileSync(join(path, "committed.txt"), "one\n")
        git(path, "add", "committed.txt")
        git(path, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "work")
        writeFileSync(join(path, "new.txt"), "fresh\n")

        const changes = yield* Threads.use((threads) => threads.changes(thread.id, "worktree"))
        expect(changes?.files).toStrictEqual([
          { path: "committed.txt", status: "added" },
          { path: "new.txt", status: "added" },
        ])
        expect(changes?.patch).toContain("diff --git a/new.txt b/new.txt")
        expect(changes?.patch).toContain("+fresh")

        yield* archiveRemovingWorktree(thread.id, { discardChanges: true })
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "worktree"))).toBeNull()

        const inRoot = yield* createThread(projectId, "root")
        expect(yield* Threads.use((threads) => threads.changes(inRoot.id, "worktree"))).toBeNull()
      }),
    ),
  )

  it.live("the turn scope diffs the stored turn base against the turn end, and is null without them", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "turn")
        writeFileSync(join(root, "before-turn.txt"), "old\n")
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()

        const captured = yield* Threads.use((threads) => threads.captureWorkingTree(root))
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: captured }))
        writeFileSync(join(root, "during-turn.txt"), "new\n")
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()
        yield* endTurn(thread.id, root)
        writeFileSync(join(root, "after-turn.txt"), "mine\n")

        const changes = yield* Threads.use((threads) => threads.changes(thread.id, "turn"))
        expect(changes?.files).toStrictEqual([{ path: "during-turn.txt", status: "added" }])

        const missing = yield* Threads.use((threads) => threads.captureWorkingTree(join(root, "missing")))
        expect(missing).toBeNull()
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toStrictEqual(changes)
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: missing }))
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()
      }),
    ),
  )

  it.live("undoing a turn restores what it edited, deleted and added, and leaves other files alone", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "undo")
        writeFileSync(join(root, "edited.txt"), "before\n")
        writeFileSync(join(root, "deleted.txt"), "keep me\n")
        git(root, "add", "edited.txt", "deleted.txt")
        writeFileSync(join(root, "untouched.txt"), "mine\n")
        const base = yield* Threads.use((threads) => threads.captureWorkingTree(root))
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: base }))

        writeFileSync(join(root, "edited.txt"), "after\n")
        rmSync(join(root, "deleted.txt"))
        writeFileSync(join(root, "added.txt"), "new\n")
        yield* endTurn(thread.id, root)
        yield* Threads.use((threads) => threads.undoTurn(thread.id))

        expect(readFileSync(join(root, "edited.txt"), "utf8")).toBe("before\n")
        expect(readFileSync(join(root, "deleted.txt"), "utf8")).toBe("keep me\n")
        expect(existsSync(join(root, "added.txt"))).toBe(false)
        expect(readFileSync(join(root, "untouched.txt"), "utf8")).toBe("mine\n")
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()
      }),
    ),
  )

  it.live("undoing a turn that replaced a file with a directory restores the file", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "file-to-directory")
        writeFileSync(join(root, "config"), "file\n")
        git(root, "add", "config")
        const base = yield* Threads.use((threads) => threads.captureWorkingTree(root))
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: base }))

        rmSync(join(root, "config"))
        mkdirSync(join(root, "config"))
        writeFileSync(join(root, "config", "app.json"), "{}\n")
        writeFileSync(join(root, "added.txt"), "new\n")
        yield* endTurn(thread.id, root)
        yield* Threads.use((threads) => threads.undoTurn(thread.id))

        expect(readFileSync(join(root, "config"), "utf8")).toBe("file\n")
        expect(existsSync(join(root, "added.txt"))).toBe(false)
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()
      }),
    ),
  )

  it.live("undoing a turn that replaced a directory with a file restores the directory", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "directory-to-file")
        mkdirSync(join(root, "config"))
        writeFileSync(join(root, "config", "app.json"), "{}\n")
        git(root, "add", "config")
        const base = yield* Threads.use((threads) => threads.captureWorkingTree(root))
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: base }))

        rmSync(join(root, "config"), { recursive: true })
        writeFileSync(join(root, "config"), "file\n")
        writeFileSync(join(root, "added.txt"), "new\n")
        yield* endTurn(thread.id, root)
        yield* Threads.use((threads) => threads.undoTurn(thread.id))

        expect(readFileSync(join(root, "config", "app.json"), "utf8")).toBe("{}\n")
        expect(existsSync(join(root, "added.txt"))).toBe(false)
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()
      }),
    ),
  )

  it.live(
    "rewinding across multiple turns restores earlier files, preserves gitignored files, and restores prior turn diff",
    () =>
      withRepo(({ root, projectId }) =>
        Effect.gen(function* () {
          const thread = yield* createThread(projectId, "rewind-multi")
          const threads = yield* Threads
          const messages = yield* Messages
          writeFileSync(join(root, ".gitignore"), "ignored.log\n")
          writeFileSync(join(root, "app.ts"), "v0\n")
          writeFileSync(join(root, "keep.ts"), "orig\n")
          git(root, "add", ".gitignore", "app.ts", "keep.ts")
          writeFileSync(join(root, "ignored.log"), "runtime cache\n")

          const t1Base = yield* threads.captureWorkingTree(root)
          yield* messages.insert({
            id: "u1",
            threadId: thread.id,
            role: "user",
            parts: [{ type: "text", text: "first turn prompt" }],
            createdAt: "2026-12-19T00:00:01.000Z",
            completedAt: "2026-12-19T00:00:01.000Z",
            usage: null,
            forkPoint: null,
          })
          yield* threads.recordTurnBase({ threadId: thread.id, tree: t1Base })
          yield* threads.recordTurnCheckpoint({ threadId: thread.id, messageId: "u1", baseTree: t1Base! })
          writeFileSync(join(root, "app.ts"), "v1\n")
          const t1End = yield* threads.captureWorkingTree(root)
          yield* threads.recordTurnEnd({ threadId: thread.id, tree: t1End, messageId: "u1" })
          yield* messages.insert({
            id: "a1",
            threadId: thread.id,
            role: "assistant",
            parts: [{ type: "text", text: "done 1" }],
            createdAt: "2026-12-19T00:00:02.000Z",
            completedAt: "2026-12-19T00:00:02.000Z",
            usage: null,
            forkPoint: null,
          })

          const t2Base = yield* threads.captureWorkingTree(root)
          yield* messages.insert({
            id: "u2",
            threadId: thread.id,
            role: "user",
            parts: [{ type: "text", text: "second turn prompt" }],
            createdAt: "2026-12-19T00:00:03.000Z",
            completedAt: "2026-12-19T00:00:03.000Z",
            usage: null,
            forkPoint: null,
          })
          yield* threads.recordTurnBase({ threadId: thread.id, tree: t2Base })
          yield* threads.recordTurnCheckpoint({ threadId: thread.id, messageId: "u2", baseTree: t2Base! })
          writeFileSync(join(root, "app.ts"), "v2\n")
          rmSync(join(root, "keep.ts"))
          writeFileSync(join(root, "added-in-t2.ts"), "bad\n")
          const t2End = yield* threads.captureWorkingTree(root)
          yield* threads.recordTurnEnd({ threadId: thread.id, tree: t2End, messageId: "u2" })
          yield* messages.insert({
            id: "a2",
            threadId: thread.id,
            role: "assistant",
            parts: [{ type: "text", text: "done 2" }],
            createdAt: "2026-12-19T00:00:04.000Z",
            completedAt: "2026-12-19T00:00:04.000Z",
            usage: null,
            forkPoint: null,
          })

          const t3Base = yield* threads.captureWorkingTree(root)
          yield* messages.insert({
            id: "u3",
            threadId: thread.id,
            role: "user",
            parts: [{ type: "text", text: "third turn prompt" }],
            createdAt: "2026-12-19T00:00:05.000Z",
            completedAt: "2026-12-19T00:00:05.000Z",
            usage: null,
            forkPoint: null,
          })
          yield* threads.recordTurnBase({ threadId: thread.id, tree: t3Base })
          yield* threads.recordTurnCheckpoint({ threadId: thread.id, messageId: "u3", baseTree: t3Base! })
          writeFileSync(join(root, "app.ts"), "v3\n")
          writeFileSync(join(root, "added-in-t3.ts"), "worse\n")
          const t3End = yield* threads.captureWorkingTree(root)
          yield* threads.recordTurnEnd({ threadId: thread.id, tree: t3End, messageId: "u3" })

          const beforeList = yield* messages.list(thread.id)
          expect(beforeList.filter((m) => m.hasCheckpoint).map((m) => m.id)).toStrictEqual(["u1", "u2", "u3"])

          const rewound = yield* threads.rewind({ threadId: thread.id, messageId: "u2", files: "restore" })

          expect(rewound.restoredPrompt).toBe("second turn prompt")
          expect(rewound.removedMessageIds).toStrictEqual(["u2", "a2", "u3"])
          expect(rewound.restoredFiles.toSorted()).toStrictEqual([
            "added-in-t2.ts",
            "added-in-t3.ts",
            "app.ts",
            "keep.ts",
          ])
          expect(readFileSync(join(root, "app.ts"), "utf8")).toBe("v1\n")
          expect(readFileSync(join(root, "keep.ts"), "utf8")).toBe("orig\n")
          expect(existsSync(join(root, "added-in-t2.ts"))).toBe(false)
          expect(existsSync(join(root, "added-in-t3.ts"))).toBe(false)
          expect(readFileSync(join(root, "ignored.log"), "utf8")).toBe("runtime cache\n")
          expect((yield* messages.list(thread.id)).map((m) => m.id)).toStrictEqual(["u1", "a1"])
          const turnChanges = yield* threads.changes(thread.id, "turn")
          expect(turnChanges?.files.map((file) => file.path)).toStrictEqual(["app.ts"])
        }),
      ),
  )

  it.live("rewinding chat only preserves workspace edits while truncating the transcript", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "rewind-keep")
        const threads = yield* Threads
        const messages = yield* Messages
        writeFileSync(join(root, "app.ts"), "v0\n")
        git(root, "add", "app.ts")
        const base = yield* threads.captureWorkingTree(root)
        yield* messages.insert({
          id: "u1",
          threadId: thread.id,
          role: "user",
          parts: [{ type: "text", text: "try this" }],
          createdAt: "2026-12-19T00:00:01.000Z",
          completedAt: "2026-12-19T00:00:01.000Z",
          usage: null,
          forkPoint: null,
        })
        yield* threads.recordTurnCheckpoint({ threadId: thread.id, messageId: "u1", baseTree: base! })
        writeFileSync(join(root, "app.ts"), "v1\n")

        const rewound = yield* threads.rewind({ threadId: thread.id, messageId: "u1", files: "keep" })

        expect(rewound.restoredPrompt).toBe("try this")
        expect(rewound.restoredFiles).toStrictEqual([])
        expect(readFileSync(join(root, "app.ts"), "utf8")).toBe("v1\n")
        expect(yield* messages.list(thread.id)).toStrictEqual([])
      }),
    ),
  )

  it.live("fails with CheckpointExpiredError and leaves messages intact when the stored tree is missing", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "rewind-expired")
        const threads = yield* Threads
        const messages = yield* Messages
        yield* messages.insert({
          id: "u1",
          threadId: thread.id,
          role: "user",
          parts: [{ type: "text", text: "old prompt" }],
          createdAt: "2026-12-19T00:00:01.000Z",
          completedAt: "2026-12-19T00:00:01.000Z",
          usage: null,
          forkPoint: null,
        })
        yield* threads.recordTurnCheckpoint({
          threadId: thread.id,
          messageId: "u1",
          baseTree: "0000000000000000000000000000000000000000",
        })

        const error = yield* Effect.flip(threads.rewind({ threadId: thread.id, messageId: "u1", files: "restore" }))

        expect(error._tag).toBe("CheckpointExpiredError")
        expect((yield* messages.list(thread.id)).map((m) => m.id)).toStrictEqual(["u1"])
      }),
    ),
  )

  it.live("runs hinacode.json setupScript and settleScript and retries failed setup in place", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const flagFile = join(root, "allow-setup")
        writeFileSync(
          join(root, "hinacode.json"),
          JSON.stringify({
            setupScript: `test -f "${flagFile}" && echo "ok" > setup-ran.txt`,
            settleScript: `rm -f setup-ran.txt && echo "settled" > settled.txt`,
          }),
        )
        const worktrees = yield* Worktrees
        const created = yield* worktrees.create({ projectId, branch: "feat/repo-config", baseRef: "HEAD" })
        const first = yield* worktrees.whenPrepared(created.id)
        expect(first.status).toBe("failed")

        writeFileSync(flagFile, "1")
        const retried = yield* worktrees.retrySetup(created.id)
        expect(retried.status).toBe("preparing")
        const ready = yield* worktrees.whenPrepared(created.id)
        expect(ready.status).toBe("ready")
        expect(readFileSync(join(ready.path, "setup-ran.txt"), "utf8").trim()).toBe("ok")
        expect(yield* worktrees.retrySetup(created.id)).toStrictEqual(ready)

        yield* worktrees.runSettleScript(created.id)
        expect(existsSync(join(ready.path, "setup-ran.txt"))).toBe(false)
        expect(readFileSync(join(ready.path, "settled.txt"), "utf8").trim()).toBe("settled")
      }),
    ),
  )
})

const endTurn = (threadId: string, cwd: string) =>
  Threads.use((threads) =>
    threads.captureWorkingTree(cwd).pipe(Effect.flatMap((tree) => threads.recordTurnEnd({ threadId, tree }))),
  )

const commit = (cwd: string, message: string) => {
  git(cwd, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", message)
  return git(cwd, "rev-parse", "HEAD").trim()
}

const withOrigin = (root: string) => {
  const origin = join(dirname(root), "origin.git")
  execFileSync("git", ["init", "-q", "--bare", origin])
  git(root, "remote", "add", "origin", origin)
  git(root, "push", "-q", "origin", "main")
  git(root, "switch", "-q", "-c", "feature/login")
  const branchHead = commit(root, "fix login")
  git(root, "push", "-q", "origin", "feature/login")
  git(root, "switch", "-q", "-c", "fork-work", "main")
  const forkHead = commit(root, "fork change")
  git(root, "push", "-q", "origin", "fork-work:refs/pull/8/head")
  git(root, "switch", "-q", "main")
  git(root, "branch", "-q", "-D", "feature/login", "fork-work")
  git(root, "update-ref", "-d", "refs/remotes/origin/feature/login")
  return { branchHead, forkHead }
}

const pullRequestHead = (overrides: Partial<GitHub.PullRequestHead>): GitHub.PullRequestHead => ({
  url: "https://github.com/acme/repo/pull/7",
  number: 7,
  headRefName: "feature/login",
  baseRefName: "main",
  isCrossRepository: false,
  ...overrides,
})

describe("worktrees from pull requests", () => {
  it.live("checks out the pull request's branch, tracking origin so pushes update the pull request", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const { branchHead } = withOrigin(root)
        const worktree = yield* Worktrees.use((worktrees) =>
          worktrees.createFromPullRequest(projectId, pullRequestHead({})),
        )
        expect({ branch: worktree.branch, baseRef: worktree.baseRef }).toStrictEqual({
          branch: "feature/login",
          baseRef: "main",
        })
        expect(git(worktree.path, "rev-parse", "HEAD").trim()).toBe(branchHead)
        expect(git(worktree.path, "rev-parse", "--abbrev-ref", "@{upstream}").trim()).toBe("origin/feature/login")
      }),
    ),
  )

  it.live("checks out a fork's pull request on a local hinacode/pr-<number> branch", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const { forkHead } = withOrigin(root)
        const worktree = yield* Worktrees.use((worktrees) =>
          worktrees.createFromPullRequest(
            projectId,
            pullRequestHead({ number: 8, headRefName: "fork-work", isCrossRepository: true }),
          ),
        )
        expect(worktree.branch).toBe("hinacode/pr-8")
        expect(git(worktree.path, "rev-parse", "HEAD").trim()).toBe(forkHead)
      }),
    ),
  )

  it.live("opens a pull request whose branch another worktree holds on a new branch at the pull request's head", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const { branchHead } = withOrigin(root)
        const first = yield* Worktrees.use((worktrees) =>
          worktrees.createFromPullRequest(projectId, pullRequestHead({})),
        )
        commit(first.path, "unpushed work")

        const second = yield* Worktrees.use((worktrees) =>
          worktrees.createFromPullRequest(projectId, pullRequestHead({})),
        )
        expect(second.branch).toMatch(/^feature\/login-[0-9a-f]{5}$/)
        expect(git(second.path, "rev-parse", "HEAD").trim()).toBe(branchHead)
      }),
    ),
  )
})

describe("branch suggestions", () => {
  it.live("lists local branches newest first, then origin's branches that have no local copy", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        withOrigin(root)
        git(root, "fetch", "-q", "origin")
        git(root, "switch", "-q", "-c", "kk/recent")
        execFileSync(
          "git",
          ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "recent"],
          {
            env: { ...process.env, GIT_COMMITTER_DATE: "2030-01-01T00:00:00" },
          },
        )
        git(root, "switch", "-q", "main")
        const branches = yield* Worktrees.use((worktrees) => worktrees.branches(projectId))
        expect(branches).toStrictEqual(["kk/recent", "main", "origin/feature/login"])
      }),
    ),
  )
})

describe("project root checkout", () => {
  it.live("switches the root to a fetched origin branch on a local branch that tracks it", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const { branchHead } = withOrigin(root)
        yield* Worktrees.use((worktrees) => worktrees.fetch(projectId))
        const thread = yield* createThread(projectId, "root")
        yield* Worktrees.use((worktrees) => worktrees.checkout(projectId, "origin/feature/login", thread.id))
        expect(git(root, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("feature/login")
        expect(git(root, "rev-parse", "HEAD").trim()).toBe(branchHead)
        expect(git(root, "rev-parse", "--abbrev-ref", "@{upstream}").trim()).toBe("origin/feature/login")
      }),
    ),
  )

  it.live("checks out a fork's pull request in the root on a local hinacode/pr-<number> branch", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const { forkHead } = withOrigin(root)
        const thread = yield* createThread(projectId, "root")
        yield* Worktrees.use((worktrees) =>
          worktrees.checkoutPullRequest(
            projectId,
            pullRequestHead({ number: 8, headRefName: "fork-work", isCrossRepository: true }),
            thread.id,
          ),
        )
        expect(git(root, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("hinacode/pr-8")
        expect(git(root, "rev-parse", "HEAD").trim()).toBe(forkHead)
      }),
    ),
  )

  it.live("refuses a switch that would overwrite uncommitted work in the root, and keeps the work", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        writeFileSync(join(root, "notes.txt"), "main\n")
        git(root, "add", "notes.txt")
        commit(root, "add notes")
        git(root, "switch", "-q", "-c", "other")
        writeFileSync(join(root, "notes.txt"), "other\n")
        git(root, "add", "notes.txt")
        commit(root, "other notes")
        git(root, "switch", "-q", "main")
        writeFileSync(join(root, "notes.txt"), "draft\n")
        const thread = yield* createThread(projectId, "root")

        const error = yield* Effect.flip(
          Worktrees.use((worktrees) => worktrees.checkout(projectId, "other", thread.id)),
        )
        expect(error.message).toContain("notes.txt")
        expect(git(root, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main")
        expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("draft\n")
      }),
    ),
  )

  it.live("refuses to switch branches while another thread runs in the root", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        git(root, "branch", "other")
        const busy = yield* createThread(projectId, "busy")
        yield* Threads.use((threads) => threads.update({ id: busy.id, status: "running" }))
        const thread = yield* createThread(projectId, "root")

        const switched = yield* Effect.exit(
          Worktrees.use((worktrees) => worktrees.checkout(projectId, "other", thread.id)),
        )
        expect(switched._tag).toBe("Failure")
        expect(git(root, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main")
      }),
    ),
  )
})

const commitFile = (cwd: string, name: string, content: string) => {
  writeFileSync(join(cwd, name), content)
  git(cwd, "add", name)
  commit(cwd, `write ${name}`)
}

const startOn = (projectId: string, target: CheckoutTarget) =>
  Effect.gen(function* () {
    const { id } = yield* createThread(projectId, "root")
    const { thread } = yield* Threads.use((threads) => threads.prepareWorkspace(id, { mode: "local", target }))
    return { thread, worktree: thread.worktreeId === null ? null : yield* worktreeOf(thread.worktreeId) }
  })

const startOnBranch = (projectId: string, ref: string) => startOn(projectId, { _tag: "branch", ref })

const addWorktree = (root: string, branch: string, folder = "elsewhere") => {
  const parent = join(realpathSync(dirname(root)), folder)
  mkdirSync(parent, { recursive: true })
  writeFileSync(join(parent, "neighbour.txt"), "")
  git(root, "worktree", "add", "-q", "-b", branch, join(parent, "checkout"))
  return join(parent, "checkout")
}

const headOfRoot = (root: string) => git(root, "branch", "--show-current").trim()

describe("picking a branch that another worktree has checked out", () => {
  it.live("works in that worktree, with its uncommitted changes, and leaves the root alone", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const holder = yield* worktreeOf((yield* createThread(projectId, "first", "feat/taken")).worktreeId)
        yield* waitUntilSetUp(holder.id)
        writeFileSync(join(holder.path, "draft.txt"), "wip")
        writeFileSync(join(root, "root-draft.txt"), "wip")

        const { worktree } = yield* startOnBranch(projectId, "feat/taken")

        expect(worktree?.id).toBe(holder.id)
        expect(readFileSync(join(holder.path, "draft.txt"), "utf8")).toBe("wip")
        expect(headOfRoot(root)).toBe("main")
        expect(git(root, "status", "--porcelain").trim()).toBe("?? root-draft.txt")
      }),
    ),
  )

  it.live("goes there while threads run in the root and in the worktree", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const first = yield* createThread(projectId, "first", "feat/taken")
        const busy = yield* createThread(projectId, "busy")
        for (const { id } of [first, busy]) {
          yield* Threads.use((threads) => threads.update({ id, status: "running" }))
        }
        expect((yield* startOnBranch(projectId, "feat/taken")).worktree?.id).toBe(first.worktreeId)
      }),
    ),
  )

  it.live("records the branch the worktree really has when it moved off the one HinaCode created", () =>
    withRepo(({ projectId }) =>
      Effect.gen(function* () {
        const holder = yield* worktreeOf((yield* createThread(projectId, "first", "feat/before")).worktreeId)
        git(holder.path, "switch", "-q", "-c", "feat/after")
        const { worktree } = yield* startOnBranch(projectId, "feat/after")
        expect(worktree).toMatchObject({ id: holder.id, branch: "feat/after" })
      }),
    ),
  )

  it.live("works in a worktree the user made, and never deletes it from disk", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const path = addWorktree(root, "feat/by-hand")
        const { thread, worktree } = yield* startOnBranch(projectId, "feat/by-hand")
        expect(worktree).toMatchObject({ path, branch: "feat/by-hand", status: "ready" })

        yield* archiveRemovingWorktree(thread.id, { discardChanges: true })
        expect((yield* worktreeOf(thread.worktreeId)).status).toBe("ready")
        yield* Worktrees.use((worktrees) => worktrees.remove(worktree!.id, "force"))
        expect((yield* worktreeOf(thread.worktreeId)).status).toBe("removed")
        expect(git(path, "branch", "--show-current").trim()).toBe("feat/by-hand")

        const again = yield* startOnBranch(projectId, "feat/by-hand")
        expect(again.worktree).toMatchObject({ id: worktree!.id, status: "ready" })
      }),
    ),
  )

  it.live("works in the worktree that holds a picked origin branch or pull request", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        withOrigin(root)
        const holder = yield* Worktrees.use((worktrees) =>
          worktrees.createFromPullRequest(projectId, pullRequestHead({})),
        )
        const owner = yield* createThread(projectId, "root")
        const fromOrigin = yield* startOnBranch(projectId, "origin/feature/login")
        const fromPullRequest = yield* Worktrees.use((worktrees) =>
          worktrees.checkoutPullRequest(projectId, pullRequestHead({}), owner.id),
        )
        expect([fromOrigin.worktree?.id, fromPullRequest?.id]).toStrictEqual([holder.id, holder.id])
        expect(headOfRoot(root)).toBe("main")
      }),
    ),
  )

  it.live("goes to the worktree when git refuses a branch that the list did not show as taken", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const path = addWorktree(root, "feat/rebasing")
        commitFile(path, "notes.txt", "theirs\n")
        commitFile(root, "notes.txt", "ours\n")
        expect(() => git(path, "-c", "user.email=t@t", "-c", "user.name=t", "rebase", "-q", "main")).toThrow()
        expect(git(root, "worktree", "list", "--porcelain")).not.toContain("feat/rebasing")

        const { worktree } = yield* startOnBranch(projectId, "feat/rebasing")
        expect(worktree).toMatchObject({ path, branch: "feat/rebasing" })
        expect(git(path, "status")).toContain("rebase in progress")
        expect(headOfRoot(root)).toBe("main")

        const forked = yield* createThread(projectId, "fork", "feat/rebasing")
        expect((yield* worktreeOf(forked.worktreeId)).branch).toMatch(/^feat\/rebasing-[0-9a-f]{5}$/)
      }),
    ),
  )

  it.live("clears the record of a deleted worktree, and only that one, then switches the root", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const gone = addWorktree(root, "feat/gone")
        const other = addWorktree(root, "feat/other", "other-place")
        rmSync(gone, { recursive: true })
        rmSync(other, { recursive: true })

        const { thread } = yield* startOnBranch(projectId, "feat/gone")
        expect(thread.worktreeId).toBeNull()
        expect(headOfRoot(root)).toBe("feat/gone")
        expect(git(root, "worktree", "list", "--porcelain")).toContain(other)
      }),
    ),
  )

  it.live("switches the root when the only worktree HinaCode made was deleted by hand", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const first = yield* createThread(projectId, "first", "feat/deleted")
        const { path } = yield* worktreeOf(first.worktreeId)
        yield* waitUntilSetUp(first.worktreeId)
        rmSync(path, { recursive: true })

        expect((yield* startOnBranch(projectId, "feat/deleted")).thread.worktreeId).toBeNull()
        expect(headOfRoot(root)).toBe("feat/deleted")

        const refused = yield* Effect.flip(Worktrees.use((worktrees) => worktrees.restore(first.worktreeId!)))
        expect(refused._tag).toBe("BranchTakenError")
        expect((yield* worktreeOf(first.worktreeId)).branch).toBe("feat/deleted")
        expect(git(root, "branch", "--list", "feat/deleted-*").trim()).toBe("")
      }),
    ),
  )

  for (const [name, lose] of [
    [
      "locked",
      (root: string, path: string) => {
        git(root, "worktree", "lock", path)
        rmSync(path, { recursive: true })
      },
    ],
    ["on a drive that is gone", (_: string, path: string) => rmSync(dirname(path), { recursive: true })],
    [
      "on an empty mount point",
      (_: string, path: string) => {
        rmSync(dirname(path), { recursive: true })
        mkdirSync(dirname(path))
      },
    ],
  ] as const) {
    it.live(`keeps the record of a missing worktree that is ${name}, and says so without git's words`, () =>
      withRepo(({ root, projectId }) =>
        Effect.gen(function* () {
          const path = addWorktree(root, "feat/away", "media/usb")
          lose(root, path)
          const error = yield* Effect.flip(startOnBranch(projectId, "feat/away"))
          expect(error._tag).toBe("WorktreeUnreachableError")
          expect(error.message).not.toContain("already used by worktree")
          expect(git(root, "worktree", "list", "--porcelain")).toContain(path)
          expect(headOfRoot(root)).toBe("main")
        }),
      ),
    )
  }

  it.live("lists the branches other worktrees have checked out, without the root's own", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        addWorktree(root, "feat/taken")
        git(root, "branch", "free")
        rmSync(addWorktree(root, "feat/deleted", "other-place"), { recursive: true })
        expect(yield* Worktrees.use((worktrees) => worktrees.takenBranches(projectId))).toStrictEqual(["feat/taken"])
      }),
    ),
  )
})

describe("fetching origin", () => {
  it.effect("fetches a project's origin at most once per interval", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        withOrigin(root)
        const fetch = Worktrees.use((worktrees) => worktrees.fetch(projectId))
        const hasOriginBranch = () => git(root, "for-each-ref", "refs/remotes/origin/feature/login").trim() !== ""

        yield* fetch
        expect(hasOriginBranch()).toBe(true)

        git(root, "update-ref", "-d", "refs/remotes/origin/feature/login")
        yield* fetch
        expect(hasOriginBranch()).toBe(false)

        yield* TestClock.adjust(WorktreesLayer.FETCH_INTERVAL)
        yield* fetch
        expect(hasOriginBranch()).toBe(true)
      }),
    ),
  )

  it.effect("fetches again right after a fetch that failed", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        withOrigin(root)
        const origin = git(root, "remote", "get-url", "origin").trim()
        const fetch = Worktrees.use((worktrees) => worktrees.fetch(projectId))
        const hasOriginBranch = () => git(root, "for-each-ref", "refs/remotes/origin/feature/login").trim() !== ""

        git(root, "update-ref", "-d", "refs/remotes/origin/feature/login")
        git(root, "remote", "set-url", "origin", join(dirname(root), "missing.git"))
        yield* Effect.exit(fetch)
        expect(hasOriginBranch()).toBe(false)

        git(root, "remote", "set-url", "origin", origin)
        yield* fetch
        expect(hasOriginBranch()).toBe(true)
      }),
    ),
  )
})

const pushFromElsewhere = (root: string) => {
  withOrigin(root)
  git(root, "fetch", "-q", "origin")
  git(root, "remote", "set-head", "origin", "main")
  const elsewhere = join(dirname(root), "elsewhere")
  execFileSync("git", ["clone", "-q", "-b", "main", join(dirname(root), "origin.git"), elsewhere])
  const pushed = commit(elsewhere, "merged meanwhile")
  git(elsewhere, "push", "-q", "origin", "main")
  return pushed
}
const fetchProject = (projectId: string) => Worktrees.use((worktrees) => worktrees.fetch(projectId))
const localMain = (root: string) => git(root, "rev-parse", "refs/heads/main").trim()

describe("fast-forwarding the local default branch after a fetch", () => {
  it.live("pulls main into a clean root that has it checked out", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const pushed = pushFromElsewhere(root)
        yield* fetchProject(projectId)
        expect(localMain(root)).toBe(pushed)
        expect(git(root, "rev-parse", "HEAD").trim()).toBe(pushed)
        expect(git(root, "status", "--porcelain").trim()).toBe("")
      }),
    ),
  )

  it.live("moves main when nothing has it checked out", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const pushed = pushFromElsewhere(root)
        git(root, "switch", "-q", "-c", "elsewhere-work")
        yield* fetchProject(projectId)
        expect(localMain(root)).toBe(pushed)
        expect(git(root, "branch", "--show-current").trim()).toBe("elsewhere-work")
      }),
    ),
  )

  it.live("leaves main alone when it has commits origin lacks", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        pushFromElsewhere(root)
        const unpushed = commit(root, "local only")
        yield* fetchProject(projectId)
        expect(localMain(root)).toBe(unpushed)
      }),
    ),
  )

  it.live("leaves a root with uncommitted changes alone", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        pushFromElsewhere(root)
        const before = localMain(root)
        writeFileSync(join(root, "draft.txt"), "wip")
        yield* fetchProject(projectId)
        expect(localMain(root)).toBe(before)
      }),
    ),
  )

  it.live("leaves the root alone while a thread runs in it", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        pushFromElsewhere(root)
        const before = localMain(root)
        const busy = yield* createThread(projectId, "root")
        yield* Threads.use((threads) => threads.update({ id: busy.id, status: "running" }))
        yield* fetchProject(projectId)
        expect(localMain(root)).toBe(before)
      }),
    ),
  )
})

describe("new worktree from origin's default branch", () => {
  it.live("forks from what origin has after a fetch, without tracking it", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        withOrigin(root)
        git(root, "fetch", "-q", "origin")
        git(root, "remote", "set-head", "origin", "main")
        const elsewhere = join(dirname(root), "elsewhere")
        execFileSync("git", ["clone", "-q", "-b", "main", join(dirname(root), "origin.git"), elsewhere])
        const pushed = commit(elsewhere, "merged meanwhile")
        git(elsewhere, "push", "-q", "origin", "main")

        yield* Worktrees.use((worktrees) => worktrees.fetch(projectId))
        const baseRef = yield* Worktrees.use((worktrees) => worktrees.defaultBranch(projectId))
        expect(baseRef).toBe("origin/main")
        const worktree = yield* Worktrees.use((worktrees) =>
          worktrees.create({ projectId, branch: "kk/fresh", baseRef }),
        )
        expect(git(worktree.path, "rev-parse", "HEAD").trim()).toBe(pushed)
        expect(git(worktree.path, "for-each-ref", "--format=%(upstream)", "refs/heads/kk/fresh").trim()).toBe("")
      }),
    ),
  )
})

type GitRun = Git.Git["Service"]["run"]

const makeInterference = (command: string, times: number, interfere: (run: GitRun) => GitRun) => {
  const state = { armed: false, attempts: 0 }
  const wrapGit = (inner: Git.Git["Service"]) =>
    Git.Git.of({
      ...inner,
      run: (cwd, args, options) =>
        Effect.suspend(() => {
          if (!state.armed || !args.join(" ").startsWith(command)) return inner.run(cwd, args, options)
          state.attempts += 1
          return (state.attempts <= times ? interfere(inner.run) : inner.run)(cwd, args, options)
        }),
    })
  return { state, wrapGit }
}

const failWith = (stderr: string) => (): GitRun => (_, args) =>
  Effect.fail(new Git.CommandError({ command: "git", args, exitCode: 128, stderr }))

const besideHalfWrittenRecord =
  (run: GitRun): GitRun =>
  (cwd, args, options) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const record = join(cwd, ".git", "worktrees", "half-written")
        mkdirSync(record, { recursive: true })
        writeFileSync(join(record, "gitdir"), join(cwd, "..", "half-written", ".git"))
        writeFileSync(join(record, "HEAD"), "ref: refs/heads/half-written")
        writeFileSync(join(record, "commondir"), "")
        return record
      }),
      () => run(cwd, args, options),
      (record) => Effect.sync(() => rmSync(record, { recursive: true })),
    )

describe("another worktree changing at the same moment", () => {
  for (const stderr of [
    "fatal: Invalid path '/repo/.git/worktrees': No such file or directory\n",
    "fatal: failed to read '.git/worktrees/other/locked': No such file or directory\n",
    "fatal: failed to read .git/worktrees/other/commondir: Success\n",
    "fatal: failed to read .git/worktrees/other/commondir: Numerical result out of range\n",
  ]) {
    it.live(`creates a thread although the list first stops with ${stderr.trim()}`, () => {
      const { state, wrapGit } = makeInterference("worktree list", 1, failWith(stderr))
      return withRepo(
        ({ projectId }) =>
          Effect.gen(function* () {
            state.armed = true
            const thread = yield* createThread(projectId, "new", "feat/new")
            expect((yield* worktreeOf(thread.worktreeId)).branch).toBe("feat/new")
            expect(state.attempts).toBe(2)
          }),
        { wrapGit },
      )
    })
  }

  for (const command of ["worktree list", "worktree add"]) {
    it.live(`creates a thread when real git fails in \`${command}\``, () => {
      const { state, wrapGit } = makeInterference(command, 2, besideHalfWrittenRecord)
      return withRepo(
        ({ root, projectId }) =>
          Effect.gen(function* () {
            state.armed = true
            const thread = yield* createThread(projectId, "new", "feat/new")
            const { path, branch } = yield* worktreeOf(thread.worktreeId)
            expect(branch).toBe("feat/new")
            expect(git(path, "branch", "--show-current").trim()).toBe("feat/new")
            expect(git(root, "branch", "--list", "feat/*").trim()).toBe("+ feat/new")
            expect(state.attempts).toBe(3)
          }),
        { wrapGit },
      )
    })
  }

  for (const command of ["worktree list", "branch --force", "worktree add"]) {
    it.live(`unarchives a thread with its worktree when real git fails in \`${command}\``, () => {
      const { state, wrapGit } = makeInterference(command, 2, besideHalfWrittenRecord)
      return withRepo(
        ({ root, projectId }) =>
          Effect.gen(function* () {
            const thread = yield* createThread(projectId, "back", "feat/back")
            const { path } = yield* worktreeOf(thread.worktreeId)
            yield* waitUntilSetUp(thread.worktreeId)
            commitFile(path, "first.txt", "kept\n")
            commitFile(path, "second.txt", "kept\n")
            const head = git(path, "rev-parse", "HEAD").trim()
            yield* archiveRemovingWorktree(thread.id)
            yield* waitUntilDeleted(path)
            yield* waitUntilUnregistered(root, path)
            git(root, "branch", "--force", "feat/back", `${head}~1`)

            state.armed = true
            yield* Threads.use((threads) => threads.unarchive(thread.id))
            const restored = yield* worktreeOf(thread.worktreeId)
            expect(restored).toMatchObject({ path, branch: "feat/back" })
            expect(restored.status).not.toBe("removed")
            expect(git(path, "rev-parse", "HEAD").trim()).toBe(head)
            expect(state.attempts).toBe(3)
          }),
        { wrapGit },
      )
    })
  }

  it.live("switches the root when real git fails in `switch`", () => {
    const { state, wrapGit } = makeInterference("switch", 2, besideHalfWrittenRecord)
    return withRepo(
      ({ root, projectId }) =>
        Effect.gen(function* () {
          git(root, "branch", "feat/free")
          state.armed = true
          yield* startOnBranch(projectId, "feat/free")
          expect(headOfRoot(root)).toBe("feat/free")
          expect(state.attempts).toBe(3)
        }),
      { wrapGit },
    )
  })

  it.live("gives up after a few tries and says so without git's words", () => {
    const { state, wrapGit } = makeInterference("worktree list", Infinity, besideHalfWrittenRecord)
    return withRepo(
      ({ projectId }) =>
        Effect.gen(function* () {
          state.armed = true
          const error = yield* Effect.flip(createThread(projectId, "new", "feat/new"))
          expect(error._tag).toBe("WorktreesChangingError")
          expect(error.message).not.toMatch(/fatal|\.git|worktree list/)
          expect(state.attempts).toBe(7)
        }),
      { wrapGit },
    )
  })

  for (const stderr of [
    "fatal: not a git repository (or any of the parent directories): .git\n",
    "fatal: failed to read .git/worktrees/other/commondir: Permission denied\n",
    "fatal: failed to read .git/worktrees/other/commondir: Is a directory\n",
    "fatal: Invalid path '/gone/repo': No such file or directory\n",
  ]) {
    it.live(`reports at once ${stderr.trim()}`, () => {
      const { state, wrapGit } = makeInterference("worktree list", Infinity, failWith(stderr))
      return withRepo(
        ({ projectId }) =>
          Effect.gen(function* () {
            state.armed = true
            const error = yield* Effect.flip(createThread(projectId, "new", "feat/new"))
            expect(error._tag).toBe("CommandError")
            expect(error.message).toContain(stderr.trim())
            expect(state.attempts).toBe(1)
          }),
        { wrapGit },
      )
    })
  }
})

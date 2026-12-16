import { execFileSync } from "node:child_process"
import * as SourceControl from "./SourceControl.ts"
import { randomUUID } from "node:crypto"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  watch,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { NodeServices } from "@effect/platform-node"
import { Context, Deferred, Effect, Fiber, Layer, ManagedRuntime, PubSub } from "effect"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import type { PushEvent } from "../../shared/contract.ts"
import type { Thread, Worktree } from "../../shared/domain.ts"
import * as Db from "../db/client.ts"
import * as AgentAccounts from "./AgentAccounts.ts"
import { Events } from "./Events.ts"
import * as Git from "./Git.ts"
import * as GitHub from "./GitHub.ts"
import { Projects } from "./Projects.ts"
import * as ProjectsLayer from "./Projects.ts"
import * as PullRequestsLayer from "./PullRequests.ts"
import * as Terminals from "./Terminals.ts"
import { Threads } from "./Threads.ts"
import { Settings } from "./Settings.ts"
import * as SettingsLayer from "./Settings.ts"
import * as ThreadsLayer from "./Threads.ts"
import { Worktrees } from "./Worktrees.ts"
import * as WorktreesLayer from "./Worktrees.ts"
import * as Scratch from "./Scratch.ts"
import * as Secrets from "./Secrets.ts"
import { makeProjectEnvironment } from "./projectEnvironment.ts"

const git = (cwd: string, ...args: Array<string>) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" })

type Services = Threads | Worktrees | Projects | Settings | Secrets.Secrets | SqlClient.SqlClient | Pushes

class Pushes extends Context.Service<Pushes, PubSub.PubSub<PushEvent>>()("test/Pushes") {}

const makeLayer = (
  dbPath: string,
  pushes: PubSub.PubSub<PushEvent>,
  events: Events["Service"] = Events.of({ publish: (event) => Effect.asVoid(PubSub.publish(pushes, event)) }),
  setupTiming: WorktreesLayer.SetupTiming = WorktreesLayer.SETUP_TIMING,
) =>
  ThreadsLayer.layer.pipe(
    Layer.provideMerge(Scratch.layer(mkdtempSync(join(tmpdir(), "kk-scratch-")))),
    Layer.provide(Terminals.layer),
    Layer.provideMerge(WorktreesLayer.layerWithSetupTiming(setupTiming)),
    Layer.provideMerge(ProjectsLayer.layer),
    Layer.provideMerge(Secrets.layer.pipe(Layer.provide(Secrets.noKeyring))),
    Layer.provide(AgentAccounts.layer),
    Layer.provideMerge(SettingsLayer.layer(dirname(dbPath))),
    Layer.provide(
      SourceControl.layer
        .pipe(Layer.provideMerge(Layer.mergeAll(Git.layer, GitHub.layer)))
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

const waitForAllSetups = Worktrees.use((worktrees) => worktrees.list).pipe(
  Effect.flatMap(Effect.forEach((worktree) => waitUntilSetUp(worktree.id))),
  Effect.orDie,
)

const withRepo = <A, E>(
  f: (repo: Repo) => Effect.Effect<A, E, Services>,
  options: {
    readonly events?: (pushes: PubSub.PubSub<PushEvent>) => Events["Service"]
    readonly setupTiming?: Partial<WorktreesLayer.SetupTiming>
    readonly repositories?: ReadonlyArray<string>
  } = {},
) =>
  Effect.gen(function* () {
    const dir = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "kk-worktrees-test-"))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    )
    // FIXME: kept unresolved, since macOS's temp dir is behind the /var symlink and git reports resolved paths
    const root = join(dir, options.repositories === undefined ? "repo" : "acme")
    for (const repository of options.repositories?.map((name) => join(root, name)) ?? [root]) {
      execFileSync("git", ["init", "-q", "-b", "main", repository])
      git(repository, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init")
    }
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
        makeLayer(dbPath, pushes, options.events?.(pushes), { ...WorktreesLayer.SETUP_TIMING, ...options.setupTiming }),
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

  it.live(
    "the setup script sees the project's environment variables over the inherited ones, and its log hides them",
    () =>
      withRepo(({ projectId }) =>
        Effect.gen(function* () {
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              process.env["HC_TEST_SHARED"] = "inherited"
            }),
            () => Effect.sync(() => delete process.env["HC_TEST_SHARED"]),
          )
          const environment = yield* makeProjectEnvironment
          yield* environment.set(projectId, "API_TOKEN", "tok_123")
          yield* environment.set(projectId, "HC_TEST_SHARED", "proj")
          yield* Projects.use((projects) =>
            projects.update({ id: projectId, setupScript: 'printf "%s|%s\\n" "$API_TOKEN" "$HC_TEST_SHARED"' }),
          )
          const thread = yield* createThread(projectId, "variables", "kk/variables")
          const prepared = yield* Worktrees.use((worktrees) => worktrees.whenPrepared(thread.worktreeId!))

          expect(prepared.setupLog).toBe("***|proj\n")
        }).pipe(Effect.scoped),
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

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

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

        const captured = yield* captureAt(projectId, root)
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: captured }))
        writeFileSync(join(root, "during-turn.txt"), "new\n")
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()
        yield* endTurn(thread.id, projectId, root)
        writeFileSync(join(root, "after-turn.txt"), "mine\n")

        const changes = yield* Threads.use((threads) => threads.changes(thread.id, "turn"))
        expect(changes?.files).toStrictEqual([{ path: "during-turn.txt", status: "added" }])

        const missing = yield* captureAt(projectId, join(root, "missing"))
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
        const base = yield* captureAt(projectId, root)
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: base }))

        writeFileSync(join(root, "edited.txt"), "after\n")
        rmSync(join(root, "deleted.txt"))
        writeFileSync(join(root, "added.txt"), "new\n")
        yield* endTurn(thread.id, projectId, root)
        yield* Threads.use((threads) => threads.undoTurn(thread.id))

        expect(readFileSync(join(root, "edited.txt"), "utf8")).toBe("before\n")
        expect(readFileSync(join(root, "deleted.txt"), "utf8")).toBe("keep me\n")
        expect(existsSync(join(root, "added.txt"))).toBe(false)
        expect(readFileSync(join(root, "untouched.txt"), "utf8")).toBe("mine\n")
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()
      }),
    ),
  )

  it.live("undoes nothing in the project root once the thread's worktree is removed", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "removed turn", "kk/removed-turn")
        yield* waitUntilSetUp(thread.worktreeId)
        const { path } = yield* worktreeOf(thread.worktreeId)
        const base = yield* captureAt(projectId, path, thread.worktreeId)
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: base }))
        writeFileSync(join(path, "added.txt"), "new\n")
        yield* endTurn(thread.id, projectId, path, thread.worktreeId)
        yield* Worktrees.use((worktrees) => worktrees.remove(thread.worktreeId!, "force"))
        yield* waitUntilDeleted(path)
        writeFileSync(join(root, "added.txt"), "new\n")

        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()
        expect(yield* Threads.use((threads) => threads.undoTurn(thread.id))).toStrictEqual({ undone: [], kept: [] })
        expect(readFileSync(join(root, "added.txt"), "utf8")).toBe("new\n")
      }),
    ),
  )

  it.live("undoing a turn that replaced a file with a directory restores the file", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "file-to-directory")
        writeFileSync(join(root, "config"), "file\n")
        git(root, "add", "config")
        const base = yield* captureAt(projectId, root)
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: base }))

        rmSync(join(root, "config"))
        mkdirSync(join(root, "config"))
        writeFileSync(join(root, "config", "app.json"), "{}\n")
        writeFileSync(join(root, "added.txt"), "new\n")
        yield* endTurn(thread.id, projectId, root)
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
        const base = yield* captureAt(projectId, root)
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: base }))

        rmSync(join(root, "config"), { recursive: true })
        writeFileSync(join(root, "config"), "file\n")
        writeFileSync(join(root, "added.txt"), "new\n")
        yield* endTurn(thread.id, projectId, root)
        yield* Threads.use((threads) => threads.undoTurn(thread.id))

        expect(readFileSync(join(root, "config", "app.json"), "utf8")).toBe("{}\n")
        expect(existsSync(join(root, "added.txt"))).toBe(false)
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()
      }),
    ),
  )
})

const captureAt = (projectId: string, cwd: string, worktreeId: string | null = null) =>
  Threads.use((threads) => threads.captureWorkingTree({ projectId }, { cwd, worktreeId }))

const endTurn = (threadId: string, projectId: string, cwd: string, worktreeId: string | null = null) =>
  captureAt(projectId, cwd, worktreeId).pipe(
    Effect.flatMap((tree) => Threads.use((threads) => threads.recordTurnEnd({ threadId, tree }))),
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

const withRepositories = <A, E>(f: (repo: Repo) => Effect.Effect<A, E, Services>) =>
  withRepo(f, { repositories: ["web", "api"] })

const createIn = (projectId: string, branch: string, baseRef = "", repositories?: ReadonlyArray<string>) =>
  Worktrees.use((worktrees) =>
    worktrees.create({ projectId, branch, baseRef, ...(repositories === undefined ? {} : { repositories }) }),
  )

const createdIn = (projectId: string, branch: string, baseRef = "", repositories?: ReadonlyArray<string>) =>
  createIn(projectId, branch, baseRef, repositories).pipe(Effect.tap((worktree) => waitUntilSetUp(worktree.id)))

const branchOf = (path: string) => git(path, "branch", "--show-current").trim()

const headOf = (path: string) => git(path, "rev-parse", "HEAD").trim()

const commitOn = (repository: string, branch: string) => {
  git(repository, "switch", "-q", "-c", branch)
  const head = commit(repository, `${branch} work`)
  git(repository, "switch", "-q", "main")
  return head
}

const repositoryNames = (worktree: Worktree) => worktree.repositories.map(({ name }) => name)

const isLink = (path: string) => lstatSync(path).isSymbolicLink()

const writeAt = (path: string, content: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

const failureOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect).pipe(Effect.map((error) => error._tag))

const withLinkedFiles = <A, E>(f: (repo: Repo) => Effect.Effect<A, E, Services>) =>
  withRepo(
    (repo) => {
      writeAt(join(repo.root, "README.md"), "readme")
      writeAt(join(repo.root, ".env"), "KEY=1")
      writeAt(join(repo.root, "docs", "guide.md"), "guide")
      writeAt(join(repo.root, "packages", "shared.txt"), "shared")
      return f(repo)
    },
    { repositories: ["api", "web", "packages/ui"] },
  )

const takeRemovalSkipped = (updates: PubSub.Subscription<PushEvent>) =>
  Effect.gen(function* () {
    while (true) {
      const event = yield* PubSub.take(updates)
      if (event.type === "worktree.removalSkipped") return event
    }
  })

describe("multi-repository projects", () => {
  it.live("creates one folder with a checkout of each repository on one branch, forked from each one's branch", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        git(join(root, "api"), "switch", "-q", "-c", "develop")
        const developHead = commit(join(root, "api"), "develop work")

        const worktree = yield* createdIn(projectId, "kk/both")

        expect(worktree.branch).toBe("kk/both")
        expect(worktree.baseRef).toBe("")
        expect(worktree.repositories).toStrictEqual([
          { name: "api", path: join(root, "api"), baseRef: "develop" },
          { name: "web", path: join(root, "web"), baseRef: "main" },
        ])
        expect(readdirSync(worktree.path).toSorted()).toStrictEqual(["api", "web"])
        expect(branchOf(join(worktree.path, "api"))).toBe("kk/both")
        expect(branchOf(join(worktree.path, "web"))).toBe("kk/both")
        expect(git(join(worktree.path, "api"), "rev-parse", "HEAD").trim()).toBe(developHead)
        expect((yield* worktreeOf(worktree.id)).repositories).toStrictEqual(worktree.repositories)
      }),
    ),
  )

  it.live("runs the setup script once, in the folder", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const log = join(dirname(root), "setup.log")
        yield* Projects.use((projects) => projects.update({ id: projectId, setupScript: `pwd -P >> "${log}"` }))

        const worktree = yield* createdIn(projectId, "kk/setup")

        expect((yield* worktreeOf(worktree.id)).status).toBe("ready")
        expect(readFileSync(log, "utf8")).toBe(`${worktree.path}\n`)
      }),
    ),
  )

  it.live("tells the setup script the repositories and keeps what it leaves in the folder from counting as work", () =>
    withRepositories(({ projectId }) =>
      Effect.gen(function* () {
        yield* Projects.use((projects) =>
          projects.update({ id: projectId, setupScript: 'printf "%s" "$HINACODE_REPOSITORIES" > repositories.txt' }),
        )

        const worktree = yield* createdIn(projectId, "kk/setup-entries")

        expect(readFileSync(join(worktree.path, "repositories.txt"), "utf8")).toBe("api\nweb")
        expect(yield* Worktrees.use((worktrees) => worktrees.checkoutState(worktree.id))).toBe("clean")
        writeFileSync(join(worktree.path, "PLAN.md"), "agent notes\n")
        expect(yield* Worktrees.use((worktrees) => worktrees.checkoutState(worktree.id))).toBe("dirty")
      }),
    ),
  )

  it.live("diffs each repository against its base, with paths under the repository's folder", () =>
    withRepositories(({ projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/diff")
        const web = join(worktree.path, "web")
        writeFileSync(join(web, "committed.txt"), "one\n")
        git(web, "add", "committed.txt")
        commit(web, "work")
        writeFileSync(join(worktree.path, "api", "new.txt"), "fresh\n")

        const changes = yield* Worktrees.use((worktrees) => worktrees.changes(worktree.id))

        expect(changes?.files).toStrictEqual([
          { path: "api/new.txt", status: "added" },
          { path: "web/committed.txt", status: "added" },
        ])
        expect(changes?.patch).toContain("diff --git a/api/new.txt b/api/new.txt")
        expect(changes?.patch).toContain("diff --git a/web/committed.txt b/web/committed.txt")
        expect(changes?.patch).toContain("+fresh")
      }),
    ),
  )

  it.live("is dirty while a repository or the folder itself holds uncommitted work, and missing once deleted", () =>
    withRepositories(({ projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/state")
        const stateOf = Worktrees.use((worktrees) => worktrees.checkoutState(worktree.id))
        expect(yield* stateOf).toBe("clean")

        writeFileSync(join(worktree.path, "api", "draft.txt"), "unsaved")
        expect(yield* stateOf).toBe("dirty")
        rmSync(join(worktree.path, "api", "draft.txt"))
        expect(yield* stateOf).toBe("clean")

        writeFileSync(join(worktree.path, "notes.md"), "plan")
        expect(yield* stateOf).toBe("dirty")

        rmSync(worktree.path, { recursive: true, force: true })
        expect(yield* stateOf).toBe("missing")
      }),
    ),
  )

  it.live("brings back a deleted folder with each checkout on its branch and the root files linked", () =>
    withLinkedFiles(({ projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/restore", "", ["api", "packages/ui"])
        const work = commit(join(worktree.path, "api"), "api work")
        rmSync(worktree.path, { recursive: true, force: true })

        yield* Worktrees.use((worktrees) => worktrees.restore(worktree.id))
        yield* waitUntilSetUp(worktree.id)

        expect(branchOf(join(worktree.path, "api"))).toBe("kk/restore")
        expect(headOf(join(worktree.path, "api"))).toBe(work)
        expect(branchOf(join(worktree.path, "packages", "ui"))).toBe("kk/restore")
        expect(isLink(join(worktree.path, "README.md"))).toBe(true)
        expect(isLink(join(worktree.path, "packages", "shared.txt"))).toBe(true)
        expect(yield* Worktrees.use((worktrees) => worktrees.checkoutState(worktree.id))).toBe("clean")
      }),
    ),
  )

  it.live("brings back an archived folder with each checkout at the commit it had", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/archive")
        const work = commit(join(worktree.path, "api"), "api work")
        const branches = () =>
          ["api", "web"].flatMap((name) => git(join(root, name), "branch", "--list", "kk/archive").trim() || [])

        yield* Worktrees.use((worktrees) =>
          worktrees.exclusive(worktrees.removeWhileExclusive(worktree.id, "force", undefined, { restorable: true })),
        )
        while (branches().length > 0) yield* Effect.sleep("50 millis")
        yield* Worktrees.use((worktrees) => worktrees.restore(worktree.id))
        yield* waitUntilSetUp(worktree.id)

        expect(branchOf(join(worktree.path, "api"))).toBe("kk/archive")
        expect(headOf(join(worktree.path, "api"))).toBe(work)
        expect(branchOf(join(worktree.path, "web"))).toBe("kk/archive")
        expect(yield* Worktrees.use((worktrees) => worktrees.checkoutState(worktree.id))).toBe("clean")
      }),
    ),
  )

  it.live("renames the branch in every repository", () =>
    withRepositories(({ projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/draft")

        const renamed = yield* Worktrees.use((worktrees) => worktrees.renameBranch(worktree.id, "kk/named"))

        expect(renamed.branch).toBe("kk/named")
        expect(branchOf(join(worktree.path, "api"))).toBe("kk/named")
        expect(branchOf(join(worktree.path, "web"))).toBe("kk/named")
      }),
    ),
  )

  it.live("renames the branch back in every repository when one rename fails", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/draft")
        writeFileSync(join(root, "web", ".git", "refs", "heads", "kk", "named.lock"), "")

        const error = yield* Effect.flip(Worktrees.use((worktrees) => worktrees.renameBranch(worktree.id, "kk/named")))

        expect(error._tag).toBe("CommandError")
        expect(branchOf(join(worktree.path, "api"))).toBe("kk/draft")
        expect(branchOf(join(worktree.path, "web"))).toBe("kk/draft")
        expect((yield* worktreeOf(worktree.id)).branch).toBe("kk/draft")
      }),
    ),
  )

  it.live("runs no git in the folder around a source that is no longer a repository", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/gone")
        rmSync(join(root, "api", ".git"), { recursive: true })
        execFileSync("git", ["init", "-q", "-b", "main", root])
        commit(root, "init")
        git(root, "branch", "kk/gone")
        const updates = yield* PubSub.subscribe(yield* Pushes)

        const renaming = yield* Effect.flip(
          Worktrees.use((worktrees) => worktrees.renameBranch(worktree.id, "kk/renamed")),
        )
        expect(renaming.message).toBe(`${join(root, "api")} is no longer a repository`)
        expect(branchOf(join(worktree.path, "web"))).toBe("kk/gone")

        yield* Worktrees.use((worktrees) => worktrees.remove(worktree.id, "force"))

        expect((yield* takeRemovalSkipped(updates)).repositories).toStrictEqual([
          { name: "api", reason: `${join(root, "api")} is no longer a repository` },
        ])
        expect(git(root, "branch", "--list", "kk/gone")).not.toBe("")
        expect(git(join(root, "web"), "branch", "--list", "kk/gone")).toBe("")
      }).pipe(Effect.scoped),
    ),
  )

  it.live("opens a pull request in the only repository when none is named, and asks when there are several", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const origin = join(dirname(root), "web.git")
        execFileSync("git", ["init", "-q", "--bare", origin])
        git(join(root, "web"), "remote", "add", "origin", origin)
        const one = yield* createdIn(projectId, "kk/one", "", ["web"])
        const both = yield* createdIn(projectId, "kk/both")
        const [oneThread, bothThread] = yield* Effect.all([
          createThread(projectId, "one"),
          createThread(projectId, "both"),
        ])
        yield* shareWorktree(oneThread.id, one.id)
        yield* shareWorktree(bothThread.id, both.id)
        const openedIn: Array<string> = []
        const pullRequests = PullRequestsLayer.layer.pipe(
          Layer.provide(
            Layer.mock(SourceControl.SourceControl, {
              createPullRequest: (cwd) =>
                Effect.sync(() => {
                  openedIn.push(cwd)
                  return "https://github.com/acme/web/pull/1"
                }),
            }),
          ),
          Layer.provide(Git.layer),
          Layer.provide(Layer.succeed(Events, Events.of({ publish: () => Effect.void }))),
          Layer.provide(NodeServices.layer),
        )
        const create = (threadId: string) =>
          PullRequestsLayer.PullRequests.use((service) => service.create(threadId)).pipe(Effect.provide(pullRequests))

        expect(yield* create(oneThread.id)).toBe("https://github.com/acme/web/pull/1")
        expect(openedIn).toStrictEqual([join(one.path, "web")])
        expect(git(origin, "branch", "--list", "kk/one")).not.toBe("")
        expect((yield* Effect.flip(create(bothThread.id))).message).toBe(
          "This thread has several repositories. Choose the one to open the pull request in.",
        )
      }),
    ),
  )

  it.live("removal deletes each checkout, the merged branches and the folder, and leaves the repositories alone", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/done")
        const repositories = ["api", "web"].map((name) => join(root, name))

        yield* Worktrees.use((worktrees) => worktrees.remove(worktree.id, "ifMerged"))
        yield* waitUntilDeleted(worktree.path)

        for (const repository of repositories) {
          expect(git(repository, "worktree", "list", "--porcelain")).not.toContain(worktree.path)
          expect(git(repository, "branch", "--list", "kk/done")).toBe("")
          expect(branchOf(repository)).toBe("main")
          expect(git(repository, "status", "--porcelain")).toBe("")
        }
      }),
    ),
  )

  it.live("gives every repository the same suffixed branch when one repository has the branch checked out", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        git(join(root, "web"), "switch", "-q", "-c", "kk/taken")

        const worktree = yield* createdIn(projectId, "kk/taken")

        expect(worktree.branch).toMatch(/^kk\/taken-[0-9a-f]{5}$/)
        expect(branchOf(join(worktree.path, "api"))).toBe(worktree.branch)
        expect(branchOf(join(worktree.path, "web"))).toBe(worktree.branch)
      }),
    ),
  )

  it.live("a repository that fails leaves no checkout in the others and no folder", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        git(join(root, "web"), "branch", "kk/release/blocked")

        const error = yield* Effect.flip(createIn(projectId, "kk/release"))

        expect(error._tag).toBe("CommandError")
        expect(git(join(root, "api"), "worktree", "list", "--porcelain")).not.toContain("kk-release")
        expect(git(join(root, "api"), "branch", "--list", "kk/release")).toBe("")
        const checkouts = join(dirname(root), ".hinacode-worktrees", "acme")
        expect(existsSync(checkouts) ? readdirSync(checkouts) : []).toStrictEqual([])
        expect(yield* Worktrees.use((worktrees) => worktrees.list)).toStrictEqual([])
      }),
    ),
  )

  it.live("refuses to fork a thread, start from a pull request or switch branches in the folder", () =>
    withRepositories(({ projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/source")
        const thread = yield* createThread(projectId, "source")
        yield* shareWorktree(thread.id, worktree.id)

        const refusals = yield* Effect.all([
          Effect.flip(forkThread(thread.id)),
          Effect.flip(Worktrees.use((worktrees) => worktrees.createFromPullRequest(projectId, pullRequestHead({})))),
          Effect.flip(Worktrees.use((worktrees) => worktrees.checkout(projectId, "main", thread.id))),
        ])

        expect(refusals.map((error) => error._tag)).toStrictEqual([
          "MultiRepositoryUnsupportedError",
          "MultiRepositoryUnsupportedError",
          "MultiRepositoryUnsupportedError",
        ])
      }),
    ),
  )

  it.live("suggests the local branches of every repository, each once", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        git(join(root, "web"), "branch", "feature/web")
        git(join(root, "api"), "branch", "feature/api")

        const branches = yield* Worktrees.use((worktrees) => worktrees.branches(projectId))

        expect(branches.toSorted()).toStrictEqual(["feature/api", "feature/web", "main"])
      }),
    ),
  )

  it.live("starts a worktree thread from each repository's own branch", () =>
    withRepositories(({ projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "fresh")

        const { thread: prepared } = yield* Threads.use((threads) =>
          threads.prepareWorkspace(thread.id, { mode: "worktree", target: { _tag: "branch", ref: "" } }),
        )

        const worktree = yield* worktreeOf(prepared.worktreeId)
        expect(worktree.baseRef).toBe("")
        expect(worktree.repositories.map((repository) => repository.baseRef)).toStrictEqual(["main", "main"])
      }),
    ),
  )

  it.live("checks out only the picked repositories and links none of the others", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/web", "", ["web"])

        expect(worktree.repositories).toStrictEqual([{ name: "web", path: join(root, "web"), baseRef: "main" }])
        expect(readdirSync(worktree.path)).toStrictEqual(["web"])
        expect(git(join(root, "api"), "branch", "--list", "kk/web")).toBe("")
        expect(yield* failureOf(createIn(projectId, "kk/unknown", "", ["mobile"]))).toBe("NotFoundError")

        const thread = yield* createThread(projectId, "api only")
        const { thread: prepared } = yield* Threads.use((threads) =>
          threads.prepareWorkspace(thread.id, {
            mode: "worktree",
            target: { _tag: "branch", ref: "" },
            repositories: ["api"],
          }),
        )
        expect(repositoryNames(yield* worktreeOf(prepared.worktreeId))).toStrictEqual(["api"])
      }),
    ),
  )

  it.live("picks every usable repository by default only when there are 8 or fewer", () =>
    withRepo(
      ({ projectId }) =>
        Effect.gen(function* () {
          expect(yield* failureOf(createIn(projectId, "kk/nine"))).toBe("NoRepositorySelectedError")
          expect(repositoryNames(yield* createdIn(projectId, "kk/two", "", ["r1", "r2"]))).toStrictEqual(["r1", "r2"])

          yield* Projects.use((projects) => projects.setRepositoryIgnored(projectId, "r9", true))

          expect(repositoryNames(yield* createdIn(projectId, "kk/eight"))).toHaveLength(8)
        }),
      { repositories: ["r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9"] },
    ),
  )

  it.live("leaves out ignored repositories and ones with no commits, and links neither", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        execFileSync("git", ["init", "-q", "-b", "main", join(root, "draft")])
        yield* Projects.use((projects) => projects.setRepositoryIgnored(projectId, "api", true))

        const worktree = yield* createdIn(projectId, "kk/usable")

        expect(repositoryNames(worktree)).toStrictEqual(["web"])
        expect(readdirSync(worktree.path)).toStrictEqual(["web"])
        expect(yield* failureOf(createIn(projectId, "kk/ignored", "", ["api"]))).toBe("NotFoundError")
        expect(yield* failureOf(createIn(projectId, "kk/draft", "", ["draft"]))).toBe("NotFoundError")
      }),
    ),
  )

  it.live("forks each repository from the typed base where it has one, else from its default branch", () =>
    withRepo(
      ({ root, projectId }) =>
        Effect.gen(function* () {
          const api = join(root, "api")
          const docs = join(root, "docs")
          const web = join(root, "web")
          const developHead = commitOn(api, "develop")
          const stableHead = commitOn(docs, "stable")
          git(docs, "update-ref", "refs/remotes/origin/stable", stableHead)
          git(docs, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/stable")
          const trunkHead = commitOn(web, "trunk")
          git(web, "update-ref", "refs/remotes/origin/trunk", trunkHead)
          git(web, "branch", "-q", "-D", "trunk")
          git(web, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")

          const worktree = yield* createdIn(projectId, "kk/bases", "develop")

          expect(worktree.baseRef).toBe("develop")
          expect(worktree.repositories.map(({ name, baseRef }) => [name, baseRef])).toStrictEqual([
            ["api", "develop"],
            ["docs", "stable"],
            ["web", "origin/trunk"],
          ])
          expect(headOf(join(worktree.path, "api"))).toBe(developHead)
          expect(headOf(join(worktree.path, "docs"))).toBe(stableHead)
          expect(headOf(join(worktree.path, "web"))).toBe(trunkHead)
        }),
      { repositories: ["api", "docs", "web"] },
    ),
  )

  it.live("links every entry of the root outside the repositories, and makes real folders on the way to one", () =>
    withLinkedFiles(({ root, projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/links", "", ["web", "packages/ui"])

        expect(readdirSync(worktree.path).toSorted()).toStrictEqual([".env", "README.md", "docs", "packages", "web"])
        expect(readdirSync(join(worktree.path, "packages")).toSorted()).toStrictEqual(["shared.txt", "ui"])
        expect(worktree.links.toSorted()).toStrictEqual([".env", "README.md", "docs", "packages/shared.txt"])
        for (const link of worktree.links) expect(isLink(join(worktree.path, link))).toBe(true)
        expect(isLink(join(worktree.path, "packages"))).toBe(false)
        expect(branchOf(join(worktree.path, "packages", "ui"))).toBe("kk/links")
        expect((yield* worktreeOf(worktree.id)).links).toStrictEqual(worktree.links)

        writeFileSync(join(worktree.path, "docs", "guide.md"), "edited")
        expect(readFileSync(join(root, "docs", "guide.md"), "utf8")).toBe("edited")
      }),
    ),
  )

  it.live("is clean with only checkouts and links, and dirty with anything else in the folder", () =>
    withLinkedFiles(({ projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/linked-state")
        const stateOf = Worktrees.use((worktrees) => worktrees.checkoutState(worktree.id))
        expect(yield* stateOf).toBe("clean")

        writeFileSync(join(worktree.path, "README.md"), "edited through the link")
        expect(yield* stateOf).toBe("clean")

        for (const stray of ["notes.md", join("packages", "notes.md")]) {
          writeFileSync(join(worktree.path, stray), "plan")
          expect(yield* stateOf).toBe("dirty")
          rmSync(join(worktree.path, stray))
          expect(yield* stateOf).toBe("clean")
        }

        rmSync(join(worktree.path, "README.md"))
        writeFileSync(join(worktree.path, "README.md"), "the agent's own readme")
        expect(yield* stateOf).toBe("dirty")
      }),
    ),
  )

  it.live("does not count a folder it made on the way to an unpicked repository as setup output", () =>
    withLinkedFiles(({ projectId }) =>
      Effect.gen(function* () {
        yield* Projects.use((projects) => projects.update({ id: projectId, setupScript: "true" }))
        const worktree = yield* createdIn(projectId, "kk/setup-folders", "", ["web"])
        const stateOf = Worktrees.use((worktrees) => worktrees.checkoutState(worktree.id))
        expect(yield* stateOf).toBe("clean")

        writeFileSync(join(worktree.path, "packages", "notes.md"), "plan")

        expect(yield* stateOf).toBe("dirty")
      }),
    ),
  )

  it.live("removal deletes the links without following them, even a link the agent put in place of a folder", () =>
    withLinkedFiles(({ root, projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/unlink", "", ["web"])
        rmSync(join(worktree.path, "packages"), { recursive: true })
        symlinkSync(join(root, "packages"), join(worktree.path, "packages"))

        yield* Worktrees.use((worktrees) => worktrees.remove(worktree.id, "ifMerged"))
        yield* waitUntilDeleted(worktree.path)

        for (const file of [".env", "README.md", join("docs", "guide.md"), join("packages", "shared.txt")]) {
          expect(existsSync(join(root, file))).toBe(true)
        }
        expect(existsSync(join(root, "packages", "ui", ".git"))).toBe(true)
      }),
    ),
  )

  it.live("refuses to add a repository where the agent replaced the link, and keeps what the agent put there", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const sdk = join(root, "sdk")
        writeAt(join(sdk, "README.md"), "sdk")
        const worktree = yield* createdIn(projectId, "kk/replaced", "", ["web"])
        rmSync(join(worktree.path, "sdk"))
        writeFileSync(join(worktree.path, "sdk"), "agent notes")
        execFileSync("git", ["init", "-q", "-b", "main", sdk])
        commit(sdk, "init")

        const error = yield* Effect.flip(Worktrees.use((worktrees) => worktrees.addRepositories(worktree.id, ["sdk"])))

        expect(error._tag).toBe("LinkReplacedError")
        expect(readFileSync(join(worktree.path, "sdk"), "utf8")).toBe("agent notes")
        expect(git(sdk, "branch", "--list", "kk/replaced")).toBe("")
      }),
    ),
  )

  it.live("never links another tool's checkout of a repository", () =>
    withLinkedFiles(({ root, projectId }) =>
      Effect.gen(function* () {
        git(join(root, "web"), "worktree", "add", "-q", "-b", "review", join(root, "web-review"))
        git(join(root, "web"), "worktree", "add", "-q", "-b", "nested", join(root, "packages", "review"))

        const worktree = yield* createdIn(projectId, "kk/other-checkouts")

        expect(readdirSync(worktree.path)).not.toContain("web-review")
        expect(readdirSync(join(worktree.path, "packages"))).not.toContain("review")
        expect(worktree.links).not.toContain("web-review")
        expect(worktree.links).not.toContain("packages/review")
      }),
    ),
  )

  it.live("gives a thread its own branch when another live thread of the project has it", () =>
    withRepositories(({ projectId }) =>
      Effect.gen(function* () {
        const web = yield* createdIn(projectId, "kk/same", "", ["web"])
        const api = yield* createdIn(projectId, "kk/same", "", ["api"])

        expect(web.branch).toBe("kk/same")
        expect(api.branch).toMatch(/^kk\/same-[0-9a-f]{5}$/)
      }),
    ),
  )

  it.live("refuses to rename a thread's branch to one another live thread of the project has", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        yield* createdIn(projectId, "kk/taken", "", ["web"])
        const api = yield* createdIn(projectId, "kk/placeholder", "", ["api"])

        expect(yield* failureOf(Worktrees.use((worktrees) => worktrees.renameBranch(api.id, "kk/taken")))).toBe(
          "CommandError",
        )
        expect((yield* worktreeOf(api.id)).branch).toBe("kk/placeholder")
        expect(git(join(root, "api"), "branch", "--list", "kk/taken")).toBe("")
      }),
    ),
  )

  it.live("a row that fails to save leaves no checkout, branch or folder behind", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`CREATE TRIGGER refuse_insert BEFORE INSERT ON worktree BEGIN SELECT RAISE(ABORT, 'disk full'); END`

        expect(yield* failureOf(createIn(projectId, "kk/unsaved"))).toBe("PersistenceError")
        for (const name of ["api", "web"]) {
          expect(git(join(root, name), "worktree", "list", "--porcelain")).not.toContain("kk-unsaved")
          expect(git(join(root, name), "branch", "--list", "kk/unsaved")).toBe("")
        }
        const checkouts = join(dirname(root), ".hinacode-worktrees", "acme")
        expect(existsSync(checkouts) ? readdirSync(checkouts) : []).toStrictEqual([])

        yield* sql`DROP TRIGGER refuse_insert`
        const worktree = yield* createdIn(projectId, "kk/partial", "", ["web"])
        yield* sql`CREATE TRIGGER refuse_update BEFORE UPDATE OF repositories ON worktree BEGIN SELECT RAISE(ABORT, 'disk full'); END`

        expect(yield* failureOf(Worktrees.use((worktrees) => worktrees.addRepositories(worktree.id, ["api"])))).toBe(
          "PersistenceError",
        )
        expect(existsSync(join(worktree.path, "api"))).toBe(false)
        expect(git(join(root, "api"), "branch", "--list", "kk/partial")).toBe("")
        yield* sql`DROP TRIGGER refuse_update`
      }),
    ),
  )

  it.live("adds repositories to a live folder on its branch, replacing the link that stood in their place", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const sdk = join(root, "sdk")
        writeAt(join(sdk, "README.md"), "sdk")
        const worktree = yield* createdIn(projectId, "kk/add", "", ["web"])
        expect(worktree.links).toStrictEqual(["sdk"])
        execFileSync("git", ["init", "-q", "-b", "main", sdk])
        git(sdk, "add", "README.md")
        commit(sdk, "init")
        const apiHead = commitOn(join(root, "api"), "kk/add")
        const updates = yield* PubSub.subscribe(yield* Pushes)

        const added = yield* Worktrees.use((worktrees) => worktrees.addRepositories(worktree.id, ["api", "sdk"]))

        expect(repositoryNames(added)).toStrictEqual(["web", "api", "sdk"])
        expect(added.links).toStrictEqual([])
        expect(isLink(join(worktree.path, "sdk"))).toBe(false)
        expect(branchOf(join(worktree.path, "sdk"))).toBe("kk/add")
        expect(readFileSync(join(worktree.path, "sdk", "README.md"), "utf8")).toBe("sdk")
        expect(headOf(join(worktree.path, "api"))).toBe(apiHead)
        expect(yield* worktreeOf(worktree.id)).toStrictEqual(added)
        expect(yield* PubSub.take(updates)).toStrictEqual({ type: "worktree.updated", worktree: added })
        expect(yield* Worktrees.use((worktrees) => worktrees.checkoutState(worktree.id))).toBe("clean")
        expect(yield* failureOf(Worktrees.use((worktrees) => worktrees.addRepositories(worktree.id, ["mobile"])))).toBe(
          "NotFoundError",
        )
      }).pipe(Effect.scoped),
    ),
  )

  it.live("checks out an added folder from outside the root, and still removes it after the project drops it", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const sdk = join(dirname(root), "sdk")
        execFileSync("git", ["init", "-q", "-b", "main", sdk])
        commit(sdk, "init")
        yield* Projects.use((projects) => projects.addRepositoryFolder(projectId, sdk))

        const worktree = yield* createdIn(projectId, "kk/sdk")
        expect(worktree.repositories).toContainEqual({ name: "sdk", path: sdk, baseRef: "main" })
        writeFileSync(join(worktree.path, "sdk", "new.txt"), "fresh\n")
        const changes = yield* Worktrees.use((worktrees) => worktrees.changes(worktree.id))
        expect(changes?.files).toContainEqual({ path: "sdk/new.txt", status: "added" })

        yield* Projects.use((projects) => projects.removeRepositoryFolder(projectId, "sdk"))
        yield* Worktrees.use((worktrees) => worktrees.remove(worktree.id, "force"))
        yield* waitUntilDeleted(worktree.path)

        expect(git(sdk, "worktree", "list", "--porcelain")).not.toContain(worktree.path)
        expect(git(sdk, "branch", "--list", "kk/sdk")).toBe("")
      }),
    ),
  )

  it.live("names a repository whose checkout it could not remove, removes the others, and keeps the folder", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/moved")
        const web = join(worktree.path, "web")
        const moved = join(dirname(root), "moved")
        git(join(root, "web"), "worktree", "move", web, moved)
        renameSync(moved, web)
        const updates = yield* PubSub.subscribe(yield* Pushes)

        yield* Worktrees.use((worktrees) => worktrees.remove(worktree.id, "keep"))

        expect(yield* takeRemovalSkipped(updates)).toStrictEqual({
          type: "worktree.removalSkipped",
          id: worktree.id,
          branch: "kk/moved",
          repositories: [{ name: "web", reason: `not registered in ${join(root, "web")}` }],
        })
        expect(existsSync(join(worktree.path, "api"))).toBe(false)
        expect(git(join(root, "api"), "worktree", "list", "--porcelain")).not.toContain(worktree.path)
        expect(existsSync(join(web, ".git"))).toBe(true)
        expect((yield* worktreeOf(worktree.id)).status).toBe("removed")
      }).pipe(Effect.scoped),
    ),
  )

  it.live("finds no pull request in repositories without a remote", () =>
    withRepositories(({ projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/pull")

        expect(yield* Worktrees.use((worktrees) => worktrees.pullRequests(worktree.id))).toStrictEqual([])
      }),
    ),
  )
})

const withAddedFolder = <A, E>(f: (repo: Repo & { readonly sdk: string }) => Effect.Effect<A, E, Services>) =>
  withRepo((repo) =>
    Effect.gen(function* () {
      writeAt(join(repo.root, "README.md"), "root")
      git(repo.root, "add", "README.md")
      commit(repo.root, "readme")
      const sdk = join(dirname(repo.root), "sdk")
      execFileSync("git", ["init", "-q", "-b", "main", sdk])
      commit(sdk, "init")
      yield* Projects.use((projects) => projects.addRepositoryFolder(repo.projectId, sdk))
      return yield* f({ ...repo, sdk })
    }),
  )

describe("a repository project with added folders", () => {
  it.live("gives a thread a plain worktree while nothing is added", () =>
    withRepo(({ root, projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/plain", "main")

        expect(worktree.repositories).toStrictEqual([])
        expect(branchOf(worktree.path)).toBe("kk/plain")
        expect(git(root, "worktree", "list", "--porcelain")).toContain(worktree.path)
        const listed = yield* Projects.use((projects) => projects.listWithRepositories)
        expect(listed.find((project) => project.id === projectId)).not.toHaveProperty("repositories")
      }),
    ),
  )

  it.live("checks out the project's repository beside the added ones on one branch, and links nothing", () =>
    withAddedFolder(({ root, projectId, sdk }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/both")

        expect(worktree.repositories).toStrictEqual([
          { name: "repo", path: root, baseRef: "main" },
          { name: "sdk", path: sdk, baseRef: "main" },
        ])
        expect(worktree.links).toStrictEqual([])
        expect(readdirSync(worktree.path).toSorted()).toStrictEqual(["repo", "sdk"])
        expect(readFileSync(join(worktree.path, "repo", "README.md"), "utf8")).toBe("root")
        expect(branchOf(join(worktree.path, "repo"))).toBe("kk/both")
        expect(branchOf(join(worktree.path, "sdk"))).toBe("kk/both")
        const stateOf = Worktrees.use((worktrees) => worktrees.checkoutState(worktree.id))
        expect(yield* stateOf).toBe("clean")
        writeFileSync(join(worktree.path, "repo", "draft.txt"), "unsaved")
        expect(yield* stateOf).toBe("dirty")
      }),
    ),
  )

  it.live("diffs both repositories under their folders and renames the branch in both", () =>
    withAddedFolder(({ projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/draft")
        writeFileSync(join(worktree.path, "repo", "root.txt"), "root\n")
        writeFileSync(join(worktree.path, "sdk", "sdk.txt"), "sdk\n")

        const changes = yield* Worktrees.use((worktrees) => worktrees.changes(worktree.id))
        yield* Worktrees.use((worktrees) => worktrees.renameBranch(worktree.id, "kk/named"))

        expect(changes?.files).toStrictEqual([
          { path: "repo/root.txt", status: "added" },
          { path: "sdk/sdk.txt", status: "added" },
        ])
        expect(changes?.patch).toContain("diff --git a/repo/root.txt b/repo/root.txt")
        expect(branchOf(join(worktree.path, "repo"))).toBe("kk/named")
        expect(branchOf(join(worktree.path, "sdk"))).toBe("kk/named")
      }),
    ),
  )

  it.live("adds the project's own repository to a live folder later", () =>
    withAddedFolder(({ projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/later", "", ["sdk"])

        const added = yield* Worktrees.use((worktrees) => worktrees.addRepositories(worktree.id, ["repo"]))

        expect(repositoryNames(added)).toStrictEqual(["sdk", "repo"])
        expect(branchOf(join(worktree.path, "repo"))).toBe("kk/later")
      }),
    ),
  )

  it.live("archiving removes both checkouts and the folder, and leaves the repositories alone", () =>
    withAddedFolder(({ root, projectId, sdk }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "both", "kk/done")
        const worktree = yield* worktreeOf(thread.worktreeId)
        yield* waitUntilSetUp(worktree.id)

        yield* archiveRemovingWorktree(thread.id)
        yield* waitUntilDeleted(worktree.path)

        for (const repository of [root, sdk]) {
          expect(git(repository, "worktree", "list", "--porcelain")).not.toContain(worktree.path)
          expect(git(repository, "branch", "--list", "kk/done")).toBe("")
          expect(branchOf(repository)).toBe("main")
          expect(git(repository, "status", "--porcelain")).toBe("")
        }
        expect(readFileSync(join(root, "README.md"), "utf8")).toBe("root")
      }),
    ),
  )

  it.live("diffs and undoes a turn in the worktree's checkout of each repository", () =>
    withAddedFolder(({ projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/turn")
        const thread = yield* createThread(projectId, "turn")
        yield* shareWorktree(thread.id, worktree.id)
        const base = yield* captureAt(projectId, worktree.path, worktree.id)
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: base }))
        writeFileSync(join(worktree.path, "repo", "README.md"), "changed")
        writeFileSync(join(worktree.path, "sdk", "added.txt"), "new\n")
        yield* endTurn(thread.id, projectId, worktree.path, worktree.id)

        expect((yield* Threads.use((threads) => threads.changes(thread.id, "turn")))?.files).toStrictEqual([
          { path: "repo/README.md", status: "modified" },
          { path: "sdk/added.txt", status: "added" },
        ])
        expect(yield* Threads.use((threads) => threads.undoTurn(thread.id))).toStrictEqual({
          undone: ["repo/README.md", "sdk/added.txt"],
          kept: [],
        })
        expect(readFileSync(join(worktree.path, "repo", "README.md"), "utf8")).toBe("root")
        expect(existsSync(join(worktree.path, "sdk", "added.txt"))).toBe(false)
      }),
    ),
  )

  it.live("diffs and undoes a turn in the project's repository and the added one when working in the root", () =>
    withAddedFolder(({ root, projectId, sdk }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "local turn")
        const base = yield* captureAt(projectId, root)
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: base }))
        writeFileSync(join(root, "README.md"), "changed")
        writeFileSync(join(sdk, "added.txt"), "new\n")
        yield* endTurn(thread.id, projectId, root)

        expect((yield* Threads.use((threads) => threads.changes(thread.id, "turn")))?.files).toStrictEqual([
          { path: "repo/README.md", status: "modified" },
          { path: "sdk/added.txt", status: "added" },
        ])
        expect(yield* Threads.use((threads) => threads.undoTurn(thread.id))).toStrictEqual({
          undone: ["repo/README.md", "sdk/added.txt"],
          kept: [],
        })
        expect(readFileSync(join(root, "README.md"), "utf8")).toBe("root")
        expect(existsSync(join(sdk, "added.txt"))).toBe(false)
      }),
    ),
  )
})

describe("multi-repository turns", () => {
  it.live("diffs and undoes a turn in each repository of a worktree, and keeps a repository added during it", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/turn")
        const thread = yield* createThread(projectId, "turn")
        yield* shareWorktree(thread.id, worktree.id)
        const api = join(worktree.path, "api")
        const web = join(worktree.path, "web")
        writeFileSync(join(web, "edited.txt"), "before\n")
        writeFileSync(join(api, "deleted.txt"), "keep me\n")
        const base = yield* captureAt(projectId, worktree.path, worktree.id)
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: base }))

        writeFileSync(join(web, "edited.txt"), "after\n")
        rmSync(join(api, "deleted.txt"))
        writeFileSync(join(api, "added.txt"), "new\n")
        const sdk = join(root, "sdk")
        execFileSync("git", ["init", "-q", "-b", "main", sdk])
        commit(sdk, "init")
        yield* Worktrees.use((worktrees) => worktrees.addRepositories(worktree.id, ["sdk"]))
        writeFileSync(join(worktree.path, "sdk", "new.txt"), "fresh\n")
        yield* endTurn(thread.id, projectId, worktree.path, worktree.id)

        const changes = yield* Threads.use((threads) => threads.changes(thread.id, "turn"))
        expect(changes?.files).toStrictEqual([
          { path: "api/added.txt", status: "added" },
          { path: "api/deleted.txt", status: "deleted" },
          { path: "web/edited.txt", status: "modified" },
        ])
        expect(changes?.patch).toContain("diff --git a/web/edited.txt b/web/edited.txt")

        expect(yield* Threads.use((threads) => threads.undoTurn(thread.id))).toStrictEqual({
          undone: ["api/added.txt", "api/deleted.txt", "web/edited.txt"],
          kept: ["sdk/"],
        })
        expect(readFileSync(join(web, "edited.txt"), "utf8")).toBe("before\n")
        expect(readFileSync(join(api, "deleted.txt"), "utf8")).toBe("keep me\n")
        expect(existsSync(join(api, "added.txt"))).toBe(false)
        expect(readFileSync(join(worktree.path, "sdk", "new.txt"), "utf8")).toBe("fresh\n")
        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()
      }),
    ),
  )

  it.live("undoes nothing in the source repositories once the thread's worktree is removed", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const worktree = yield* createdIn(projectId, "kk/removed-turn")
        const thread = yield* createThread(projectId, "removed turn")
        yield* shareWorktree(thread.id, worktree.id)
        const base = yield* captureAt(projectId, worktree.path, worktree.id)
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: base }))
        writeFileSync(join(worktree.path, "api", "added.txt"), "new\n")
        yield* endTurn(thread.id, projectId, worktree.path, worktree.id)
        yield* Worktrees.use((worktrees) => worktrees.remove(worktree.id, "keep"))
        yield* waitUntilDeleted(worktree.path)
        writeFileSync(join(root, "api", "added.txt"), "new\n")

        expect(yield* Threads.use((threads) => threads.changes(thread.id, "turn"))).toBeNull()
        expect(yield* Threads.use((threads) => threads.undoTurn(thread.id))).toStrictEqual({ undone: [], kept: [] })
        expect(readFileSync(join(root, "api", "added.txt"), "utf8")).toBe("new\n")
      }),
    ),
  )

  it.live("diffs and undoes a turn in each repository of a project root", () =>
    withRepositories(({ root, projectId }) =>
      Effect.gen(function* () {
        const thread = yield* createThread(projectId, "local turn")
        writeFileSync(join(root, "api", "edited.txt"), "before\n")
        const base = yield* captureAt(projectId, root)
        yield* Threads.use((threads) => threads.recordTurnBase({ threadId: thread.id, tree: base }))

        writeFileSync(join(root, "api", "edited.txt"), "after\n")
        writeFileSync(join(root, "web", "added.txt"), "new\n")
        yield* endTurn(thread.id, projectId, root)

        const changes = yield* Threads.use((threads) => threads.changes(thread.id, "turn"))
        expect(changes?.files).toStrictEqual([
          { path: "api/edited.txt", status: "modified" },
          { path: "web/added.txt", status: "added" },
        ])

        writeFileSync(join(root, "web", "added.txt"), "new\nhand edit\n")
        expect(yield* Threads.use((threads) => threads.undoTurn(thread.id))).toStrictEqual({
          undone: ["api/edited.txt"],
          kept: ["web/added.txt"],
        })
        expect(readFileSync(join(root, "api", "edited.txt"), "utf8")).toBe("before\n")
        expect(readFileSync(join(root, "web", "added.txt"), "utf8")).toBe("new\nhand edit\n")
      }),
    ),
  )
})

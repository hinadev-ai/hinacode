import { Clock, Context, Effect, Layer, Option, Schedule, Schema, Semaphore } from "effect"
import { Subagent } from "../../../shared/agent.ts"
import { methodKind, type RpcMethod } from "../../../shared/contract.ts"
import {
  isThreadBusy,
  isThreadPutAway,
  Project,
  PullRequestLink,
  type SandboxKept,
  Thread,
  ThreadExport,
  Worktree,
} from "../../../shared/domain.ts"
import { type CloudHooks, Environments } from "../Environments.ts"
import type { PersistenceError } from "../errors.ts"
import { Events } from "../Events.ts"
import { Projects } from "../Projects.ts"
import { snapshotFromDetail, watchEvents } from "../pullRequestWatch.ts"
import { RelayAccount } from "../RelayAccount.ts"
import { Settings } from "../Settings.ts"
import { SourceControl } from "../SourceControl.ts"
import { type MovedThread, ThreadTransfer } from "../ThreadTransfer.ts"
import {
  type AnyHost,
  hostOf,
  type ListedSandbox,
  type SandboxError,
  type SandboxNotConfiguredError,
  sandboxHosts,
} from "./hosts.ts"
import { folderScript } from "./folderScript.ts"
import { type SandboxRecord, SandboxRecords } from "./records.ts"
import { WORK_CHECK_TIMEOUT_SECONDS, workAtRisk, workCheckLines, workCheckScript } from "./workCheck.ts"

const SWEEP_INTERVAL = "1 minute"
const PULL_REQUEST_CHECK_MS = 3 * 60_000
const LOST_START_MS = 10 * 60_000
const FOLDER_TIMEOUT_SECONDS = 300

const MACHINE_LISTS = [
  "projects.list",
  "worktrees.list",
  "worktrees.checkouts",
  "machines.list",
  "pullRequests.all",
  "artifacts.list",
] as const satisfies ReadonlyArray<RpcMethod>

const ENDING_METHODS: ReadonlySet<RpcMethod> = new Set<RpcMethod>(["threads.settle", "threads.archive"])

export class KeepError extends Schema.TaggedError<KeepError>()("KeepError", { message: Schema.String }) {}

type KeeperError = KeepError | SandboxError | SandboxNotConfiguredError | PersistenceError

export class SandboxKeeper extends Context.Service<
  SandboxKeeper,
  {
    readonly wake: (environmentId: string) => Effect.Effect<void, KeeperError>
    readonly stop: (environmentId: string) => Effect.Effect<void, KeeperError>
    readonly discard: (record: SandboxRecord) => Effect.Effect<void, KeeperError>
    readonly sweep: Effect.Effect<void>
  }
>()("hinacode/SandboxKeeper") {}

const decodeThreads = Schema.decodeUnknownOption(Schema.Array(Thread))
const decodeProjects = Schema.decodeUnknownOption(Schema.Array(Project))
const decodeWorktrees = Schema.decodeUnknownOption(Schema.Array(Worktree))
const decodeLinks = Schema.decodeUnknownOption(Schema.Array(PullRequestLink))
const decodeExport = Schema.decodeUnknownOption(ThreadExport)
const decodeList = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))
const decodeSubagents = Schema.decodeUnknownOption(Schema.Array(Subagent))

const isStarted = (thread: Thread) => thread.status !== "draft"

const isFinished = (threads: ReadonlyArray<Thread>) =>
  threads.some(isStarted) && threads.filter(isStarted).every(isThreadPutAway)

const hasWorkAhead = (thread: Thread) =>
  isThreadBusy(thread.status) ||
  thread.queue.length > 0 ||
  thread.scheduled.some(({ failure }) => failure === undefined) ||
  (!isThreadPutAway(thread) && thread.usageLimit?.reset?.autoResume === true)

const lastTouched = (threads: ReadonlyArray<Thread>) =>
  Math.max(
    0,
    ...threads.flatMap(({ updatedAt, turnEndedAt }) => [Date.parse(updatedAt), Date.parse(turnEndedAt ?? updatedAt)]),
  )

const quietly =
  <E, R>(what: string) =>
  (effect: Effect.Effect<void, E, R>) =>
    effect.pipe(Effect.catchCause((cause) => Effect.logWarning(what, cause)))

const make = Effect.gen(function* () {
  const hosts = yield* sandboxHosts
  const records = yield* SandboxRecords
  const environments = yield* Environments
  const projects = yield* Projects
  const relayAccount = yield* RelayAccount
  const settings = yield* Settings
  const sourceControl = yield* SourceControl
  const transfer = yield* ThreadTransfer
  const events = yield* Events

  const locks = new Map<string, Semaphore.Semaphore>()
  const usedAt = new Map<string, number>()
  const checkedAt = new Map<string, number>()
  const seenPullRequests = new Set<string>()
  const leftAlone = new Set<string>()

  const alone = <A, E, R>(environmentId: string, effect: Effect.Effect<A, E, R>) => {
    const lock = locks.get(environmentId) ?? Semaphore.makeUnsafe(1)
    locks.set(environmentId, lock)
    return Semaphore.withPermit(lock, effect)
  }

  const read = <A>(
    environmentId: string,
    method: RpcMethod,
    payload: unknown,
    decode: (value: unknown) => Option.Option<A>,
  ) =>
    Effect.flatMap(environments.forward(environmentId, { method, payload }), (envelope) => {
      if ("error" in envelope) return Effect.fail(new KeepError({ message: envelope.error.message }))
      const value = Option.getOrUndefined(decode(envelope.result))
      return value === undefined
        ? Effect.fail(new KeepError({ message: `The sandbox machine answered an unexpected ${method} result.` }))
        : Effect.succeed(value)
    })

  const threadsOf = (environmentId: string) => read(environmentId, "threads.list", undefined, decodeThreads)

  const readyThreadSandbox = (environmentId: string) =>
    Effect.gen(function* () {
      const record = yield* records.ofEnvironment(environmentId)
      if (record?.use !== "thread" || record.phase !== "ready" || record.sandboxId === null) return undefined
      return { record, sandboxId: record.sandboxId, host: yield* hostOf(hosts, record.provider) }
    })

  const sleep = (
    environmentId: string,
    threads: ReadonlyArray<Thread>,
    isAtRest: (now: ReadonlyArray<Thread>) => boolean,
  ) =>
    environments.sleep(
      environmentId,
      [
        ...threads.filter(isStarted).flatMap(({ id: threadId }) => [
          { method: "threads.transcript" as const, payload: { threadId } },
          { method: "threads.transcript" as const, payload: { threadId, compact: true } },
          { method: "pullRequests.list" as const, payload: { threadId } },
        ]),
        ...MACHINE_LISTS.map((method) => ({ method, payload: undefined })),
        { method: "threads.list", payload: undefined },
      ],
      (answers) => Option.exists(decodeThreads(answers.at(-1)), isAtRest),
    )

  const wakeAlone = (environmentId: string) =>
    Effect.gen(function* () {
      const found = yield* readyThreadSandbox(environmentId)
      if (found === undefined) return
      const isAsleep = (yield* environments.sleeping).has(environmentId)
      yield* found.host.wake(found.sandboxId)
      if (isAsleep) usedAt.set(environmentId, yield* Clock.currentTimeMillis)
      leftAlone.delete(environmentId)
      if (found.record.kept !== null) yield* records.patch(found.record.id, { kept: null })
      yield* environments.reconnect(environmentId)
    })

  const wake = (environmentId: string) => alone(environmentId, wakeAlone(environmentId))

  const stop = (environmentId: string) =>
    alone(
      environmentId,
      Effect.gen(function* () {
        const found = yield* readyThreadSandbox(environmentId)
        if (found === undefined) return
        const slept = yield* threadsOf(environmentId).pipe(
          Effect.timeout("10 seconds"),
          Effect.flatMap((threads) => sleep(environmentId, threads, () => true)),
          Effect.orElseSucceed(() => false),
        )
        if (!slept) leftAlone.add(environmentId)
        yield* found.host.stop(found.sandboxId)
      }),
    )

  const unlinkFromRelay = (environmentId: string) =>
    Effect.gen(function* () {
      const { state } = yield* relayAccount.status
      if (state !== "signedIn") return
      const linked = (yield* relayAccount.machines).find((machine) => machine.environmentId === environmentId)
      if (linked !== undefined) yield* relayAccount.removeMachine({ id: linked.id })
    }).pipe(quietly("could not remove a deleted sandbox from the relay"))

  const forgetMachine = (environmentId: string) =>
    environments
      .remove(environmentId)
      .pipe(
        Effect.andThen(events.publish({ type: "environments.changed" })),
        Effect.andThen(unlinkFromRelay(environmentId)),
      )

  const isOurs = (record: SandboxRecord) => (sandbox: ListedSandbox) =>
    sandbox.use === "thread" &&
    (record.sandboxId === null
      ? sandbox.link === record.id
      : sandbox.id === record.sandboxId && (sandbox.link ?? record.id) === record.id)

  const discard = (record: SandboxRecord) =>
    Effect.gen(function* () {
      if (record.phase === "ready" || record.use !== "thread")
        return yield* new KeepError({ message: "HinaCode only discards sandboxes it was starting or deleting." })
      const host = yield* hostOf(hosts, record.provider)
      const sandbox = (yield* host.list).find(isOurs(record))
      if (record.environmentId !== null) yield* forgetMachine(record.environmentId)
      if (sandbox !== undefined) {
        yield* host.remove(sandbox.id)
        yield* Effect.logInfo("deleted a thread's sandbox", sandbox.id, record.phase)
      } else if (record.sandboxId === null) {
        const age = (yield* Clock.currentTimeMillis) - Date.parse(record.createdAt)
        if (age < LOST_START_MS) return
      }
      yield* records.drop(record.id)
    })

  const localProject = (record: SandboxRecord, remote: ReadonlyArray<Project>) =>
    Effect.gen(function* () {
      const here = yield* projects.listWithRepositories
      const repositories = new Set(remote.flatMap(({ repository }) => (repository === undefined ? [] : [repository])))
      const project =
        here.find(({ id }) => id === record.projectId) ??
        here.find(
          ({ kind, repository }) => kind === "folder" && repository !== undefined && repositories.has(repository),
        )
      return (
        project ?? (yield* new KeepError({ message: "This machine has no project with the sandbox's repository." }))
      )
    })

  const checkWork = (
    host: AnyHost,
    sandboxId: string,
    required: ReadonlyArray<string>,
    baseline: ReadonlyArray<string>,
  ) =>
    Effect.gen(function* () {
      const result = yield* host.exec(sandboxId, workCheckScript(required), WORK_CHECK_TIMEOUT_SECONDS)
      const lines = result.exitCode === 0 ? workCheckLines(result.stdout) : null
      if (lines === null)
        return yield* new KeepError({
          message: `The check for unsaved work failed. ${result.stderr.trim().slice(-300)}`,
        })
      return workAtRisk(lines, baseline)
    })

  const takeThread = (environmentId: string, host: AnyHost, sandboxId: string, threadId: string) =>
    Effect.gen(function* () {
      const exported = yield* read(environmentId, "threads.export", { threadId }, decodeExport)
      const folders = yield* Effect.forEach(exported.folders, (folder) =>
        Effect.gen(function* () {
          const result = yield* host.exec(sandboxId, folderScript(folder), FOLDER_TIMEOUT_SECONDS)
          if (result.exitCode !== 0)
            return yield* new KeepError({
              message: `Could not copy ${folder.path}. ${result.stderr.trim().slice(-300)}`,
            })
          return { folder, tar: Buffer.from(result.stdout, "base64") }
        }),
      )
      return { exported, folders } satisfies MovedThread
    })

  const keep = (
    record: SandboxRecord,
    sandboxId: string,
    host: AnyHost,
    threads: ReadonlyArray<Thread>,
    kept: SandboxKept,
  ) =>
    Effect.gen(function* () {
      const environmentId = record.environmentId!
      const isAsleep = (yield* environments.sleeping).has(environmentId)
      if (!isAsleep && !(yield* sleep(environmentId, threads, isFinished))) return
      yield* records.patch(record.id, { kept })
      yield* host.stop(sandboxId).pipe(quietly("could not stop a kept sandbox yet"))
      yield* Effect.logInfo("kept the sandbox of a finished thread", sandboxId, kept.reason)
    })

  const retire = (
    { record, sandboxId, host }: { record: SandboxRecord; sandboxId: string; host: AnyHost },
    threads: ReadonlyArray<Thread>,
  ) =>
    Effect.gen(function* () {
      const environmentId = record.environmentId!
      const remoteProjects = yield* read(environmentId, "projects.list", undefined, decodeProjects)
      const remoteWorktrees = yield* read(environmentId, "worktrees.list", undefined, decodeWorktrees)
      const started = threads.filter(isStarted)
      const folders = remoteProjects.filter(({ kind }) => kind === "folder")
      if (started.some(({ projectId }) => folders.every(({ id }) => id !== projectId)))
        return yield* new KeepError({ message: "A thread on the sandbox works outside its repository." })
      const project = yield* localProject(record, remoteProjects)
      const work = yield* checkWork(
        host,
        sandboxId,
        [
          ...folders.map(({ rootPath }) => rootPath),
          ...remoteWorktrees.filter(({ status }) => status === "ready").map(({ path }) => path),
        ],
        record.baseline ?? [],
      )
      if (work !== null) return yield* keep(record, sandboxId, host, threads, { reason: "work", ...work })
      const moved = yield* Effect.forEach(started, ({ id }) => takeThread(environmentId, host, sandboxId, id))
      if (!(yield* sleep(environmentId, threads, isFinished))) return
      const deleting = { ...record, phase: "deleting" as const }
      const imported = yield* transfer.import(project.id, moved, records.patch(record.id, { phase: "deleting" }))
      yield* discard(deleting).pipe(quietly("could not delete a finished thread's sandbox yet"))
      yield* Effect.forEach(imported, (thread) => events.publish({ type: "thread.updated", thread }), { discard: true })
    }).pipe(
      Effect.catch((error) =>
        keep(record, sandboxId, host, threads, { reason: "failed", message: error.message.slice(0, 500) }),
      ),
    )

  const hasOpenWork = (environmentId: string, threads: ReadonlyArray<Thread>) =>
    Effect.gen(function* () {
      for (const { id: threadId } of threads.filter((thread) => isStarted(thread) && !isThreadPutAway(thread))) {
        if ((yield* read(environmentId, "backgroundTasks.list", { threadId }, decodeList)).length > 0) return true
        const subagents = yield* read(environmentId, "subagents.list", { threadId }, decodeSubagents)
        if (subagents.some(({ status }) => status === "running")) return true
      }
      return false
    })

  const tend = (environmentId: string) =>
    alone(
      environmentId,
      Effect.gen(function* () {
        const found = yield* readyThreadSandbox(environmentId)
        if (found === undefined || (yield* environments.sleeping).has(environmentId)) return
        const threads = yield* threadsOf(environmentId)
        if (threads.some(hasWorkAhead)) return
        if (isFinished(threads)) return yield* retire(found, threads)
        const { stopAfterIdleMinutes } = (yield* settings.get).sandboxes
        const since = Math.max(lastTouched(threads), usedAt.get(environmentId) ?? 0, Date.parse(found.record.createdAt))
        if ((yield* Clock.currentTimeMillis) - since < stopAfterIdleMinutes * 60_000) return
        if (yield* hasOpenWork(environmentId, threads)) return
        const wasTouched = lastTouched(threads)
        const isUntouched = (now: ReadonlyArray<Thread>) => !now.some(hasWorkAhead) && lastTouched(now) === wasTouched
        if (!(yield* sleep(environmentId, threads, isUntouched))) return
        yield* found.host.stop(found.sandboxId)
        yield* Effect.logInfo("stopped an idle thread's sandbox", found.sandboxId)
      }),
    )

  const hasPullRequestNews = (link: PullRequestLink) =>
    Effect.gen(function* () {
      if (!(yield* sourceControl.installedFor(link.url))) return false
      if (link.watch !== null) {
        const snapshot = snapshotFromDetail(yield* sourceControl.pullRequestDetail(link.url))
        if (watchEvents(link.watch.snapshot, snapshot, link.watch.events).length > 0) return true
      }
      const { status } = yield* sourceControl.pullRequest(link.url)
      return status === "merged" || status === "closed"
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.as(Effect.logWarning("could not check a sleeping thread's pull request", link.url, cause), false),
      ),
    )

  const followPullRequests = (environmentId: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      if (now - (checkedAt.get(environmentId) ?? 0) < PULL_REQUEST_CHECK_MS) return
      checkedAt.set(environmentId, now)
      const open = new Set(
        (yield* threadsOf(environmentId)).filter((thread) => !isThreadPutAway(thread)).map(({ id }) => id),
      )
      const links = (yield* read(environmentId, "pullRequests.all", undefined, decodeLinks)).filter(
        ({ threadId, id }) => open.has(threadId) && !seenPullRequests.has(id),
      )
      const news = yield* Effect.filter(links, hasPullRequestNews, { concurrency: 4 })
      if (news.length === 0) return
      yield* wake(environmentId)
      for (const { id, watch } of news) if (watch === null) seenPullRequests.add(id)
    })

  const tendRecord = (record: SandboxRecord, listed: ReadonlyArray<ListedSandbox>, connected: ReadonlySet<string>) =>
    Effect.gen(function* () {
      if (record.phase === "deleting") return yield* discard(record)
      if (record.phase === "starting") return records.inHand.has(record.id) ? undefined : yield* discard(record)
      const { environmentId, sandboxId } = record
      if (environmentId === null || sandboxId === null) return
      if (connected.has(environmentId)) return yield* tend(environmentId)
      const state = listed.find(({ id }) => id === sandboxId)?.state
      if ((yield* environments.sleeping).has(environmentId)) {
        if (state === "running") return yield* alone(environmentId, stopLeftover(environmentId))
        return record.kept === null ? yield* followPullRequests(environmentId) : undefined
      }
      if (state !== "stopped" || leftAlone.has(environmentId)) return
      leftAlone.add(environmentId)
      yield* wake(environmentId)
    }).pipe(quietly("could not tend a thread's sandbox"))

  const stopLeftover = (environmentId: string) =>
    Effect.gen(function* () {
      const found = yield* readyThreadSandbox(environmentId)
      if (found === undefined || !(yield* environments.sleeping).has(environmentId)) return
      yield* found.host.stop(found.sandboxId)
    })

  const sweep = Effect.gen(function* () {
    const mine = (yield* records.all).filter(({ use }) => use === "thread")
    if (mine.length === 0) return
    const { clouds } = yield* environments.list
    const connected = new Set(clouds.flatMap(({ id, status }) => (status === "connected" ? [id] : [])))
    for (const provider of new Set(mine.map((record) => record.provider))) {
      const listed = yield* Effect.flatMap(hostOf(hosts, provider), (host) => host.list).pipe(
        Effect.catchCause((cause) => Effect.as(Effect.logWarning("could not list sandboxes", cause), [])),
      )
      yield* Effect.forEach(
        mine.filter((record) => record.provider === provider),
        (record) => tendRecord(record, listed, connected),
        { concurrency: 4, discard: true },
      )
    }
  }).pipe(quietly("the sandbox sweep failed"))

  const tendQuietly = (environmentId: string) => tend(environmentId).pipe(quietly("could not tend a thread's sandbox"))

  yield* environments.hook({
    pushed: (environmentId, event) =>
      event.type === "thread.updated" && isThreadPutAway(event.thread) ? tendQuietly(environmentId) : Effect.void,
    answered: (environmentId, method) => {
      if (ENDING_METHODS.has(method)) return tendQuietly(environmentId)
      if (methodKind[method] === "read") return Effect.void
      return Effect.map(Clock.currentTimeMillis, (now) => void usedAt.set(environmentId, now))
    },
    offlineMutation: (environmentId) => wake(environmentId).pipe(quietly("could not resume a thread's sandbox")),
  } satisfies CloudHooks)

  yield* Effect.schedule(sweep, Schedule.spaced(SWEEP_INTERVAL)).pipe(Effect.forkScoped)

  return SandboxKeeper.of({ wake, stop, discard, sweep })
})

export const layer = Layer.effect(SandboxKeeper, make)

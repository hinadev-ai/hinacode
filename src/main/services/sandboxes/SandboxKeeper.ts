import { Clock, Context, Effect, Layer, Option, Schedule, Schema, Semaphore } from "effect"
import { Artifact } from "../../../shared/artifact.ts"
import { Subagent } from "../../../shared/agent.ts"
import { methodKind, type RpcMethod } from "../../../shared/contract.ts"
import {
  isThreadBusy,
  isThreadPutAway,
  Project,
  PullRequestLink,
  type SandboxKept,
  TerminalSession,
  Thread,
  ThreadExport,
  Worktree,
} from "../../../shared/domain.ts"
import {
  type CloudHooks,
  Environments,
  type ForwardedCall,
  type KeptCall,
  type MachineAnswerError,
} from "../Environments.ts"
import type { PersistenceError } from "../errors.ts"
import { Events } from "../Events.ts"
import { GitHub } from "../GitHub.ts"
import { Projects } from "../Projects.ts"
import { watchNews } from "../pullRequestWatch.ts"
import { RelayAccount } from "../RelayAccount.ts"
import { Settings } from "../Settings.ts"
import { SourceControl } from "../SourceControl.ts"
import { type MovedThread, ThreadTransfer, ThreadTransferError } from "../ThreadTransfer.ts"
import {
  type AnyHost,
  hostOf,
  type ListedSandbox,
  type SandboxError,
  type SandboxNotConfiguredError,
  sandboxHosts,
} from "./hosts.ts"
import { folderScript } from "./folderScript.ts"
import { hasLostGitHubLogin, machineGitHubLogin, sendGitHubLogin } from "./githubLogin.ts"
import { type SandboxRecord, SandboxRecords } from "./records.ts"
import {
  type RepositoryWork,
  WORK_CHECK_TIMEOUT_SECONDS,
  workAtRisk,
  workCheckLines,
  workCheckScript,
} from "./workCheck.ts"

const SWEEP_INTERVAL = "1 minute"
const PULL_REQUEST_CHECK_MS = 3 * 60_000
const IDLE_BEFORE_ROOM_MS = 60_000
const ROOM_ANSWER_TIMEOUT = "5 seconds"
const LOST_START_MS = 10 * 60_000
const UNREACHABLE_MS = 30 * 60_000
const SETTLING_DOWN = Schedule.max([Schedule.spaced("5 seconds"), Schedule.recurs(3)])
const FOLDER_TIMEOUT_SECONDS = 300
const SERVICE_TIMEOUT_SECONDS = 60
const EXPORT_TIMEOUT_SECONDS = 120
const ANSWER_TIMEOUT = "1 minute"
const UNREACHABLE = "HinaCode on the sandbox did not answer for 30 minutes, so it was stopped."
const UNREADABLE =
  "HinaCode on the sandbox gives answers that this version cannot read. Update HinaCode on this machine."

const MACHINE_LISTS = [
  "projects.list",
  "worktrees.list",
  "worktrees.checkouts",
  "machines.list",
  "pullRequests.all",
  "artifacts.list",
] as const satisfies ReadonlyArray<RpcMethod>

const KEPT_ARTIFACT_BYTES = 64 * 1024 * 1024

const contentOf = ({ id, kind = "page" }: Artifact): ReadonlyArray<ForwardedCall> => {
  switch (kind) {
    case "page":
      return [{ method: "artifacts.readData", payload: { id } }]
    case "document":
      return [{ method: "artifacts.readDocument", payload: { id } }]
    case "whiteboard":
      return [{ method: "artifacts.readWhiteboard", payload: { id } }]
    case "sheet":
      return [{ method: "artifacts.readSheet", payload: { id } }]
  }
}

const artifactCalls = (artifacts: ReadonlyArray<Artifact>): ReadonlyArray<KeptCall> => {
  let left = KEPT_ARTIFACT_BYTES
  return artifacts
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .filter(({ files }) => {
      const size = files.reduce((total, file) => total + file.size, 0)
      if (size > left) return false
      left -= size
      return true
    })
    .flatMap((artifact) => [
      ...contentOf(artifact),
      ...artifact.files.map(({ path }) => ({
        method: "artifacts.file" as const,
        payload: { id: artifact.id, path },
      })),
      { method: "artifacts.feedback" as const, payload: { id: artifact.id } },
      ...(["light", "dark"] as const).map((scheme) => ({
        method: "artifacts.preview" as const,
        payload: { id: artifact.id, scheme },
      })),
    ])
    .map((call) => ({ ...call, optional: true }))
}

const PASSIVE_METHODS: ReadonlySet<RpcMethod> = new Set<RpcMethod>([
  "files.receive.cancel",
  "files.receive.end",
  "fs.watch",
  "projects.fetch",
  "terminal.close",
  "terminal.resize",
  "threads.reveal",
  "threads.warm",
])

const TRANSFER_READS: ReadonlySet<RpcMethod> = new Set<RpcMethod>([
  "files.receive.chunk",
  "fs.readChunk",
  "sharedFiles.readChunk",
])

const ENDING_METHODS: ReadonlySet<RpcMethod> = new Set<RpcMethod>(["threads.settle", "threads.archive"])

export class KeepError extends Schema.TaggedError<KeepError>()("KeepError", { message: Schema.String }) {}

export type KeeperError = KeepError | MachineAnswerError | SandboxError | SandboxNotConfiguredError | PersistenceError

export class SandboxKeeper extends Context.Service<
  SandboxKeeper,
  {
    readonly wake: (environmentId: string) => Effect.Effect<void, KeeperError>
    readonly stop: (environmentId: string) => Effect.Effect<void, KeeperError>
    readonly discard: (record: SandboxRecord) => Effect.Effect<void, KeeperError>
    readonly withRoom: <A, E, R>(claim: Effect.Effect<A, E, R>) => Effect.Effect<A, E | KeeperError, R>
    readonly sweep: Effect.Effect<void>
  }
>()("hinacode/SandboxKeeper") {}

const decodeThreads = Schema.decodeUnknownOption(Schema.Array(Thread))
const decodeProjects = Schema.decodeUnknownOption(Schema.Array(Project))
const decodeWorktrees = Schema.decodeUnknownOption(Schema.Array(Worktree))
const decodeArtifacts = Schema.decodeUnknownOption(Schema.Array(Artifact))
const decodeLinks = Schema.decodeUnknownOption(Schema.Array(PullRequestLink))
const decodeExports = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(ThreadExport)))
const decodeList = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))
const decodeTerminals = Schema.decodeUnknownOption(Schema.Array(TerminalSession))
const decodeSubagents = Schema.decodeUnknownOption(Schema.Array(Subagent))

const isStarted = (thread: Thread) => thread.status !== "draft"

const isFinished = (threads: ReadonlyArray<Thread>) => {
  const started = threads.filter((thread) => isStarted(thread) && thread.sideOf === null)
  return started.length > 0 && started.every(isThreadPutAway)
}

const hasWorkAhead = (thread: Thread) =>
  isThreadBusy(thread.status) ||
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
  const github = yield* GitHub

  const locks = new Map<string, Semaphore.Semaphore>()
  const cap = Semaphore.makeUnsafe(1)
  const waking = new Set<string>()
  const usedAt = new Map<string, number>()
  const checkedAt = new Map<string, number>()
  const toldNews = new Map<string, string>()
  const held = new Set<string>()
  const leftAlone = new Set<string>()
  const unreachableSince = new Map<string, number>()

  const lockOf = (environmentId: string) => {
    const lock = locks.get(environmentId) ?? Semaphore.makeUnsafe(1)
    locks.set(environmentId, lock)
    return lock
  }

  const alone = <A, E, R>(environmentId: string, effect: Effect.Effect<A, E, R>) =>
    Semaphore.withPermit(lockOf(environmentId), effect)

  const read = <A>(
    environmentId: string,
    method: RpcMethod,
    payload: unknown,
    decode: (value: unknown) => Option.Option<A>,
  ) =>
    environments.forward(environmentId, { method, payload }).pipe(
      Effect.timeoutOrElse({
        duration: ANSWER_TIMEOUT,
        orElse: () => Effect.fail(new KeepError({ message: `The sandbox machine did not answer ${method}.` })),
      }),
      Effect.flatMap((envelope) => {
        if ("error" in envelope) return Effect.fail(new KeepError({ message: envelope.error.message }))
        const value = Option.getOrUndefined(decode(envelope.result))
        return value === undefined
          ? Effect.fail(new KeepError({ message: `The sandbox machine answered an unexpected ${method} result.` }))
          : Effect.succeed(value)
      }),
    )

  const threadsOf = (environmentId: string) =>
    Effect.map(
      Effect.all([
        read(environmentId, "threads.list", undefined, decodeThreads),
        read(environmentId, "threads.sidechats", undefined, decodeThreads).pipe(
          Effect.orElseSucceed((): ReadonlyArray<Thread> => []),
        ),
      ]),
      (lists) => lists.flat(),
    )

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
    Effect.flatMap(
      read(environmentId, "artifacts.list", undefined, decodeArtifacts).pipe(
        Effect.orElseSucceed((): ReadonlyArray<Artifact> => []),
      ),
      (artifacts) =>
        environments.sleep(
          environmentId,
          [
            ...artifactCalls(artifacts),
            ...threads.filter(isStarted).flatMap(({ id: threadId }) => [
              { method: "threads.transcript" as const, payload: { threadId } },
              { method: "threads.transcript" as const, payload: { threadId, compact: true } },
              { method: "pullRequests.list" as const, payload: { threadId } },
              { method: "commands.list" as const, payload: { threadId }, optional: true as const },
              { method: "threads.closingLine" as const, payload: { threadId }, optional: true as const },
            ]),
            ...MACHINE_LISTS.map((method) => ({ method, payload: undefined })),
            { method: "threads.sidechats", payload: undefined },
            { method: "threads.list", payload: undefined },
          ],
          (answers) => Option.exists(decodeThreads(answers.slice(-2).flat()), isAtRest),
        ),
    )

  const restoreGitHubLogin = (host: AnyHost, sandboxId: string) =>
    Effect.gen(function* () {
      if (!(yield* settings.get).sandboxes.sendGitHubLogin || !(yield* hasLostGitHubLogin(host, sandboxId))) return
      const login = yield* Effect.provideService(machineGitHubLogin, GitHub, github)
      if (login === null) return yield* Effect.logWarning("gh is signed out, so a resumed sandbox has no GitHub login")
      yield* Effect.provideService(sendGitHubLogin(host, sandboxId, login), Settings, settings)
    }).pipe(quietly("could not send this machine's GitHub login to a resumed sandbox"))

  const wakeAlone = (environmentId: string) =>
    Effect.gen(function* () {
      const found = yield* readyThreadSandbox(environmentId)
      if (found === undefined) return
      const { state } = (yield* found.host.list).find(({ id }) => id === found.sandboxId) ?? {}
      const wakeUp = found.host.wake(found.sandboxId)
      yield* state === "running" || state === "starting"
        ? wakeUp
        : environments.setPower(environmentId, "starting").pipe(
            Effect.andThen(withRoom(Effect.sync(() => waking.add(found.record.id)))),
            Effect.andThen(wakeUp),
            Effect.onError(() => environments.setPower(environmentId, "stopped")),
            Effect.ensuring(Effect.sync(() => waking.delete(found.record.id))),
          )
      if (found.record.githubLoginSent) yield* restoreGitHubLogin(found.host, found.sandboxId)
      yield* found.host
        .exec(found.sandboxId, "sudo systemctl start hinacode", SERVICE_TIMEOUT_SECONDS)
        .pipe(Effect.catch((error) => Effect.logWarning("could not start HinaCode on a sandbox", error)))
      usedAt.set(environmentId, yield* Clock.currentTimeMillis)
      unreachableSince.delete(environmentId)
      if (found.record.kept !== null) {
        held.add(environmentId)
        yield* records.patch(found.record.id, { kept: null })
      }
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
        yield* environments.setPower(environmentId, "stopped")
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
      if (record.environmentId !== null) yield* forgetMachine(record.environmentId)
      const host = yield* hostOf(hosts, record.provider)
      const sandbox = (yield* host.list).find(isOurs(record))
      if (sandbox !== undefined) {
        yield* host.remove(sandbox.id)
        yield* Effect.logInfo("deleted a thread's sandbox", sandbox.id, record.phase)
      } else if (record.sandboxId === null) {
        const age = (yield* Clock.currentTimeMillis) - Date.parse(record.createdAt)
        if (age < LOST_START_MS) return
      }
      yield* records.drop(record.id)
    })

  const discardAbandoned = (id: string) =>
    Effect.gen(function* () {
      if (records.inHand.has(id)) return
      const current = (yield* records.all).find((record) => record.id === id)
      if (current !== undefined && current.phase !== "ready") yield* discard(current)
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

  const exportThreads = (host: AnyHost, sandboxId: string) =>
    Effect.gen(function* () {
      const result = yield* host.exec(sandboxId, "hinacode export", EXPORT_TIMEOUT_SECONDS)
      const exported = result.exitCode === 0 ? Option.getOrUndefined(decodeExports(result.stdout)) : undefined
      if (exported === undefined)
        return yield* new KeepError({
          message: `HinaCode on the sandbox could not hand its threads over. ${result.stderr.trim().slice(-300)}`,
        })
      return exported
    })

  const withFolders = (host: AnyHost, sandboxId: string, exported: ThreadExport) =>
    Effect.gen(function* () {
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

  const stopHinaCode = (host: AnyHost, sandboxId: string) =>
    Effect.flatMap(
      host.exec(sandboxId, "sudo systemctl stop hinacode", SERVICE_TIMEOUT_SECONDS),
      ({ exitCode, stderr }) =>
        exitCode === 0
          ? Effect.void
          : Effect.fail(
              new KeepError({ message: `HinaCode did not stop on the sandbox. ${stderr.trim().slice(-300)}` }),
            ),
    )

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
      const check = checkWork(
        host,
        sandboxId,
        [
          ...folders.map(({ rootPath }) => rootPath),
          ...remoteWorktrees.filter(({ status }) => status === "ready").map(({ path }) => path),
        ],
        record.baseline ?? [],
      )
      const keepWork = (work: RepositoryWork) => keep(record, sandboxId, host, threads, { reason: "work", ...work })
      const before = yield* check.pipe(
        Effect.filterOrFail(
          (work) => work === null,
          (work) => ({ work }),
        ),
        Effect.retry(SETTLING_DOWN),
        Effect.catchIf(
          (error) => "work" in error,
          ({ work }) => Effect.succeed(work),
        ),
      )
      if (before !== null) return yield* keepWork(before)
      const wasTouched = lastTouched(threads)
      if (!(yield* sleep(environmentId, threads, (now) => isFinished(now) && lastTouched(now) === wasTouched))) return
      yield* stopHinaCode(host, sandboxId)
      const after = yield* check
      if (after !== null) return yield* keepWork(after)
      const exported = yield* exportThreads(host, sandboxId)
      const atRest = exported.map(({ thread }) => thread)
      if (!isFinished(atRest) || atRest.some(hasWorkAhead) || lastTouched(atRest) !== wasTouched)
        return yield* wakeAlone(environmentId)
      const moved = yield* Effect.forEach(
        exported.filter(({ thread }) => isStarted(thread)),
        (each) => withFolders(host, sandboxId, each),
      )
      const requireNoMessage = Effect.flatMap(environments.hasWaitingMutation(environmentId), (isWaiting) =>
        isWaiting ? Effect.fail(new ThreadTransferError({ message: "A message arrived." })) : Effect.void,
      )
      const imported = yield* transfer
        .import(project.id, moved, Effect.andThen(requireNoMessage, records.patch(record.id, { phase: "deleting" })))
        .pipe(
          Effect.catch((error) =>
            Effect.flatMap(environments.hasWaitingMutation(environmentId), (isWaiting) =>
              isWaiting ? Effect.succeed(null) : Effect.fail(error),
            ),
          ),
        )
      if (imported === null) return
      yield* discard({ ...record, phase: "deleting" }).pipe(quietly("could not delete a finished thread's sandbox yet"))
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
        const terminals = yield* read(environmentId, "terminal.list", { threadId }, decodeTerminals)
        if (terminals.some(({ status, command }) => status === "running" && command !== null)) return true
        const subagents = yield* read(environmentId, "subagents.list", { threadId }, decodeSubagents)
        if (subagents.some(({ status }) => status === "running")) return true
      }
      return false
    })

  const lastUsed = (record: SandboxRecord, threads: ReadonlyArray<Thread>) =>
    Math.max(lastTouched(threads), usedAt.get(record.environmentId ?? "") ?? 0, Date.parse(record.createdAt))

  const stopIfIdle = (
    { record, sandboxId, host }: { record: SandboxRecord; sandboxId: string; host: AnyHost },
    threads: ReadonlyArray<Thread>,
    idleMs: number,
  ) =>
    Effect.gen(function* () {
      const environmentId = record.environmentId!
      if (threads.some(hasWorkAhead)) return false
      if ((yield* Clock.currentTimeMillis) - lastUsed(record, threads) < idleMs) return false
      if (yield* hasOpenWork(environmentId, threads)) return false
      const wasTouched = lastTouched(threads)
      const isUntouched = (now: ReadonlyArray<Thread>) => !now.some(hasWorkAhead) && lastTouched(now) === wasTouched
      if (!(yield* sleep(environmentId, threads, isUntouched))) return false
      yield* host.stop(sandboxId)
      yield* Effect.logInfo("stopped an idle thread's sandbox", sandboxId)
      return true
    })

  const tend = (environmentId: string) =>
    alone(
      environmentId,
      Effect.gen(function* () {
        const found = yield* readyThreadSandbox(environmentId)
        if (found === undefined || (yield* environments.sleeping).has(environmentId)) return
        const threads = yield* threadsOf(environmentId)
        if (threads.some(hasWorkAhead)) return
        const { stopAfterIdleMinutes } = (yield* settings.get).sandboxes
        const idleMs = stopAfterIdleMinutes * 60_000
        const isIdle = (yield* Clock.currentTimeMillis) - lastUsed(found.record, threads) >= idleMs
        if (isFinished(threads) && (isIdle || !held.has(environmentId))) {
          held.delete(environmentId)
          return yield* retire(found, threads)
        }
        yield* stopIfIdle(found, threads, idleMs)
      }),
    )

  const stopForRoom = (environmentId: string) =>
    Semaphore.withPermitsIfAvailable(
      lockOf(environmentId),
      1,
    )(
      Effect.gen(function* () {
        const found = yield* readyThreadSandbox(environmentId)
        if (found === undefined || (yield* environments.sleeping).has(environmentId)) return false
        return yield* stopIfIdle(found, yield* threadsOf(environmentId), IDLE_BEFORE_ROOM_MS)
      }),
    ).pipe(
      Effect.map(Option.getOrElse(() => false)),
      Effect.catch((error) => Effect.as(Effect.logWarning("could not stop a sandbox to make room", error), false)),
    )

  const idleLongestFirst = (running: ReadonlyArray<SandboxRecord>) =>
    Effect.gen(function* () {
      const { clouds } = yield* environments.list
      const now = yield* Clock.currentTimeMillis
      const connected = new Set(clouds.flatMap(({ id, status }) => (status === "connected" ? [id] : [])))
      const known = yield* Effect.forEach(
        running.filter(({ phase, environmentId }) => phase === "ready" && connected.has(environmentId ?? "")),
        (record) =>
          threadsOf(record.environmentId!).pipe(
            Effect.timeout(ROOM_ANSWER_TIMEOUT),
            Effect.map((threads) =>
              threads.some(hasWorkAhead)
                ? []
                : [{ environmentId: record.environmentId!, usedAt: lastUsed(record, threads) }],
            ),
            Effect.orElseSucceed(() => []),
          ),
        { concurrency: 8 },
      )
      return known
        .flat()
        .filter(({ environmentId, usedAt }) => !held.has(environmentId) && now - usedAt >= IDLE_BEFORE_ROOM_MS)
        .toSorted((a, b) => a.usedAt - b.usedAt)
        .map(({ environmentId }) => environmentId)
    })

  const listedBy = (provider: SandboxRecord["provider"]) =>
    Effect.flatMap(hostOf(hosts, provider), (host) => host.list).pipe(
      Effect.map((sandboxes) => [provider, sandboxes] as const),
      Effect.catch((error) =>
        Effect.as(Effect.logWarning("could not count a provider's sandboxes", provider, error.message), null),
      ),
    )

  const withRoom = <A, E, R>(claim: Effect.Effect<A, E, R>) =>
    Semaphore.withPermit(
      cap,
      Effect.gen(function* () {
        const { maxRunning } = (yield* settings.get).sandboxes
        const mine = (yield* records.all).filter(({ use }) => use === "thread")
        const answers = yield* Effect.forEach([...new Set(mine.map(({ provider }) => provider))], listedBy)
        const listed = new Map(answers.filter((answer) => answer !== null))
        const asleep = yield* environments.sleeping
        const isUp = (record: SandboxRecord) =>
          records.inHand.has(record.id) ||
          waking.has(record.id) ||
          (listed
            .get(record.provider)
            ?.some((sandbox) => isOurs(record)(sandbox) && ["running", "starting"].includes(sandbox.state)) ??
            (record.phase === "ready" && !asleep.has(record.environmentId ?? "")))
        const running = mine.filter(isUp)
        let excess = running.length + 1 - maxRunning
        const idle = excess > 0 ? yield* idleLongestFirst(running) : []
        for (const environmentId of idle.length >= excess ? idle : []) {
          if (excess > 0 && (yield* stopForRoom(environmentId))) excess--
        }
        if (excess > 0)
          return yield* new KeepError({
            message: `${running.length} cloud sandboxes are running, the limit is ${maxRunning}, and none of them is idle. Settle or stop one of their threads, or raise the limit in Settings > Sandboxes.`,
          })
        return yield* claim
      }),
    )

  const newsOf = (thread: Thread, link: PullRequestLink) =>
    Effect.gen(function* () {
      if (!(yield* sourceControl.installedFor(link.url))) return null
      if (link.watch !== null && thread.status === "idle") {
        const news = watchNews(link.watch, yield* sourceControl.pullRequestDetail(link.url))
        if (news.events.length > 0 || news.forUser !== null) return JSON.stringify([news.snapshot, news.ci])
      }
      const { status } = yield* sourceControl.pullRequest(link.url)
      return thread.pinnedAt === null && (status === "merged" || status === "closed") ? status : null
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.as(Effect.logWarning("could not check a sleeping thread's pull request", link.url, cause), null),
      ),
    )

  const followPullRequests = (environmentId: string, isKept: boolean) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      if (now - (checkedAt.get(environmentId) ?? 0) < PULL_REQUEST_CHECK_MS) return
      checkedAt.set(environmentId, now)
      const threads = Option.getOrUndefined(yield* Effect.option(threadsOf(environmentId)))
      if (threads === undefined) return yield* wake(environmentId)
      if (isKept) return
      if (isFinished(threads)) return yield* wake(environmentId)
      const waiting = new Map(threads.flatMap((thread) => (isThreadPutAway(thread) ? [] : [[thread.id, thread]])))
      const links = yield* read(environmentId, "pullRequests.all", undefined, decodeLinks)
      const news = yield* Effect.forEach(
        links.flatMap((link) => {
          const thread = waiting.get(link.threadId)
          return thread === undefined ? [] : [{ id: link.id, thread, link }]
        }),
        ({ id, thread, link }) => Effect.map(newsOf(thread, link), (text) => ({ id, text })),
        { concurrency: 4 },
      )
      const unheard = news.flatMap(({ id, text }) => (text === null || toldNews.get(id) === text ? [] : [{ id, text }]))
      if (unheard.length === 0) return
      yield* wake(environmentId)
      for (const { id, text } of unheard) toldNews.set(id, text)
    })

  const tendRecord = (
    record: SandboxRecord,
    listed: ReadonlyArray<ListedSandbox>,
    connected: ReadonlySet<string>,
    strays: { hasWoken: boolean },
  ) =>
    Effect.gen(function* () {
      if (record.phase !== "ready") return yield* discardAbandoned(record.id)
      const { environmentId, sandboxId } = record
      if (sandboxId === null) return
      const state = listed.find(({ id }) => id === sandboxId)?.state
      if (environmentId === null) {
        if (state !== "running" || record.kept !== null) return
        return yield* stopBroken(
          record,
          sandboxId,
          "Its machine was removed from HinaCode, so the sandbox was stopped.",
        )
      }
      if (connected.has(environmentId)) {
        leftAlone.delete(environmentId)
        if (record.kept !== null && !unreachableSince.has(environmentId))
          yield* records.patch(record.id, { kept: null })
        yield* tend(environmentId).pipe(
          Effect.tapError(() =>
            Effect.matchEffect(threadsOf(environmentId), {
              onFailure: () =>
                afterUnusableAnswers(
                  environmentId,
                  records.patch(record.id, { kept: { reason: "failed", message: UNREADABLE } }),
                ),
              onSuccess: (threads) =>
                threads.some(hasWorkAhead)
                  ? Effect.void
                  : afterUnusableAnswers(environmentId, stopBroken(record, sandboxId, UNREACHABLE)),
            }),
          ),
        )
        return void unreachableSince.delete(environmentId)
      }
      if ((yield* environments.sleeping).has(environmentId)) {
        if (state === "running") return yield* alone(environmentId, stopLeftover(environmentId))
        return yield* followPullRequests(environmentId, record.kept !== null)
      }
      if (state === "running") {
        if (unreachableSince.has(environmentId)) yield* environments.setPower(environmentId, null)
        return yield* afterUnusableAnswers(environmentId, stopBroken(record, sandboxId, UNREACHABLE))
      }
      if (state === "stopped" && !waking.has(record.id)) yield* environments.setPower(environmentId, "stopped")
      if (state !== "stopped" || record.kept !== null || strays.hasWoken || leftAlone.has(environmentId)) return
      strays.hasWoken = true
      leftAlone.add(environmentId)
      yield* wake(environmentId)
    }).pipe(quietly("could not tend a thread's sandbox"))

  const afterUnusableAnswers = <E>(environmentId: string, giveUp: Effect.Effect<void, E>) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const since = unreachableSince.get(environmentId) ?? now
      unreachableSince.set(environmentId, since)
      if (now - since >= UNREACHABLE_MS) yield* giveUp
    })

  const stopBroken = (record: SandboxRecord, sandboxId: string, message: string) =>
    Effect.gen(function* () {
      yield* records.patch(record.id, { kept: { reason: "failed", message } })
      yield* Effect.flatMap(hostOf(hosts, record.provider), (host) => host.stop(sandboxId))
    })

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
    const strays = { hasWoken: false }
    const connected = new Set(clouds.flatMap(({ id, status }) => (status === "connected" ? [id] : [])))
    for (const provider of new Set(mine.map((record) => record.provider))) {
      const listed = yield* Effect.flatMap(hostOf(hosts, provider), (host) => host.list).pipe(
        Effect.catchCause((cause) => Effect.as(Effect.logWarning("could not list sandboxes", cause), [])),
      )
      yield* Effect.forEach(
        mine.filter((record) => record.provider === provider),
        (record) => tendRecord(record, listed, connected, strays),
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
      const isIdle = methodKind[method] === "read" ? !TRANSFER_READS.has(method) : PASSIVE_METHODS.has(method)
      if (isIdle) return Effect.void
      return Effect.map(Clock.currentTimeMillis, (now) => void usedAt.set(environmentId, now))
    },
    offlineMutation: (environmentId, method) =>
      PASSIVE_METHODS.has(method)
        ? Effect.flatMap(environments.sleeping, (sleeping) =>
            sleeping.has(environmentId)
              ? Effect.fail(new KeepError({ message: "The sandbox is stopped." }))
              : Effect.void,
          )
        : wake(environmentId).pipe(Effect.tapError((error) => Effect.logWarning("could not resume a sandbox", error))),
  } satisfies CloudHooks)

  yield* Effect.schedule(sweep, Schedule.spaced(SWEEP_INTERVAL)).pipe(Effect.forkScoped)

  return SandboxKeeper.of({ wake, stop, discard, withRoom, sweep })
})

export const layer = Layer.effect(SandboxKeeper, make)

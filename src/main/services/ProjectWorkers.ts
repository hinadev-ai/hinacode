import { Effect, FiberMap, Layer, Option, Schema, Stream } from "effect"
import {
  authorThreadIdOf,
  isThreadBusy,
  type Project,
  projectOnHold,
  Thread,
  type ThreadStatus,
} from "../../shared/domain.ts"
import { AgentRunner } from "./AgentRunner.ts"
import { botChat } from "./botChat.ts"
import { Environments } from "./Environments.ts"
import { Events, PushBroadcast } from "./Events.ts"
import { Messages } from "./Messages.ts"
import { Projects } from "./Projects.ts"
import { Settings } from "./Settings.ts"
import { Threads } from "./Threads.ts"

const workerStops: Partial<Record<ThreadStatus, string>> = {
  idle: "ended its turn",
  awaiting_approval: "waits for an approval or an answer",
  limited: "hit its usage limit",
}

export const workerStoppedMessage = (worker: Pick<Thread, "id" | "title" | "status">, machineName?: string) =>
  `[HinaCode] @thread:${worker.id} ${JSON.stringify(worker.title)}${machineName === undefined ? "" : ` (on ${machineName})`} ${workerStops[worker.status]}.`

interface Coordinator {
  readonly project: Project
  readonly chat: Thread | null
}

const make = Effect.gen(function* () {
  const projects = yield* Projects
  const runner = yield* AgentRunner
  const threads = yield* Threads
  const messages = yield* Messages
  const environments = yield* Effect.serviceOption(Environments)
  const broadcast = yield* Effect.serviceOption(PushBroadcast)
  const chatContext = yield* Effect.context<AgentRunner | Events | Settings | Threads>()
  const decodeThreads = Schema.decodeUnknownOption(Schema.Array(Thread))

  const statuses = new Map<string, ThreadStatus>()
  const heldWhilePaused = new Set<string>()
  const reports = yield* FiberMap.make<string>()

  const orNull = <A, E, R>(effect: Effect.Effect<A, E | { readonly _tag: "NotFoundError" }, R>) =>
    effect.pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))

  const coordinatorOf = (worker: Thread) =>
    Effect.gen(function* () {
      const ownerId = worker.ownerProjectId ?? null
      const authorId = authorThreadIdOf(worker)
      if (ownerId === null || ownerId === worker.projectId || authorId === null) return null
      const project = yield* orNull(projects.get(ownerId))
      if (project === null || project.kind !== "bot") return null
      const author = yield* orNull(threads.get(authorId))
      if (author !== null && author.projectId !== ownerId) return null
      const coordinator: Coordinator = {
        project,
        chat: author === null || author.status === "archived" ? null : author,
      }
      return coordinator
    })

  const handedOver = (threadId: string, messageId: string) =>
    threads
      .get(threadId)
      .pipe(
        Effect.flatMap(({ queue }) =>
          queue.some((queued) => queued.id === messageId) ? Effect.succeed(true) : messages.has(messageId),
        ),
      )

  const chatOf = ({ project, chat }: Coordinator) =>
    chat === null ? botChat(project).pipe(Effect.provide(chatContext)) : Effect.succeed(chat)

  const machineNameOf = (environmentId: string | undefined) =>
    environmentId === undefined || Option.isNone(environments)
      ? Effect.succeed(undefined)
      : environments.value.list.pipe(
          Effect.map(({ clouds }) => clouds.find((cloud) => cloud.id === environmentId)?.name),
          Effect.orElseSucceed(() => undefined),
        )

  const reportStop = (stopped: Thread, environmentId?: string) =>
    Effect.gen(function* () {
      const { askedBy = null, reason = null } = stopped.lastStop ?? {}
      const wasPressed = askedBy !== null && (reason === null || isThreadBusy(stopped.status))
      if (wasPressed || reason === "stopped") return
      const coordinator = yield* coordinatorOf(stopped)
      if (coordinator === null) return
      if (projectOnHold(coordinator.project) !== null) {
        heldWhilePaused.add(stopped.id)
        return
      }
      if (coordinator.chat !== null) yield* runner.turnEnded(coordinator.chat.id)
      if (statuses.get(stopped.id) !== stopped.status) return
      const latest = yield* coordinatorOf(stopped)
      if (latest === null) return
      if (projectOnHold(latest.project) !== null) {
        heldWhilePaused.add(stopped.id)
        return
      }
      const chat = yield* chatOf(latest)
      const messageId = `bot-worker-${stopped.id}-${stopped.updatedAt}`
      if (yield* handedOver(chat.id, messageId)) return
      yield* runner.steerWhen({
        threadId: chat.id,
        text: workerStoppedMessage(stopped, yield* machineNameOf(environmentId)),
        attachments: [],
        messageId,
        when: Effect.succeed(true),
      })
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("could not tell a project its worker stopped", cause)))

  const report = (worker: Thread, environmentId?: string) =>
    FiberMap.run(reports, worker.id, reportStop(worker, environmentId)).pipe(Effect.asVoid)

  const observeThread = (thread: Thread, environmentId?: string) => {
    const previous = statuses.get(thread.id)
    statuses.set(thread.id, thread.status)
    return previous === "running" && thread.status in workerStops ? report(thread, environmentId) : Effect.void
  }

  const stoppedUnheard = (worker: Thread) =>
    Effect.map(
      coordinatorOf(worker),
      (coordinator) =>
        coordinator !== null &&
        coordinator.chat !== null &&
        worker.settledAt === null &&
        worker.updatedAt > coordinator.chat.updatedAt,
    )

  const catchUp = (workers: ReadonlyArray<Thread>, environmentId?: string) =>
    Effect.forEach(
      workers,
      (worker) =>
        Effect.gen(function* () {
          const wasRunning = statuses.get(worker.id) === "running"
          statuses.set(worker.id, worker.status)
          if (!(worker.status in workerStops)) return
          const held = heldWhilePaused.delete(worker.id)
          if (wasRunning || held || (yield* stoppedUnheard(worker))) yield* report(worker, environmentId)
        }),
      { discard: true },
    ).pipe(Effect.catchCause((cause) => Effect.logWarning("could not catch up with a project's workers", cause)))

  const remoteThreadsOn = (environmentId: string) =>
    Option.isNone(environments)
      ? Effect.succeed([] as ReadonlyArray<Thread>)
      : environments.value.forward(environmentId, { method: "threads.list", payload: undefined }).pipe(
          Effect.map((envelope) =>
            "error" in envelope ? [] : Option.getOrElse(decodeThreads(envelope.result), () => []),
          ),
          Effect.orElseSucceed(() => [] as ReadonlyArray<Thread>),
        )

  const catchUpMachine = (environmentId: string) =>
    Effect.gen(function* () {
      const hasProjects = (yield* projects.list).some(({ kind }) => kind === "bot")
      if (hasProjects) yield* catchUp(yield* remoteThreadsOn(environmentId), environmentId)
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("could not catch up with a machine", cause)))

  const catchUpProject = (projectId: string) =>
    Effect.gen(function* () {
      const owned = (all: ReadonlyArray<Thread>) => all.filter(({ ownerProjectId }) => ownerProjectId === projectId)
      yield* catchUp(owned(yield* threads.list))
      if (Option.isNone(environments)) return
      const { clouds } = yield* environments.value.list
      for (const cloud of clouds) {
        if (cloud.status === "connected") yield* catchUp(owned(yield* remoteThreadsOn(cloud.id)), cloud.id)
      }
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("could not catch up with a resumed project", cause)))

  yield* (yield* threads.writes).pipe(
    Stream.runForEach((thread) => observeThread(thread)),
    Effect.forkScoped,
  )
  if (Option.isSome(environments)) {
    yield* environments.value.onPush((environmentId, event) => {
      if (event.type === "thread.updated") return observeThread(event.thread, environmentId)
      if (event.type === "environment.status" && event.status === "connected") {
        return catchUpMachine(environmentId)
      }
      return Effect.void
    })
  }
  if (Option.isSome(broadcast)) {
    const pausedIds = Effect.map(
      projects.list.pipe(Effect.orElseSucceed(() => [])),
      (all) => new Set(all.filter((project) => projectOnHold(project) !== null).map(({ id }) => id)),
    )
    let paused = yield* pausedIds
    const runFork = Effect.runForkWith(yield* Effect.context<never>())
    yield* broadcast.value.subscribe((event) => {
      if (event.type !== "projects.changed") return
      runFork(
        Effect.gen(function* () {
          const before = paused
          paused = yield* pausedIds
          yield* Effect.forEach(
            [...before].filter((id) => !paused.has(id)),
            catchUpProject,
            { discard: true },
          )
        }),
      )
    })
  }
})

export const layer = Layer.effectDiscard(make)

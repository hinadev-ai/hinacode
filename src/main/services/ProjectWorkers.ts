import { randomUUID } from "node:crypto"
import { type Cause, Effect, FiberSet, Layer, Option, Schema, Semaphore, Stream } from "effect"
import { SqlClient } from "effect/sql"
import {
  authorThreadIdOf,
  isSwitchedOff,
  isThreadBusy,
  type Project,
  projectOnHold,
  type StopReason,
  Thread,
} from "../../shared/domain.ts"
import { AgentRunner } from "./AgentRunner.ts"
import { botChat } from "./botChat.ts"
import { nowIso } from "./clock.ts"
import { Environments } from "./Environments.ts"
import { Events, PushBroadcast } from "./Events.ts"
import { Messages } from "./Messages.ts"
import { Projects } from "./Projects.ts"
import { Settings } from "./Settings.ts"
import { Threads } from "./Threads.ts"
import { isStopped } from "../../shared/threadLifecycle.ts"

const SETTLE_TIME = "250 millis"
const HELD_TIME = "1 second"
const RETRY_TIME = "30 seconds"

const stopWords = {
  finished: "ended its turn",
  failed: "failed",
  interrupted: "was interrupted by a restart",
  waiting: "waits for an approval or an answer",
  limited: "hit its usage limit",
} as const satisfies Partial<Record<StopReason, string>>

interface Stop {
  readonly seq: number
  readonly reason: keyof typeof stopWords
}

const olderMachineStop = ({ status, turnEndedAt, updatedAt }: Thread): Stop | null => {
  const at = (time: string | null, reason: Stop["reason"]) => (time === null ? null : { seq: Date.parse(time), reason })
  if (status === "idle") return at(turnEndedAt, "finished")
  if (status === "limited") return at(turnEndedAt ?? updatedAt, "limited")
  if (status === "interrupted") return at(updatedAt, "interrupted")
  return status === "awaiting_approval" ? at(updatedAt, "waiting") : null
}

export const stopToReport = (thread: Thread): Stop | null => {
  const wasPutAway = thread.settledAt !== null && (thread.status === "limited" || thread.status === "interrupted")
  if (thread.status === "archived" || wasPutAway) return null
  if (thread.lastStop === undefined) return olderMachineStop(thread)
  if (thread.lastStop === null) return null
  const { seq, reason, askedBy } = thread.lastStop
  const wasPressed = askedBy !== null && (reason !== "finished" || isThreadBusy(thread.status))
  return wasPressed || reason === null || reason === "stopped" ? null : { seq, reason }
}

export const reportLine = (
  worker: Pick<Thread, "id" | "title">,
  reason: Stop["reason"],
  machineName: string | undefined,
) =>
  `[HinaCode] @thread:${worker.id} ${JSON.stringify(worker.title)}${machineName === undefined ? "" : ` (on ${machineName})`} ${stopWords[reason]}.`

interface Report {
  readonly threadId: string
  readonly authorId: string
  readonly environmentId: string | null
  readonly stopSeq: number
  readonly line: string
}

interface Claim extends Report {
  readonly messageId: string
}

const isAtRest = (chat: Thread) => chat.status === "draft" || (chat.status === "idle" && !isStopped(chat))

const canReceive = (chat: Thread) => isAtRest(chat) || (chat.status === "running" && !chat.lastStop?.askedBy)

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const projects = yield* Projects
  const runner = yield* AgentRunner
  const threads = yield* Threads
  const messages = yield* Messages
  const environments = Option.getOrUndefined(yield* Effect.serviceOption(Environments))
  const broadcast = Option.getOrUndefined(yield* Effect.serviceOption(PushBroadcast))
  const chatContext = yield* Effect.context<AgentRunner | Events | Settings | Threads>()
  const decodeThreads = Schema.decodeUnknownOption(Schema.Array(Thread))

  const [{ at: reportsSince }] = (yield* sql<{ readonly at: number }>`
    SELECT unixepoch(created_at) * 1000 AS at FROM effect_sql_migrations WHERE name = 'worker_report'
  `) as unknown as readonly [{ readonly at: number }]

  const elsewhere = new Map<string, Map<string, Thread>>()
  const locks = new Map<string, Semaphore.Semaphore>()
  const waiting = new Set<string>()
  const retrying = new Set<string>()
  const resting = new Set<string>()
  const listed = new Set<string>()
  const sweeps = yield* FiberSet.make()

  const sinceItChanged = (known: Thread | undefined, thread: Thread): Thread =>
    thread.lastStop === undefined && known?.status === thread.status && thread.status !== "idle"
      ? { ...thread, updatedAt: known.updatedAt }
      : thread

  const orNull = <A, E, R>(effect: Effect.Effect<A, E | { readonly _tag: "NotFoundError" }, R>) =>
    effect.pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))

  const openProject = (id: string) =>
    Effect.map(orNull(projects.get(id)), (project) =>
      project !== null && project.kind === "bot" && projectOnHold(project) === null ? project : null,
    )

  const authorIn = (project: Project, worker: Thread, told: ReadonlyMap<string, number>) =>
    Effect.gen(function* () {
      const authorId = authorThreadIdOf(worker)
      if (authorId === null || worker.ownerProjectId !== project.id || worker.projectId === project.id) return null
      const author = yield* orNull(threads.get(authorId))
      if (author !== null) return author.projectId === project.id ? authorId : null
      const wasWorker = told.has(authorId) || [...elsewhere.values()].some((known) => known.has(authorId))
      return wasWorker ? null : authorId
    })

  const conversationFor = (project: Project, authorId: string) =>
    Effect.gen(function* () {
      const author = yield* orNull(threads.get(authorId))
      if (author !== null && author.projectId === project.id && author.status !== "archived") return author
      return Option.getOrNull(yield* threads.latestActive(project.id))
    })

  const newReports = (project: Project) =>
    Effect.gen(function* () {
      const told = new Map(
        (yield* sql<{ readonly threadId: string; readonly stopSeq: number }>`
          SELECT thread_id, stop_seq FROM worker_report
        `).map((row) => [row.threadId, row.stopSeq]),
      )
      const clouds = environments === undefined ? [] : (yield* environments.list).clouds
      const reachable = clouds.filter(({ status }) => status === "connected" || isSwitchedOff(status))
      const places = [
        { environmentId: null, machine: undefined, workers: yield* threads.list },
        ...reachable.map(({ id, name }) => ({
          environmentId: id,
          machine: name,
          workers: [...(elsewhere.get(id)?.values() ?? [])],
        })),
      ]
      const reports: Array<Report> = []
      let isHeld = false
      for (const { environmentId, machine, workers } of places) {
        for (const worker of workers) {
          const stop = worker.ownerProjectId === project.id ? stopToReport(worker) : null
          if (stop === null || stop.seq <= Math.max(reportsSince, told.get(worker.id) ?? 0)) continue
          const authorId = yield* authorIn(project, worker, told)
          if (authorId === null) continue
          if (environmentId === null && stop.reason !== "waiting" && (yield* runner.isBusy(worker.id))) {
            isHeld = true
            continue
          }
          const line = reportLine(worker, stop.reason, machine)
          reports.push({ threadId: worker.id, authorId, environmentId, stopSeq: stop.seq, line })
        }
      }
      return { reports, isHeld }
    })

  const stateOfClaim = ({ threadId, environmentId, stopSeq }: Claim) =>
    Effect.gen(function* () {
      const here = yield* orNull(threads.get(threadId))
      const row = here ?? (environmentId === null ? null : elsewhere.get(environmentId)?.get(threadId))
      if (row === null || row === undefined)
        return environmentId !== null && !listed.has(environmentId) ? "holds" : "over"
      const stop = stopToReport(row)
      if (stop?.seq !== stopSeq) return "over"
      const isHeld = here !== null && stop.reason !== "waiting" && (yield* runner.isBusy(threadId))
      return isHeld ? "held" : "holds"
    })

  const unsentClaims = (projectId: string) => sql<Claim>`
    SELECT thread_id, author_id, environment_id, stop_seq, line, message_id FROM worker_report
    WHERE project_id = ${projectId} AND sent_at IS NULL ORDER BY rowid
  `

  const claim = (projectId: string, due: ReadonlyArray<Report>) => {
    const messageId = `bot-worker-${randomUUID()}`
    return Effect.forEach(
      due,
      (report) => sql`
        INSERT INTO worker_report ${sql.insert({ ...report, projectId, messageId, sentAt: null })}
        ON CONFLICT (thread_id) DO UPDATE SET project_id = excluded.project_id, author_id = excluded.author_id, environment_id = excluded.environment_id,
          stop_seq = excluded.stop_seq, line = excluded.line, message_id = excluded.message_id, sent_at = NULL
      `,
      { discard: true },
    ).pipe(sql.withTransaction, Effect.as(messageId))
  }

  const markSent = (messageId: string) =>
    Effect.flatMap(nowIso, (now) => sql`UPDATE worker_report SET sent_at = ${now} WHERE message_id = ${messageId}`)

  const isHandedOver = (chat: Thread | null, messageId: string) =>
    chat?.queue.some((queued) => queued.id === messageId) ? Effect.succeed(true) : messages.has(messageId)

  const send = (project: Project, conversation: Thread | null, claims: ReadonlyArray<Claim>, messageId: string) =>
    Effect.gen(function* () {
      const states = yield* Effect.forEach(claims, stateOfClaim)
      if (states.includes("held")) {
        yield* lookAgain(project.id, HELD_TIME)
        return false
      }
      const lines = claims.filter((_, index) => states[index] === "holds").map(({ line }) => line)
      if (lines.length === 0) return true
      const chat = conversation ?? (yield* botChat(project).pipe(Effect.provide(chatContext)))
      return yield* runner.steerWhen({
        threadId: chat.id,
        text: lines.join("\n"),
        attachments: [],
        messageId,
        when: Effect.gen(function* () {
          if ((yield* openProject(project.id)) === null) return false
          const current = yield* orNull(threads.get(chat.id))
          return current !== null && canReceive(current)
        }),
      })
    })

  const deliver = (project: Project, chat: Thread | null, claims: ReadonlyArray<Claim>) =>
    Effect.gen(function* () {
      const messageId = claims[0]!.messageId
      const isHandedOverAlready = yield* isHandedOver(chat, messageId)
      if (!isHandedOverAlready) {
        if (!(yield* isFree(project.id, chat)) || !(yield* send(project, chat, claims, messageId))) return
      }
      yield* markSent(messageId)
      yield* look(project.id)
    })

  const isFree = (projectId: string, chat: Thread | null) =>
    Effect.gen(function* () {
      if (chat === null) return true
      if (!isAtRest(chat)) return false
      if (!(yield* runner.isBusy(chat.id))) return true
      yield* lookAgain(projectId, HELD_TIME)
      return false
    })

  const byConversation = <T extends Report>(project: Project, reports: ReadonlyArray<T>) =>
    Effect.gen(function* () {
      const groups = new Map<string | null, { readonly chat: Thread | null; readonly reports: Array<T> }>()
      for (const report of reports) {
        const chat = yield* conversationFor(project, report.authorId)
        const group = groups.get(chat?.id ?? null) ?? { chat, reports: [] }
        group.reports.push(report)
        groups.set(chat?.id ?? null, group)
      }
      return groups
    })

  const orRest = (projectId: string, conversation: string) =>
    Effect.catchCause((cause: Cause.Cause<unknown>) =>
      Effect.gen(function* () {
        yield* Effect.logWarning("could not tell a conversation that its threads stopped", conversation, cause)
        resting.add(conversation)
        const again = Effect.suspend(() => {
          resting.delete(conversation)
          return look(projectId)
        })
        yield* FiberSet.run(sweeps, Effect.andThen(Effect.sleep(RETRY_TIME), again))
      }),
    )

  const sweep = (projectId: string): Effect.Effect<void> =>
    Effect.gen(function* () {
      const project = yield* openProject(projectId)
      if (project === null) return
      const unsent = Map.groupBy(yield* unsentClaims(projectId), ({ messageId }) => messageId)
      const awaited = new Set<string | null>()
      for (const claims of unsent.values()) {
        const chat = yield* conversationFor(project, claims[0]!.authorId)
        awaited.add(chat?.id ?? null)
        const conversation = chat?.id ?? projectId
        if (!resting.has(conversation)) yield* deliver(project, chat, claims).pipe(orRest(projectId, conversation))
      }
      const { reports, isHeld } = yield* newReports(project)
      if (isHeld) yield* lookAgain(projectId, HELD_TIME)
      for (const [chatId, group] of yield* byConversation(project, reports)) {
        const conversation = chatId ?? projectId
        if (awaited.has(chatId) || resting.has(conversation)) continue
        yield* Effect.gen(function* () {
          if (!(yield* isFree(projectId, group.chat))) return
          const messageId = yield* claim(projectId, group.reports)
          yield* deliver(
            project,
            group.chat,
            group.reports.map((report) => ({ ...report, messageId })),
          )
        }).pipe(orRest(projectId, conversation))
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.andThen(
          Effect.logWarning("could not tell a project that its threads stopped", projectId, cause),
          lookAgain(projectId, RETRY_TIME),
        ),
      ),
    )

  const lockOf = (projectId: string) => {
    const lock = locks.get(projectId) ?? Semaphore.makeUnsafe(1)
    locks.set(projectId, lock)
    return lock
  }

  const look = (projectId: string): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (waiting.has(projectId)) return Effect.void
      waiting.add(projectId)
      const run = Effect.suspend(() => {
        waiting.delete(projectId)
        return sweep(projectId)
      })
      return FiberSet.run(
        sweeps,
        Effect.andThen(Effect.sleep(SETTLE_TIME), Semaphore.withPermit(lockOf(projectId), run)),
      ).pipe(Effect.asVoid)
    })

  const lookAgain = (projectId: string, after: typeof HELD_TIME | typeof RETRY_TIME): Effect.Effect<void> =>
    Effect.suspend(() => {
      const key = `${projectId} ${after}`
      if (retrying.has(key)) return Effect.void
      retrying.add(key)
      const again = Effect.suspend(() => {
        retrying.delete(key)
        return look(projectId)
      })
      return FiberSet.run(sweeps, Effect.andThen(Effect.sleep(after), again)).pipe(Effect.asVoid)
    })

  const lookEverywhere = projects.list.pipe(
    Effect.flatMap((all) =>
      Effect.forEach(
        all.filter(({ kind }) => kind === "bot"),
        ({ id }) => look(id),
        { discard: true },
      ),
    ),
    Effect.catchCause((cause) => Effect.logWarning("could not look for stopped threads", cause)),
  )

  const lookAbout = (thread: Thread) => {
    const ownerId = thread.ownerProjectId ?? null
    return Effect.andThen(
      ownerId !== null && stopToReport(thread) !== null ? look(ownerId) : Effect.void,
      thread.status === "idle" || thread.status === "archived" ? look(thread.projectId) : Effect.void,
    )
  }

  const readMachines = (environmentIds: ReadonlyArray<string>): Effect.Effect<void> =>
    Effect.gen(function* () {
      const refused: Array<string> = []
      if (environments === undefined || !(yield* projects.list).some(({ kind }) => kind === "bot")) return
      yield* Effect.forEach(
        environmentIds,
        (id) =>
          Effect.suspend(() => {
            const before = new Map(elsewhere.get(id))
            return Effect.map(environments.forward(id, { method: "threads.list", payload: undefined }), (envelope) => {
              const answer = "error" in envelope ? Option.none() : decodeThreads(envelope.result)
              if ("error" in envelope) return void refused.push(id)
              if (Option.isNone(answer)) return
              const owned = answer.value.filter(({ ownerProjectId }) => (ownerProjectId ?? null) !== null)
              const pushedMeanwhile = [...(elsewhere.get(id) ?? [])].filter(([key, row]) => before.get(key) !== row)
              const rows = owned.map((row) => [row.id, sinceItChanged(before.get(row.id), row)] as const)
              elsewhere.set(id, new Map([...rows, ...pushedMeanwhile]))
              listed.add(id)
            })
          }),
        { discard: true, concurrency: "unbounded" },
      )
      yield* lookEverywhere
      const { clouds } = yield* environments.list
      const retried = refused.filter((id) => clouds.some((cloud) => cloud.id === id && cloud.status === "connected"))
      if (retried.length > 0)
        yield* FiberSet.run(sweeps, Effect.andThen(Effect.sleep(RETRY_TIME), readMachines(retried)))
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("could not read another machine's threads", cause)))

  yield* (yield* threads.writes).pipe(Stream.runForEach(lookAbout), Effect.forkScoped)
  if (environments !== undefined) {
    yield* environments.onPush((environmentId, event) => {
      if (event.type === "environment.status" && event.status === "connected") return readMachines([environmentId])
      if (event.type === "thread.removed") {
        elsewhere.get(environmentId)?.delete(event.id)
        return Effect.void
      }
      if (event.type !== "thread.updated" || (event.thread.ownerProjectId ?? null) === null) return Effect.void
      const known = elsewhere.get(environmentId) ?? new Map<string, Thread>()
      elsewhere.set(environmentId, known.set(event.thread.id, sinceItChanged(known.get(event.thread.id), event.thread)))
      return lookAbout(event.thread)
    })
    const { clouds } = yield* environments.list
    const answering = clouds.filter(({ status }) => status === "connected" || isSwitchedOff(status))
    yield* Effect.forkScoped(readMachines(answering.map(({ id }) => id)))
  }
  if (broadcast !== undefined) {
    const runFork = Effect.runForkWith(yield* Effect.context<never>())
    yield* broadcast.subscribe((event) => {
      if (event.type === "projects.changed" || event.type === "thread.removed") runFork(lookEverywhere)
    })
  }
  yield* lookEverywhere
})

export const layer = Layer.effectDiscard(make)

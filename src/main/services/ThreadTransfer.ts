import { existsSync } from "node:fs"
import { cp, mkdir, readdir, rename, rm } from "node:fs/promises"
import { basename, dirname, join, sep } from "node:path"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { Message, Thread, type ThreadExport } from "../../shared/domain.ts"
import { Artifacts } from "./Artifacts.ts"
import { Attachments } from "./Attachments.ts"
import type { NotFoundError, PersistenceError } from "./errors.ts"
import { Messages } from "./Messages.ts"
import { PullRequests } from "./PullRequests.ts"
import { Scratch } from "./Scratch.ts"
import { Threads } from "./Threads.ts"
import { decodeTar, writeTree } from "./tinyVm/tar.ts"
import { Worktrees } from "./Worktrees.ts"

export interface MovedFolder {
  readonly folder: ThreadExport["folders"][number]
  readonly tar: Uint8Array
}

export interface MovedThread {
  readonly exported: ThreadExport
  readonly folders: ReadonlyArray<MovedFolder>
}

export class ThreadTransferError extends Schema.TaggedError<ThreadTransferError>()("ThreadTransferError", {
  message: Schema.String,
}) {}

export class ThreadTransfer extends Context.Service<
  ThreadTransfer,
  {
    readonly exportAll: Effect.Effect<ReadonlyArray<ThreadExport>, PersistenceError | NotFoundError>
    readonly import: (
      projectId: string,
      moved: ReadonlyArray<MovedThread>,
      alongside: Effect.Effect<void, PersistenceError | ThreadTransferError>,
    ) => Effect.Effect<ReadonlyArray<Thread>, ThreadTransferError>
  }
>()("hinacode/ThreadTransfer") {}

const SAFE_ID = /^(?:[0-9a-zA-Z_]+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/

const Texts = Schema.Struct({
  messages: Schema.Array(Message),
  queue: Thread.fields.queue,
  scheduled: Thread.fields.scheduled,
})
const decodeTexts = Schema.decodeUnknownEffect(Schema.fromJsonString(Texts))

const isNamesake = (a: string, b: string) => a === b || a.endsWith(`-${b}`) || b.endsWith(`-${a}`)

const parentsFirst = (moved: ReadonlyArray<MovedThread>) => {
  const depth = ({ exported: { thread } }: MovedThread): number => {
    const above = moved.find(({ exported }) => exported.thread.id === (thread.sideOf ?? thread.parentId))
    return above === undefined || above.exported.thread.id === thread.id ? 0 : 1 + depth(above)
  }
  return moved.toSorted((a, b) => depth(a) - depth(b))
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const threads = yield* Threads
  const messages = yield* Messages
  const pullRequests = yield* PullRequests
  const worktrees = yield* Worktrees
  const artifacts = yield* Artifacts
  const attachments = yield* Attachments
  const scratch = yield* Scratch

  const claimLeftBehind = (thread: Thread, told: ReadonlyArray<Message>, live: ReadonlyArray<Thread>) =>
    Effect.gen(function* () {
      const text = JSON.stringify([told, thread.queue, thread.scheduled])
      const liveIds = new Set(live.map(({ id }) => id))
      const own = attachments.folderOf(thread.id)
      const root = dirname(own)
      const liveFolders = new Set(live.map(({ id }) => attachments.folderOf(id)))
      // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- rare user-initiated thread export checks root presence
      const names = existsSync(root) ? yield* Effect.promise(() => readdir(root)) : []
      const folders = names
        .map((name) => join(root, name))
        .filter((path) => !liveFolders.has(path) && text.includes(JSON.stringify(path + sep).slice(1, -1)))
      for (const path of folders) yield* Effect.promise(() => cp(path, own, { recursive: true }))
      for (const { id, threadId } of yield* artifacts.list)
        if (threadId !== undefined && !liveIds.has(threadId) && text.includes(id))
          yield* Effect.promise(() => artifacts.store.giveTo(id, thread.id))
      return folders
    })

  const giveUnclaimed = (heir: Thread, live: ReadonlyArray<Thread>) =>
    Effect.gen(function* () {
      const liveIds = new Set(live.map(({ id }) => id))
      for (const { id, threadId } of yield* artifacts.list)
        if (threadId !== undefined && !liveIds.has(threadId))
          yield* Effect.promise(() => artifacts.store.giveTo(id, heir.id))
    })

  const exportThread = (thread: Thread, leftBehind: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const threadId = thread.id
      const told = yield* messages.list(threadId)
      const worktree = thread.worktreeId === null ? null : yield* worktrees.get(thread.worktreeId)
      const own = (yield* artifacts.list).filter((artifact) => artifact.threadId === threadId)
      return {
        thread,
        messages: told,
        pullRequests: yield* pullRequests.list(threadId),
        worktree: worktree === null ? null : { worktree, head: yield* worktrees.headOf(worktree.id) },
        folders: [
          ...leftBehind.map((path) => ({ kind: "attachments" as const, path })),
          { kind: "attachments" as const, path: attachments.folderOf(threadId) },
          { kind: "scratch" as const, path: yield* scratch.ensure(thread) },
          ...own.map(({ id }) => ({ kind: "artifact" as const, path: join(artifacts.store.root, id) })),
          // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- rare user-initiated thread export filters existing folders
        ].filter(({ path }) => existsSync(path)),
      }
    })

  const exportAll = Effect.gen(function* () {
    const all = [...(yield* threads.list), ...(yield* threads.sidechats)]
    const started = all.filter(({ status }) => status !== "draft")
    const leftBehind = new Map<string, ReadonlyArray<string>>()
    for (const thread of started)
      leftBehind.set(thread.id, yield* claimLeftBehind(thread, yield* messages.list(thread.id), started))
    if (started[0] !== undefined) yield* giveUnclaimed(started[0], started)
    return yield* Effect.forEach(all, (thread) => exportThread(thread, leftBehind.get(thread.id) ?? []))
  })

  const localFolder = (thread: Thread, { kind, path }: MovedFolder["folder"]) => {
    switch (kind) {
      case "attachments":
        return Effect.succeed(attachments.folderOf(thread.id))
      case "scratch":
        return scratch.ensure(thread)
      case "artifact":
        return Effect.succeed(join(artifacts.store.root, basename(path)))
    }
  }

  const refuseStrangers = (moved: ReadonlyArray<MovedThread>) =>
    Effect.gen(function* () {
      const ids = moved.flatMap(({ exported: { thread, worktree, folders } }) => [
        thread.id,
        ...(worktree === null ? [] : [worktree.worktree.id]),
        ...folders.filter(({ kind }) => kind === "artifact").map(({ path }) => basename(path)),
      ])
      if (ids.some((id) => !SAFE_ID.test(id)))
        return yield* new ThreadTransferError({ message: "The machine answered an unsafe thread id." })
      const here = yield* threads.list
      if (moved.some(({ exported }) => here.some(({ id }) => isNamesake(id, exported.thread.id))))
        return yield* new ThreadTransferError({ message: "This machine already has a thread with that id." })
      const mine = new Map((yield* artifacts.list).map((artifact) => [artifact.id, artifact.threadId]))
      for (const { exported } of moved)
        for (const { path } of exported.folders.filter(({ kind }) => kind === "artifact")) {
          const owner = mine.get(basename(path))
          if (owner !== undefined && owner !== exported.thread.id)
            return yield* new ThreadTransferError({ message: "This machine already has an artifact with that id." })
        }
    })

  const unpack = (target: string, tar: Uint8Array) =>
    Effect.gen(function* () {
      const incoming = `${target}.incoming`
      const entries = yield* Effect.try({
        try: () => decodeTar(tar),
        catch: (cause) => new ThreadTransferError({ message: `Cannot read the archive for ${target}: ${cause}` }),
      })
      if (entries.length === 0) return
      yield* Effect.promise(() => rm(incoming, { recursive: true, force: true }))
      const { path } = yield* writeTree(incoming, entries)
      yield* Effect.tryPromise(async () => {
        await rm(target, { recursive: true, force: true })
        await mkdir(dirname(target), { recursive: true })
        await rename(path, target)
        await rm(incoming, { recursive: true, force: true })
      })
    }).pipe(
      Effect.mapError((error) => new ThreadTransferError({ message: `Cannot store ${target}: ${error.message}` })),
    )

  const relocated = (texts: typeof Texts.Type, paths: ReadonlyArray<readonly [string, string]>) =>
    decodeTexts(
      paths.reduce(
        (text, [from, to]) => text.replaceAll(JSON.stringify(from).slice(1, -1), JSON.stringify(to).slice(1, -1)),
        JSON.stringify(texts),
      ),
    ).pipe(Effect.mapError((error) => new ThreadTransferError({ message: `Cannot read a message: ${error}` })))

  const requireOwnArtifacts = (moved: ReadonlyArray<MovedThread>) =>
    Effect.gen(function* () {
      const owners = new Map((yield* artifacts.list).map((artifact) => [artifact.id, artifact.threadId]))
      for (const { exported } of moved)
        for (const { path } of exported.folders.filter(({ kind }) => kind === "artifact"))
          if (owners.get(basename(path)) !== exported.thread.id)
            return yield* new ThreadTransferError({ message: `Artifact ${basename(path)} is not the thread's own.` })
    })

  const importThreads: (typeof ThreadTransfer.Service)["import"] = (projectId, moved, alongside) =>
    Effect.gen(function* () {
      yield* refuseStrangers(moved)
      const stored: Array<string> = []
      return yield* Effect.gen(function* () {
        const paths = yield* Effect.forEach(
          moved.flatMap(({ exported: { thread }, folders }) => folders.map((each) => ({ ...each, thread }))),
          ({ thread, folder, tar }) =>
            Effect.gen(function* () {
              const target = yield* localFolder(thread, folder)
              stored.push(target)
              yield* unpack(target, tar)
              return [folder.path, target] as const
            }),
        )
        const ready = yield* Effect.forEach(parentsFirst(moved), ({ exported }) =>
          Effect.gen(function* () {
            const head = exported.worktree?.head ?? null
            const { queue, scheduled } = exported.thread
            if (head !== null && !(yield* worktrees.fetchCommit(projectId, head)))
              return yield* new ThreadTransferError({
                message: `Could not fetch the thread's last commit ${head.slice(0, 8)} from origin.`,
              })
            return {
              exported,
              ...(yield* relocated({ messages: exported.messages, queue, scheduled }, paths)),
            }
          }),
        )
        yield* requireOwnArtifacts(moved)
        const adoptedWorktrees = new Set<string>()
        return yield* Effect.forEach(
          ready,
          ({ exported: { thread, worktree, pullRequests: links }, messages, queue, scheduled }) =>
            Effect.gen(function* () {
              const head = worktree?.head ?? null
              if (worktree !== null && head !== null && !adoptedWorktrees.has(worktree.worktree.id)) {
                adoptedWorktrees.add(worktree.worktree.id)
                yield* worktrees.adoptRemoved({ ...worktree.worktree, projectId }, head)
              }
              const adopted = yield* threads.adopt({
                ...thread,
                projectId,
                worktreeId: head === null ? null : (worktree?.worktree.id ?? null),
                queue,
                scheduled,
              })
              yield* insertMessages(thread.id, messages)
              yield* pullRequests.adopt(thread.id, links)
              return adopted
            }),
        ).pipe(
          Effect.tap(() => alongside),
          sql.withTransaction,
        )
      }).pipe(
        Effect.onError(() =>
          Effect.promise(() => Promise.all(stored.map((path) => rm(path, { recursive: true, force: true })))),
        ),
      )
    }).pipe(Effect.mapError(({ message }) => new ThreadTransferError({ message })))

  const insertMessages = (threadId: string, list: ThreadExport["messages"]) =>
    Effect.forEach(
      list,
      (message) => messages.insert({ ...message, threadId, completedAt: message.completedAt ?? message.createdAt }),
      {
        discard: true,
      },
    )

  return ThreadTransfer.of({ exportAll, import: importThreads })
})

export const layer = Layer.effect(ThreadTransfer, make)

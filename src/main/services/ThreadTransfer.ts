import { existsSync } from "node:fs"
import { mkdir, rename, rm } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { Context, Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { Message, type Thread, type ThreadExport } from "../../shared/domain.ts"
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
    readonly export: (threadId: string) => Effect.Effect<ThreadExport, PersistenceError | NotFoundError>
    readonly import: (
      projectId: string,
      moved: ReadonlyArray<MovedThread>,
      alongside: Effect.Effect<void, PersistenceError>,
    ) => Effect.Effect<ReadonlyArray<Thread>, ThreadTransferError>
  }
>()("hinacode/ThreadTransfer") {}

const SAFE_ID = /^[\w-]+$/

const decodeMessages = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Message)))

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

  const exportThread = (threadId: string) =>
    Effect.gen(function* () {
      const thread = yield* threads.get(threadId)
      const worktree = thread.worktreeId === null ? null : yield* worktrees.get(thread.worktreeId)
      const own = (yield* artifacts.list).filter((artifact) => artifact.threadId === threadId)
      return {
        thread,
        messages: yield* messages.list(threadId),
        pullRequests: yield* pullRequests.list(threadId),
        worktree: worktree === null ? null : { worktree, head: yield* worktrees.headOf(worktree.id) },
        folders: [
          { kind: "attachments" as const, path: attachments.folderOf(threadId) },
          { kind: "scratch" as const, path: yield* scratch.ensure(thread) },
          ...own.map(({ id }) => ({ kind: "artifact" as const, path: join(artifacts.store.root, id) })),
        ].filter(({ path }) => existsSync(path)),
      }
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
      const here = new Set((yield* threads.list).map(({ id }) => id))
      if (moved.some(({ exported }) => here.has(exported.thread.id)))
        return yield* new ThreadTransferError({ message: "This machine already has a thread with that id." })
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

  const relocated = (list: ThreadExport["messages"], paths: ReadonlyArray<readonly [string, string]>) =>
    paths.length === 0
      ? Effect.succeed(list)
      : decodeMessages(
          paths.reduce(
            (text, [from, to]) => text.replaceAll(JSON.stringify(from).slice(1, -1), JSON.stringify(to).slice(1, -1)),
            JSON.stringify(list),
          ),
        ).pipe(Effect.mapError((error) => new ThreadTransferError({ message: `Cannot read a message: ${error}` })))

  const importThreads = (
    projectId: string,
    moved: ReadonlyArray<MovedThread>,
    alongside: Effect.Effect<void, PersistenceError>,
  ) =>
    Effect.gen(function* () {
      yield* refuseStrangers(moved)
      const ready = yield* Effect.forEach(parentsFirst(moved), ({ exported, folders }) =>
        Effect.gen(function* () {
          const paths = yield* Effect.forEach(folders, ({ folder, tar }) =>
            Effect.gen(function* () {
              const target = yield* localFolder(exported.thread, folder)
              if (folder.kind !== "artifact" || !existsSync(target)) yield* unpack(target, tar)
              return [folder.path, target] as const
            }),
          )
          const head = exported.worktree?.head ?? null
          return {
            exported,
            messages: yield* relocated(exported.messages, paths),
            hasHead: head !== null && (yield* worktrees.fetchCommit(projectId, head)),
          }
        }),
      )
      return yield* Effect.forEach(
        ready,
        ({ exported: { thread, worktree, pullRequests: links }, messages, hasHead }) =>
          Effect.gen(function* () {
            if (hasHead && worktree !== null && worktree.head !== null)
              yield* worktrees.adoptRemoved({ ...worktree.worktree, projectId }, worktree.head)
            const adopted = yield* threads.adopt({
              ...thread,
              projectId,
              worktreeId: hasHead ? (worktree?.worktree.id ?? null) : null,
            })
            yield* insertMessages(messages)
            yield* pullRequests.adopt(links)
            return adopted
          }),
      ).pipe(
        Effect.tap(() => alongside),
        sql.withTransaction,
      )
    }).pipe(Effect.mapError(({ message }) => new ThreadTransferError({ message })))

  const insertMessages = (list: ThreadExport["messages"]) =>
    Effect.forEach(
      list,
      (message) => messages.insert({ ...message, completedAt: message.completedAt ?? message.createdAt }),
      {
        discard: true,
      },
    )

  return ThreadTransfer.of({ export: exportThread, import: importThreads })
})

export const layer = Layer.effect(ThreadTransfer, make)

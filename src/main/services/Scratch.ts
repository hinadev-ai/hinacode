import { createHash, randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import { join, relative, sep } from "node:path"
import { Context, Effect, FileSystem, Layer } from "effect"
import type { Thread } from "../../shared/domain.ts"
import { isInside } from "../security.ts"
import { type PersistenceError, persistence } from "./errors.ts"
import { slugifyBranch } from "./branchName.ts"
import { launcherFiles, launcherName, type SecretEndpoint } from "./secretCommand/launcher.ts"
import { Secrets, threadSecretPrefix } from "./Secrets.ts"

const MAX_SLUG_LENGTH = 40
const SECRETS_FOLDER = "secrets"
const SECRET_COMMAND_FOLDER = ".hinacode"
const PRIVATE_FOLDERS: ReadonlyArray<string | undefined> = [SECRETS_FOLDER, SECRET_COMMAND_FOLDER]
const THREAD_ID_SUFFIX = /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/
const REMOVING_SUFFIX = ".removing"
const TMP_ROOT_HASH_LENGTH = 6
const TMP_ID_LENGTH = 8

// FIXME: Electron's fs reads `.asar` files as folders, so a recursive delete of a checkout with Electron installed fails
const fsWithoutAsar = (process.getBuiltinModule("original-fs") ??
  process.getBuiltinModule("node:fs")) as typeof import("node:fs")

const deleteTree = (path: string) =>
  Effect.tryPromise(() => fsWithoutAsar.promises.rm(path, { recursive: true, force: true }))

const timestamp = (iso: string) => new Date(iso).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")

export const scratchRootOf = (userData: string) => join(userData, "scratch")

export const tmpRootOf = (scratchRoot: string) =>
  join(tmpdir(), `hc-${createHash("sha256").update(scratchRoot).digest("hex").slice(0, TMP_ROOT_HASH_LENGTH)}`)

export const isShareableScratchFile = (root: string, path: string) =>
  isInside(root, path) && !PRIVATE_FOLDERS.includes(relative(root, path).split(sep)[1])

type FolderOwner = Pick<Thread, "id" | "title" | "createdAt">

const slug = (title: string) =>
  slugifyBranch(title)
    .replaceAll("/", "-")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/[-.]+$/, "") || "thread"

export class Scratch extends Context.Service<
  Scratch,
  {
    readonly ensure: (thread: FolderOwner) => Effect.Effect<string, PersistenceError>
    readonly ensureTmp: (threadId: string) => Effect.Effect<string | null>
    readonly secretCommand: (thread: FolderOwner) => Effect.Effect<string, PersistenceError>
    readonly writeSecretCommand: (
      thread: FolderOwner,
      endpoint: SecretEndpoint,
    ) => Effect.Effect<void, PersistenceError>
    readonly removeSecretCommand: (threadId: string) => Effect.Effect<void>
    readonly unreadableBy: (threadId: string) => Effect.Effect<ReadonlyArray<string>>
    readonly folder: (threadId: string) => Effect.Effect<{ readonly root: string; readonly path: string } | null>
    readonly remove: (threadId: string) => Effect.Effect<void, PersistenceError>
    readonly removeTmp: (threadId: string) => Effect.Effect<void>
  }
>()("hinacode/Scratch") {}

export const layer = (
  root: string,
  {
    tmpRoot = tmpRootOf(root),
    deleteFolder = deleteTree,
    privatePaths = [],
  }: {
    readonly tmpRoot?: string
    readonly deleteFolder?: (path: string) => Effect.Effect<void, unknown>
    readonly privatePaths?: ReadonlyArray<string>
  } = {},
) =>
  Layer.effect(
    Scratch,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const secrets = yield* Secrets

      const namesIn = (folder: string) =>
        fs.exists(folder).pipe(Effect.flatMap((exists) => (exists ? fs.readDirectory(folder) : Effect.succeed([]))))
      const names = namesIn(root)

      const find = (threadId: string) =>
        names.pipe(Effect.map((all) => all.find((name) => name.endsWith(`-${threadId}`))))

      const folder = (threadId: string) =>
        find(threadId).pipe(
          Effect.flatMap((name) =>
            name === undefined
              ? Effect.succeed(null)
              : Effect.map(fs.realPath(root), (realRoot) => ({ root: realRoot, path: join(realRoot, name) })),
          ),
          Effect.orElseSucceed(() => null),
        )

      const findSync = (threadId: string) => {
        // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- sync scratch dir lookup during atomic secret launcher creation
        if (!fsWithoutAsar.existsSync(root)) return undefined
        // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- sync scratch dir lookup during atomic secret launcher creation
        const name = fsWithoutAsar.readdirSync(root).find((entry) => entry.endsWith(`-${threadId}`))
        return name === undefined ? undefined : join(root, name)
      }

      const newFolder = (thread: FolderOwner) =>
        join(root, `${timestamp(thread.createdAt)}-${slug(thread.title)}-${thread.id}`)

      const tmpFolder = (threadId: string) => join(tmpRoot, threadId.slice(0, TMP_ID_LENGTH))

      const ownsTmpRoot = Effect.gen(function* () {
        yield* fs.makeDirectory(tmpRoot, { recursive: true, mode: 0o700 })
        const stats = yield* Effect.tryPromise(() => fsWithoutAsar.promises.lstat(tmpRoot))
        if (!stats.isDirectory()) return false
        return process.platform === "win32" || (stats.uid === process.getuid?.() && (stats.mode & 0o022) === 0)
      }).pipe(Effect.orElseSucceed(() => false))

      const deleteInBackground = (path: string) =>
        Effect.forkDetach(
          deleteFolder(path).pipe(
            Effect.catchCause((cause) => Effect.logWarning("scratch folder deletion failed", path, cause)),
          ),
        )

      const moveAsideAndDelete = (path: string) =>
        Effect.gen(function* () {
          if (!(yield* fs.exists(path))) return
          const removing = `${path}-${randomUUID()}${REMOVING_SUFFIX}`
          yield* fs.rename(path, removing)
          yield* deleteInBackground(removing)
        })

      const deleteLeftovers = (folder: string) =>
        namesIn(folder).pipe(
          Effect.flatMap((all) =>
            Effect.forEach(
              all.filter((name) => name.endsWith(REMOVING_SUFFIX)),
              (name) => deleteInBackground(join(folder, name)),
              { discard: true },
            ),
          ),
          Effect.ignore,
        )

      const threadFolders = names.pipe(Effect.map((all) => all.filter((name) => !name.endsWith(REMOVING_SUFFIX))))

      const adoptSecretsIn = (folder: string) =>
        Effect.gen(function* () {
          const threadId = THREAD_ID_SUFFIX.exec(folder)?.[1]
          const secretsFolder = join(root, folder, SECRETS_FOLDER)
          if (threadId === undefined || !(yield* fs.exists(secretsFolder))) return
          for (const name of yield* fs.readDirectory(secretsFolder)) {
            const key = `${threadSecretPrefix(threadId)}${name}`
            if (yield* secrets.has(key)) continue
            yield* secrets.set(key, yield* fs.readFileString(join(secretsFolder, name)))
          }
        })

      const deleteSecretsIn = (folder: string) =>
        adoptSecretsIn(folder).pipe(
          Effect.andThen(fs.remove(join(root, folder, SECRETS_FOLDER), { recursive: true, force: true })),
          Effect.catchCause((cause) => Effect.logWarning("thread secrets removal failed", folder, cause)),
        )

      yield* deleteLeftovers(root)
      if (yield* ownsTmpRoot) yield* deleteLeftovers(tmpRoot)
      yield* threadFolders.pipe(
        Effect.flatMap((all) => Effect.forEach(all, deleteSecretsIn, { discard: true, concurrency: 16 })),
        Effect.ignore,
      )

      const ensure = (thread: FolderOwner) =>
        Effect.gen(function* () {
          const existing = yield* find(thread.id)
          if (existing !== undefined) return join(root, existing)
          const folder = newFolder(thread)
          yield* fs.makeDirectory(folder, { recursive: true })
          return folder
        }).pipe(Effect.mapError(persistence("scratch.ensure")))

      const ensureTmp = (threadId: string) =>
        Effect.gen(function* () {
          if (!(yield* ownsTmpRoot)) {
            yield* Effect.logWarning(
              "thread tmp folder skipped: its root is not a private folder of this user",
              tmpRoot,
            )
            return null
          }
          const folder = tmpFolder(threadId)
          yield* fs.makeDirectory(folder, { recursive: true })
          return folder
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("thread tmp folder creation failed", tmpRoot, cause).pipe(Effect.as(null)),
          ),
        )

      const secretCommand = (thread: FolderOwner) =>
        Effect.map(ensure(thread), (folder) => join(folder, SECRET_COMMAND_FOLDER, launcherName))

      const writeSecretCommand = (thread: FolderOwner, endpoint: SecretEndpoint) =>
        Effect.try({
          try: () => {
            const folder = join(findSync(thread.id) ?? newFolder(thread), SECRET_COMMAND_FOLDER)
            // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- recreates tiny per-turn secret helper folder before agent spawn
            fsWithoutAsar.rmSync(folder, { recursive: true, force: true })
            // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- recreates tiny per-turn secret helper folder before agent spawn
            fsWithoutAsar.mkdirSync(folder, { recursive: true, mode: 0o700 })
            for (const { name, content, mode } of launcherFiles(endpoint))
              // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- writes tiny per-turn secret helper files before agent spawn
              fsWithoutAsar.writeFileSync(join(folder, name), content, { mode })
          },
          catch: persistence("scratch.writeSecretCommand"),
        })

      const removeTmp = (threadId: string) =>
        Effect.gen(function* () {
          if (yield* ownsTmpRoot) yield* moveAsideAndDelete(tmpFolder(threadId))
        }).pipe(Effect.catchCause((cause) => Effect.logWarning("thread tmp folder removal failed", tmpRoot, cause)))

      const remove = (threadId: string) =>
        Effect.gen(function* () {
          const name = yield* find(threadId)
          if (name !== undefined) yield* moveAsideAndDelete(join(root, name))
          yield* removeTmp(threadId)
        }).pipe(Effect.mapError(persistence("scratch.remove")))

      const removeSecretCommand = (threadId: string) =>
        Effect.try(() => {
          const folder = findSync(threadId)
          if (folder !== undefined)
            // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- removes tiny per-turn secret helper folder on turn end
            fsWithoutAsar.rmSync(join(folder, SECRET_COMMAND_FOLDER), { recursive: true, force: true })
        }).pipe(Effect.catchCause((cause) => Effect.logWarning("secret command removal failed", threadId, cause)))

      const unreadableBy = (threadId: string) =>
        threadFolders.pipe(
          Effect.map((all) => [
            ...privatePaths,
            ...all.filter((name) => !name.endsWith(`-${threadId}`)).map((name) => join(root, name, "**")),
          ]),
          Effect.orElseSucceed(() => privatePaths),
        )

      return Scratch.of({
        ensure,
        ensureTmp,
        secretCommand,
        writeSecretCommand,
        removeSecretCommand,
        unreadableBy,
        folder,
        remove,
        removeTmp,
      })
    }),
  )

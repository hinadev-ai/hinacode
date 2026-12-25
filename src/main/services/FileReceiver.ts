import { createHash, type Hash, randomUUID } from "node:crypto"
import {
  type FileHandle,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  statfs,
} from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, relative, sep } from "node:path"
import { Context, Effect, Layer, Schedule, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { chatFolder } from "../../shared/domain.ts"
import {
  MAX_TRANSFER_FILE_BYTES,
  numberedName,
  type ReceiveBegin,
  type ReceiveChunk,
  type ReceiveEnd,
  safeFileName,
  TRANSFER_FOLDER,
} from "../../shared/fileTransfer.ts"
import { isInside } from "../security.ts"
import { type PersistenceError, persistence } from "./errors.ts"

export class FileReceiveError extends Schema.TaggedError<FileReceiveError>()("FileReceiveError", {
  message: Schema.String,
}) {}

export const DownloadsFolder = Context.Reference<() => string>("hinacode/DownloadsFolder", {
  defaultValue: () => () => join(homedir(), "Downloads"),
})

export class FileReceiver extends Context.Service<
  FileReceiver,
  {
    readonly begin: (input: ReceiveBegin) => Effect.Effect<{ readonly id: string }, FileReceiveError | PersistenceError>
    readonly chunk: (input: ReceiveChunk) => Effect.Effect<void, FileReceiveError>
    readonly end: (input: ReceiveEnd) => Effect.Effect<{ readonly path: string }, FileReceiveError>
    readonly cancel: (id: string) => Effect.Effect<void>
  }
>()("hinacode/FileReceiver") {}

interface Receiving {
  readonly name: string
  readonly size: number
  readonly folder: string
  readonly part: string
  readonly handle: FileHandle
  readonly hash: Hash
  received: number
  touchedAt: number
  written: Promise<void>
}

const IDLE_MS = 3 * 60_000
const ABANDONED_PART_MS = 24 * 60 * 60_000
const MAX_OPEN = 32
const PART_NAME = /^\.hinacode-[0-9a-f-]{36}\.part$/
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK", "EINVAL"])

const codeOf = (cause: unknown) => (cause as NodeJS.ErrnoException | undefined)?.code ?? ""

const describe = (cause: unknown): string => {
  switch (codeOf(cause)) {
    case "ENOSPC":
    case "EDQUOT":
      return "The disk is full on the receiving machine."
    case "EACCES":
    case "EPERM":
    case "EROFS":
      return "HinaCode may not write to that folder on the receiving machine."
    default:
      return cause instanceof Error ? cause.message : String(cause)
  }
}

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => (cause instanceof FileReceiveError ? cause : new FileReceiveError({ message: describe(cause) })),
  })

const refuse = (message: string) => new FileReceiveError({ message })

const placeWithoutOverwriting = async (part: string, folder: string, name: string) => {
  for (let copy = 0; ; copy++) {
    const path = join(folder, numberedName(name, copy))
    try {
      await link(part, path)
      await rm(part, { force: true })
      return path
    } catch (cause) {
      if (codeOf(cause) === "EEXIST") continue
      if (!NO_HARD_LINKS.has(codeOf(cause))) throw cause
    }
    // FIXME: exFAT and some network drives have no hard links, so an empty file reserves the name for the rename
    try {
      await (await open(path, "wx", 0o644)).close()
    } catch (cause) {
      if (codeOf(cause) === "EEXIST") continue
      throw cause
    }
    try {
      await rename(part, path)
      return path
    } catch (cause) {
      await rm(path, { force: true })
      throw cause
    }
  }
}

const removeAbandonedParts = async (folder: string) => {
  for (const name of await readdir(folder)) {
    if (!PART_NAME.test(name)) continue
    const path = join(folder, name)
    const found = await lstat(path).catch(() => null)
    if (found !== null && Date.now() - found.mtimeMs > ABANDONED_PART_MS) await rm(path, { force: true })
  }
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const downloads = yield* DownloadsFolder
  const transfers = new Map<string, Receiving>()

  const knownRoots = Effect.gen(function* () {
    const plain = yield* sql<{ readonly path: string }>`
      SELECT root_path AS path FROM project WHERE kind = 'folder'
      UNION ALL
      SELECT path FROM worktree WHERE status != 'removed'
    `
    const chats = yield* sql<{ readonly root: string; readonly id: string }>`
      SELECT project.root_path AS root, thread.id AS id
      FROM thread JOIN project ON project.id = thread.project_id
      WHERE project.kind = 'chats' AND thread.status != 'archived'
    `
    return [...plain.map(({ path }) => path), ...chats.map(({ root, id }) => chatFolder(root, id))]
  }).pipe(Effect.mapError(persistence("files.receive")))

  const defaultFolder = attempt(async () => {
    const folder = join(downloads(), TRANSFER_FOLDER)
    await mkdir(folder, { recursive: true })
    return realpath(folder)
  })

  const namedFolder = (folder: string) =>
    Effect.gen(function* () {
      if (!isAbsolute(folder)) return yield* refuse(`The destination folder must be an absolute path: ${folder}`)
      const target = yield* attempt(async () => {
        const real = await realpath(folder).catch(() => null)
        return real !== null && (await stat(real)).isDirectory() ? real : null
      })
      if (target === null) return yield* refuse(`${folder} is not a folder on the receiving machine.`)
      const roots = yield* Effect.forEach(yield* knownRoots, (root) =>
        Effect.promise(() => realpath(root).catch(() => null)),
      )
      const root = roots.find((candidate) => candidate !== null && isInside(candidate, target))
      if (root == null) {
        return yield* refuse(`${folder} is not inside a project or thread workspace on the receiving machine.`)
      }
      if (
        relative(root, target)
          .split(sep)
          .some((part) => part.toLowerCase() === ".git")
      ) {
        return yield* refuse("Files cannot be sent into a .git folder.")
      }
      return target
    })

  const drop = async (id: string) => {
    const receiving = transfers.get(id)
    if (receiving === undefined) return
    transfers.delete(id)
    await receiving.written.catch(() => undefined)
    await receiving.handle.close().catch(() => undefined)
    await rm(receiving.part, { force: true }).catch(() => undefined)
  }

  const find = (id: string) => {
    const receiving = transfers.get(id)
    if (receiving === undefined) throw refuse("The receiving machine no longer has this transfer. Send the file again.")
    receiving.touchedAt = Date.now()
    return receiving
  }

  const begin = ({ name, size, folder: asked }: ReceiveBegin) =>
    Effect.gen(function* () {
      if (size > MAX_TRANSFER_FILE_BYTES) {
        return yield* refuse(`Files can be at most ${MAX_TRANSFER_FILE_BYTES / 1024 ** 3} GB.`)
      }
      if (transfers.size >= MAX_OPEN) return yield* refuse("The receiving machine is busy with other transfers.")
      const folder = yield* asked === undefined ? defaultFolder : namedFolder(asked)
      return yield* attempt(async () => {
        const { bavail, bsize } = await statfs(folder)
        if (bavail * bsize < size) throw refuse("There is not enough free disk space on the receiving machine.")
        await removeAbandonedParts(folder)
        const id = randomUUID()
        const part = join(folder, `.hinacode-${id}.part`)
        const handle = await open(part, "wx", 0o644)
        transfers.set(id, {
          name: safeFileName(name),
          size,
          folder,
          part,
          handle,
          hash: createHash("sha256"),
          received: 0,
          touchedAt: Date.now(),
          written: Promise.resolve(),
        })
        return { id }
      })
    })

  const chunk = ({ id, offset, data }: ReceiveChunk) =>
    attempt(async () => {
      const receiving = find(id)
      const bytes = Buffer.from(data, "base64")
      const isRepeat = offset + bytes.length <= receiving.received
      if (!isRepeat) {
        if (offset !== receiving.received || offset + bytes.length > receiving.size) {
          await drop(id)
          throw refuse("The file arrived out of order or longer than announced. Send it again.")
        }
        receiving.received += bytes.length
        receiving.hash.update(bytes)
        receiving.written = receiving.written.then(async () => {
          let done = 0
          while (done < bytes.length) {
            done += (await receiving.handle.write(bytes, done, bytes.length - done, offset + done)).bytesWritten
          }
        })
      }
      try {
        await receiving.written
      } catch (cause) {
        await drop(id)
        throw cause
      }
    })

  const end = ({ id, sha256 }: ReceiveEnd) =>
    attempt(async () => {
      const receiving = find(id)
      try {
        await receiving.written
        if (receiving.received !== receiving.size) {
          throw refuse(`Only ${receiving.received} of ${receiving.size} bytes arrived. Send the file again.`)
        }
        if (receiving.hash.digest("hex") !== sha256) {
          throw refuse("The file changed on the way or while it was read. Send it again.")
        }
        await receiving.handle.sync()
        await receiving.handle.close()
        if ((await realpath(dirname(receiving.part))) !== receiving.folder) {
          throw refuse("The destination folder moved during the transfer. Send the file again.")
        }
        return { path: await placeWithoutOverwriting(receiving.part, receiving.folder, receiving.name) }
      } finally {
        await drop(id)
      }
    })

  const dropIdle = Effect.promise(async () => {
    for (const [id, { touchedAt }] of transfers) if (Date.now() - touchedAt > IDLE_MS) await drop(id)
  })
  yield* Effect.forkScoped(dropIdle.pipe(Effect.repeat(Schedule.spaced("30 seconds"))))
  yield* Effect.addFinalizer(() => Effect.promise(() => Promise.all([...transfers.keys()].map(drop))))

  return FileReceiver.of({ begin, chunk, end, cancel: (id) => Effect.promise(() => drop(id)) })
})

export const layer = Layer.effect(FileReceiver, make)

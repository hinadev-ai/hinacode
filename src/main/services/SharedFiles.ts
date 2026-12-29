import { randomUUID } from "node:crypto"
import { type FileHandle, mkdir, open, realpath, rm, stat } from "node:fs/promises"
import { basename, dirname, isAbsolute, join } from "node:path"
import { Context, Effect, Layer, Schema } from "effect"
import { outputText, type SharedFile, sharedFileIn, tooLargeToShare } from "../../shared/agent.ts"
import { MAX_SHARED_FILE_BYTES, safeFileName, SHARED_FILE_LIMIT } from "../../shared/fileTransfer.ts"
import { openChecked } from "../diskResponse.ts"
import { isInside } from "../security.ts"
import { Attachments } from "./Attachments.ts"

const COPY_PREFIX = "shared-"
const COPY_BYTES = 1024 * 1024
export const SHARED_CHUNK_BYTES = 1024 * 1024

export class SharedFileError extends Schema.TaggedError<SharedFileError>()("SharedFileError", {
  message: Schema.String,
}) {}

export class SharedFileGoneError extends Schema.TaggedError<SharedFileGoneError>()("SharedFileGoneError", {}) {
  override get message(): string {
    return "The shared file is no longer on the machine that shared it."
  }
}

export class SharedFiles extends Context.Service<
  SharedFiles,
  {
    readonly share: (
      threadId: string,
      path: string,
      mayRead: (realPath: string) => Promise<boolean>,
    ) => Effect.Effect<SharedFile, SharedFileError>
    readonly find: (output: unknown) => Effect.Effect<{ readonly name: string; readonly bytes: number } | null>
    readonly readChunk: (
      output: unknown,
      offset: number,
    ) => Effect.Effect<{ readonly data: string; readonly size: number }, SharedFileGoneError>
  }
>()("hinacode/SharedFiles") {}

const refuse = (message: string) => new SharedFileError({ message })

const openToShare = async (path: string, mayRead: (realPath: string) => Promise<boolean>) => {
  if (!isAbsolute(path)) throw refuse(`${path} is not an absolute path.`)
  const real = await realpath(path).catch(() => null)
  const found = real === null ? null : await stat(real).catch(() => null)
  if (real === null || found === null) throw refuse(`${path} does not exist or cannot be read.`)
  if (found.isDirectory()) throw refuse(`${path} is a folder. Archive it first, then share the archive.`)
  if (!found.isFile()) throw refuse(`${path} is not a regular file.`)
  if (!(await mayRead(real))) throw refuse(`${path} is private to HinaCode or to another thread and cannot be shared.`)
  const file = await openChecked(real)
  if (file === null) throw refuse(`${path} cannot be read.`)
  return file
}

const copyWhole = async (source: FileHandle, target: string, size: number, signal: AbortSignal) => {
  const copy = await open(target, "wx", 0o600)
  try {
    const buffer = Buffer.allocUnsafe(Math.min(COPY_BYTES, size))
    for (let offset = 0; offset < size;) {
      signal.throwIfAborted()
      const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, size - offset), offset)
      if (bytesRead === 0) throw refuse("The file got shorter while it was being copied. Share it again.")
      await copy.writeFile(buffer.subarray(0, bytesRead))
      offset += bytesRead
    }
  } finally {
    await copy.close()
  }
}

export const layer = Layer.effect(
  SharedFiles,
  Effect.gen(function* () {
    const attachments = yield* Attachments

    const share = (threadId: string, path: string, mayRead: (realPath: string) => Promise<boolean>) =>
      Effect.tryPromise({
        try: async (signal): Promise<SharedFile> => {
          const source = await openToShare(path, mayRead)
          try {
            const { size } = await source.stat()
            if (size > MAX_SHARED_FILE_BYTES)
              throw refuse(
                `${tooLargeToShare(path, SHARED_FILE_LIMIT)} Nothing was shared. Tell the user, and say where the file is.`,
              )
            const name = safeFileName(basename(path))
            const folder = attachments.folderOf(threadId)
            await mkdir(folder, { recursive: true })
            const target = join(folder, `${COPY_PREFIX}${randomUUID()}-${name}`)
            try {
              await copyWhole(source, target, size, signal)
            } catch (cause) {
              await rm(target, { force: true })
              throw cause
            }
            return { name, bytes: size, path: target }
          } finally {
            await source.close()
          }
        },
        catch: (cause) =>
          cause instanceof SharedFileError
            ? cause
            : refuse(`HinaCode could not copy ${path}: ${cause instanceof Error ? cause.message : String(cause)}`),
      })

    const openCopy = async (output: unknown) => {
      const file = sharedFileIn(outputText(output))
      if (file === null) return null
      const root = await realpath(dirname(attachments.folderOf("thread"))).catch(() => null)
      const real = await realpath(file.path).catch(() => null)
      if (root === null || real === null || !isInside(root, real) || !basename(real).startsWith(COPY_PREFIX))
        return null
      const handle = await openChecked(real)
      if (handle === null) return null
      if ((await handle.stat()).size === file.bytes) return { name: file.name, handle }
      await handle.close()
      return null
    }

    const find = (output: unknown) =>
      Effect.promise(async () => {
        const copy = await openCopy(output)
        if (copy === null) return null
        try {
          return { name: copy.name, bytes: (await copy.handle.stat()).size }
        } finally {
          await copy.handle.close()
        }
      })

    const readChunk = (output: unknown, offset: number) =>
      Effect.tryPromise({
        try: async () => {
          const copy = await openCopy(output)
          if (copy === null) throw new SharedFileGoneError()
          try {
            const { size } = await copy.handle.stat()
            const buffer = Buffer.alloc(Math.max(0, Math.min(SHARED_CHUNK_BYTES, size - offset)))
            const { bytesRead } = await copy.handle.read(buffer, 0, buffer.length, offset)
            return { data: buffer.toString("base64", 0, bytesRead), size }
          } finally {
            await copy.handle.close()
          }
        },
        catch: () => new SharedFileGoneError(),
      })

    return SharedFiles.of({ share, find, readChunk })
  }),
)

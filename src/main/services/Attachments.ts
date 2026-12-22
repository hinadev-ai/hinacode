import { randomUUID } from "node:crypto"
import { copyFile, mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from "node:fs/promises"
import { basename, dirname, extname, join, sep } from "node:path"
import { Context, Effect, Layer, Schema, Semaphore } from "effect"
import { SqlClient } from "effect/sql"
import type { Attachment } from "../../shared/domain.ts"
import { isInside } from "../security.ts"
import { isShareableScratchFile } from "./Scratch.ts"

const MAX_BYTES = 20 * 1024 * 1024

const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
}

export type AttachmentSource = { readonly path: string } | { readonly dataUrl: string; readonly name: string }

class AttachmentTooLargeError extends Schema.TaggedError<AttachmentTooLargeError>()("AttachmentTooLargeError", {
  name: Schema.String,
  bytes: Schema.Number,
}) {
  override get message(): string {
    return `${this.name} is ${(this.bytes / 1024 / 1024).toFixed(1)} MB; attachments are limited to ${MAX_BYTES / 1024 / 1024} MB`
  }
}

export class AttachmentError extends Schema.TaggedError<AttachmentError>()("AttachmentError", {
  message: Schema.String,
}) {}

const safeName = (name: string) =>
  basename(name)
    .replace(/[^\w.-]+/g, "_")
    .slice(-100) || "file"

export const extensionForMime = (mime: string) =>
  Object.entries(MIME_BY_EXTENSION).find(([, known]) => known === mime)?.[0] ?? ""

const mimeOf = (name: string) => MIME_BY_EXTENSION[extname(name).toLowerCase()] ?? "application/octet-stream"

export const decodeDataUrl = (dataUrl: string) => {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl)
  if (match === null) return undefined
  return { mime: match[1]!, data: Buffer.from(match[2]!, "base64") }
}

const failure = (message: string) => (cause: unknown) =>
  new AttachmentError({ message: `${message}: ${cause instanceof Error ? cause.message : String(cause)}` })

export class Attachments extends Context.Service<
  Attachments,
  {
    readonly stage: (
      threadId: string,
      source: AttachmentSource,
    ) => Effect.Effect<Attachment, AttachmentError | AttachmentTooLargeError>
    readonly read: (path: string) => Effect.Effect<{ readonly dataUrl: string }, AttachmentError>
    readonly copyInto: (
      threadId: string,
      attachment: Attachment,
    ) => Effect.Effect<Attachment, AttachmentError | AttachmentTooLargeError>
    readonly folderOf: (threadId: string) => string
    readonly prune: Effect.Effect<void, AttachmentError>
  }
>()("hinacode/Attachments") {}

const folderOf = (root: string) => (threadId: string) => join(root, safeName(threadId))

const stage = (root: string) => (threadId: string, source: AttachmentSource) =>
  Effect.gen(function* () {
    const id = randomUUID()
    const dir = folderOf(root)(threadId)
    yield* Effect.tryPromise({
      try: () => mkdir(dir, { recursive: true }),
      catch: failure("Cannot create attachments dir"),
    })

    if ("path" in source) {
      const name = basename(source.path)
      const { size } = yield* Effect.tryPromise({ try: () => stat(source.path), catch: failure(`Cannot read ${name}`) })
      if (size > MAX_BYTES) return yield* new AttachmentTooLargeError({ name, bytes: size })
      const path = join(dir, `${id}-${safeName(name)}`)
      yield* Effect.tryPromise({ try: () => copyFile(source.path, path), catch: failure(`Cannot copy ${name}`) })
      return attachment(id, name, path, mimeOf(name), size)
    }

    const decoded = decodeDataUrl(source.dataUrl)
    if (decoded === undefined) return yield* new AttachmentError({ message: `${source.name} is not a base64 data URL` })
    if (decoded.data.byteLength > MAX_BYTES) {
      return yield* new AttachmentTooLargeError({ name: source.name, bytes: decoded.data.byteLength })
    }
    const path = join(dir, `${id}-${safeName(source.name)}`)
    yield* Effect.tryPromise({
      try: () => writeFile(path, decoded.data),
      catch: failure(`Cannot write ${source.name}`),
    })
    return attachment(id, source.name, path, decoded.mime, decoded.data.byteLength)
  })

export const inlineSource = (path: string) =>
  Effect.gen(function* () {
    const name = basename(path)
    const { size } = yield* Effect.tryPromise({ try: () => stat(path), catch: failure(`Cannot read ${name}`) })
    if (size > MAX_BYTES) return yield* new AttachmentTooLargeError({ name, bytes: size })
    const data = yield* Effect.tryPromise({ try: () => readFile(path), catch: failure(`Cannot read ${name}`) })
    return { dataUrl: `data:${mimeOf(name)};base64,${data.toString("base64")}`, name }
  })

const isImage = (path: string) => mimeOf(path).startsWith("image/")

const read = (root: string, scratchRoot: string | undefined) => (path: string) =>
  isInside(root, path) || (scratchRoot !== undefined && isImage(path) && isShareableScratchFile(scratchRoot, path))
    ? Effect.tryPromise({ try: () => readFile(path), catch: failure(`Cannot read ${basename(path)}`) }).pipe(
        Effect.map((data) => ({ dataUrl: `data:${mimeOf(path)};base64,${data.toString("base64")}` })),
      )
    : Effect.fail(new AttachmentError({ message: `${path} is not a staged attachment` }))

const attachment = (id: string, name: string, path: string, mime: string, bytes: number): Attachment => ({
  id,
  name,
  path,
  mime,
  kind: mime.startsWith("image/") ? "image" : "file",
  bytes,
})

const errorCode = (cause: unknown) => (cause as NodeJS.ErrnoException).code

const namesIn = (folder: string, kind: "files" | "folders") =>
  Effect.tryPromise({ try: () => readdir(folder, { withFileTypes: true }), catch: (cause) => cause }).pipe(
    Effect.catchIf(
      (cause) => errorCode(cause) === "ENOENT",
      () => Effect.succeed([]),
    ),
    Effect.mapError(failure(`Cannot list ${folder}`)),
    Effect.map((entries) =>
      entries.filter((entry) => (kind === "files" ? entry.isFile() : entry.isDirectory())).map((entry) => entry.name),
    ),
  )

const filesIn = (folder: string) =>
  Effect.map(namesIn(folder, "files"), (names) => names.map((name) => join(folder, name)))

const asJsonText = (text: string) => JSON.stringify(text).slice(1, -1)

const mentions = (text: string, path: string) => text.includes(path) || text.includes(asJsonText(path))

const ARTIFACT_TEXT_EXTENSIONS = new Set([".json", ".md", ".html", ".excalidraw", ".svg", ".txt", ".js", ".css"])

const artifactTextsMentioning = (artifactsRoot: string | undefined, folders: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (artifactsRoot === undefined) return []
    const exists = yield* Effect.tryPromise({ try: () => stat(artifactsRoot), catch: (cause) => cause }).pipe(
      Effect.as(true),
      Effect.catchIf(
        (cause) => errorCode(cause) === "ENOENT",
        () => Effect.succeed(false),
      ),
      Effect.mapError(failure(`Cannot read ${artifactsRoot}`)),
    )
    if (!exists) return []
    const entries = yield* Effect.tryPromise({
      try: () => readdir(artifactsRoot, { recursive: true, withFileTypes: true }),
      catch: failure(`Cannot list ${artifactsRoot}`),
    })
    const files = entries
      .filter((entry) => entry.isFile() && ARTIFACT_TEXT_EXTENSIONS.has(extname(entry.name)))
      .map((entry) => join(entry.parentPath, entry.name))
    const texts = yield* Effect.forEach(
      files,
      (file) =>
        Effect.tryPromise({ try: () => readFile(file, "utf8"), catch: (cause) => cause }).pipe(
          Effect.map((text) => (folders.some((folder) => mentions(text, folder)) ? [text] : [])),
          Effect.catchIf(
            (cause) => errorCode(cause) === "ENOENT",
            () => Effect.succeed([]),
          ),
          Effect.mapError(failure(`Cannot read ${file}`)),
        ),
      { concurrency: 4 },
    )
    return texts.flat()
  })

const removeIfEmpty = (folder: string) =>
  Effect.tryPromise({ try: () => rmdir(folder), catch: (cause) => cause }).pipe(
    Effect.catchIf(
      (cause) => errorCode(cause) === "ENOTEMPTY" || errorCode(cause) === "ENOENT",
      () => Effect.void,
    ),
    Effect.mapError(failure(`Cannot remove ${folder}`)),
  )

export const layer = (
  root: string,
  { artifactsRoot, scratchRoot }: { readonly artifactsRoot?: string; readonly scratchRoot?: string } = {},
) =>
  Layer.effect(
    Attachments,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient

      const rootPrefix = root + sep
      const rootAsJson = asJsonText(rootPrefix)
      const textsMentioningRoot = sql<{ readonly text: string }>`
        SELECT parts AS text FROM message WHERE instr(parts, ${rootAsJson}) > 0 OR instr(parts, ${rootPrefix}) > 0
        UNION ALL SELECT part FROM message_part WHERE instr(part, ${rootAsJson}) > 0 OR instr(part, ${rootPrefix}) > 0
        UNION ALL SELECT queue FROM thread WHERE instr(queue, ${rootAsJson}) > 0 OR instr(queue, ${rootPrefix}) > 0
        UNION ALL SELECT scheduled FROM thread
          WHERE instr(scheduled, ${rootAsJson}) > 0 OR instr(scheduled, ${rootPrefix}) > 0
        UNION ALL SELECT prompt FROM routine WHERE instr(prompt, ${rootAsJson}) > 0 OR instr(prompt, ${rootPrefix}) > 0
      `.pipe(
        Effect.map((rows) => rows.map((row) => row.text)),
        Effect.mapError(failure("Cannot look up attachment references")),
      )

      const deleteFile = (path: string) =>
        Effect.tryPromise({ try: () => rm(path, { force: true }), catch: failure(`Cannot delete ${path}`) })

      const pruneOnce = Effect.gen(function* () {
        const folders = yield* namesIn(root, "folders")
        const threads = yield* sql<{ readonly id: string }>`SELECT id FROM thread`.pipe(
          Effect.mapError(failure("Cannot list threads")),
        )
        const live = new Set(threads.map((thread) => safeName(thread.id)))
        const orphans = folders.filter((folder) => !live.has(folder)).map((folder) => join(root, folder))
        const files = (yield* Effect.forEach(orphans, filesIn)).flat()
        if (files.length > 0) {
          const orphanPrefixes = orphans.map((folder) => folder + sep)
          const mentionsOrphan = (text: string) => orphanPrefixes.some((prefix) => mentions(text, prefix))
          const texts = [
            ...(yield* textsMentioningRoot).filter(mentionsOrphan),
            ...(yield* artifactTextsMentioning(artifactsRoot, orphanPrefixes)),
          ]
          const unreferenced = files.filter((path) => !texts.some((text) => mentions(text, path)))
          yield* Effect.forEach(unreferenced, deleteFile, { discard: true })
        }
        yield* Effect.forEach(orphans, removeIfEmpty, { discard: true })
      })

      const pruneLock = yield* Semaphore.make(1)
      const prune = Semaphore.withPermit(pruneLock, pruneOnce)

      yield* prune.pipe(
        Effect.catchCause((cause) => Effect.logWarning("attachment sweep failed", cause)),
        Effect.forkScoped,
      )

      const copyInto = (threadId: string, original: Attachment) =>
        dirname(original.path) === folderOf(root)(threadId)
          ? Effect.succeed(original)
          : Effect.map(stage(root)(threadId, { path: original.path }), ({ id, path, bytes }) => ({
              ...original,
              id,
              path,
              bytes,
            }))

      return Attachments.of({
        stage: stage(root),
        read: read(root, scratchRoot),
        copyInto,
        folderOf: folderOf(root),
        prune,
      })
    }),
  )

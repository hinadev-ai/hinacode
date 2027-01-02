import { fileBytes } from "@shared/outbox.ts"
import { Effect } from "effect"
import { Atom } from "effect/reactivity"
import { call, RpcError, useConnection } from "./connection"
import { copy } from "./copy"
import { errorText } from "./error-text"
import { CHUNK_BYTES, downloadChunks, type FileChunk, FileChangedError, HEAD_BYTES } from "./file-download"
import { basename } from "./file-kinds"
import { type FileKey, findFile, type LocalFile, openInAnotherApp, readText, startsLike, writeFile } from "./file-store"
import { familyOf } from "./remote"

export const ATTACHMENT_LIMIT_BYTES = 5 * 1024 * 1024

export type FileSource =
  | { readonly type: "project"; readonly server: string; readonly root: string; readonly path: string }
  | { readonly type: "attachment"; readonly server: string; readonly path: string; readonly name: string; readonly bytes: number }
  | {
      readonly type: "shared"
      readonly server: string
      readonly threadId: string
      readonly messageId: string
      readonly callId: string
      readonly name: string
      readonly bytes: number
    }

export type FileLoad =
  | { readonly status: "loading"; readonly received: number; readonly size: number | null }
  | { readonly status: "ready"; readonly file: LocalFile }
  | { readonly status: "offline" }
  | { readonly status: "failed"; readonly message: string }

type OnProgress = (received: number, size: number) => void

const keyOf = (source: FileSource): FileKey => {
  const { server } = source
  switch (source.type) {
    case "project":
      return { server, id: JSON.stringify([source.root, source.path]), name: basename(source.path) }
    case "attachment":
      return { server, id: source.path, name: source.name }
    case "shared":
      return { server, id: JSON.stringify([source.threadId, source.messageId, source.callId]), name: source.name }
  }
}

const wholeFile = (dataUrl: string): FileChunk => ({
  data: dataUrl.slice(dataUrl.indexOf(",") + 1),
  size: fileBytes(dataUrl),
})

async function loadProjectFile(source: Extract<FileSource, { type: "project" }>, onProgress: OnProgress, signal: AbortSignal) {
  const { server, root, path } = source
  const read = (offset: number, length: number) => call("fs.readChunk", { root, path, offset, length }, { server })
  const cached = findFile(keyOf(source))
  const probe = await read(0, cached === null ? CHUNK_BYTES : HEAD_BYTES).catch(async (cause: unknown) => {
    if (!(cause instanceof RpcError) || cause.tag !== "SchemaError") throw cause
    return wholeFile((await call("fs.preview", { root, path }, { server })).dataUrl)
  })
  if (cached !== null && cached.size === probe.size && (await startsLike(cached, probe.data))) return cached
  return save(source, read, probe, onProgress, signal)
}

async function loadAttachment(source: Extract<FileSource, { type: "attachment" }>, onProgress: OnProgress, signal: AbortSignal) {
  const { server, path, bytes } = source
  const cached = findFile(keyOf(source))
  if (cached?.size === bytes) return cached
  const whole = wholeFile((await call("attachments.read", { path }, { server })).dataUrl)
  return save(source, async () => whole, whole, onProgress, signal)
}

async function loadShared(source: Extract<FileSource, { type: "shared" }>, onProgress: OnProgress, signal: AbortSignal) {
  const { server, threadId, messageId, callId, bytes } = source
  const cached = findFile(keyOf(source))
  if (cached?.size === bytes) return cached
  const read = (offset: number) => call("sharedFiles.readChunk", { threadId, messageId, callId, offset }, { server })
  return save(source, read, await read(0), onProgress, signal)
}

function loadSource(source: FileSource, onProgress: OnProgress, signal: AbortSignal) {
  switch (source.type) {
    case "project":
      return loadProjectFile(source, onProgress, signal)
    case "attachment":
      return loadAttachment(source, onProgress, signal)
    case "shared":
      return loadShared(source, onProgress, signal)
  }
}

async function save(
  source: FileSource,
  read: (offset: number, length: number) => Promise<FileChunk>,
  first: FileChunk,
  onProgress: OnProgress,
  signal: AbortSignal,
) {
  if (signal.aborted) throw new Error("The download was cancelled")
  const writer = writeFile(keyOf(source), first.size)
  try {
    await downloadChunks({ read, first, write: writer.append, onProgress, signal })
    return writer.finish()
  } catch (cause) {
    writer.discard()
    throw cause
  }
}

const isConnected = (server: string) =>
  useConnection.getState().servers.some(({ id, status }) => id === server && status === "connected")

const lostConnection = (cause: unknown) =>
  cause instanceof RpcError && (cause.tag === "Offline" || cause.tag === "Timeout")

function failure(source: FileSource, cause: unknown): FileLoad {
  if (lostConnection(cause)) {
    const cached = findFile(keyOf(source))
    return cached === null ? { status: "offline" } : { status: "ready", file: cached }
  }
  const message =
    cause instanceof FileChangedError ? copy("mobile_files_changed_midway", { name: keyOf(source).name }) : errorText(cause)
  return { status: "failed", message }
}

export const fileLoads = familyOf((source: FileSource) =>
  Atom.readable((get): FileLoad => {
    const controller = new AbortController()
    const { signal } = controller
    const unchecked = isConnected(source.server) ? null : findFile(keyOf(source))
    let waiting = unchecked !== null
    let shown = unchecked
    const load = (onProgress: OnProgress) => loadSource(source, onProgress, signal)
    const show = (next: FileLoad) => {
      if (signal.aborted) return
      get.setSelf(next)
    }
    const replaceShown = (file: LocalFile) => {
      if (file.uri === shown?.uri) return
      shown = file
      show({ status: "ready", file })
    }
    const recheck = () => {
      waiting = false
      if (shown === null) return get.refreshSelf()
      load(() => {}).then(replaceShown, (cause: unknown) => {
        waiting = lostConnection(cause)
      })
    }
    get.addFinalizer(() => controller.abort())
    get.addFinalizer(
      useConnection.subscribe(() => {
        if (waiting && isConnected(source.server)) recheck()
      }),
    )
    const onProgress = (received: number, size: number) => show({ status: "loading", received, size })
    if (unchecked !== null) return { status: "ready", file: unchecked }
    load(onProgress).then(replaceShown, (cause: unknown) => {
      const failed = failure(source, cause)
      waiting = lostConnection(cause)
      if (failed.status === "ready") shown = failed.file
      show(failed)
    })
    return { status: "loading", received: 0, size: null }
  }),
)

const attempt = <A>(work: () => Promise<A>) =>
  Atom.make(Effect.tryPromise({ try: work, catch: (cause) => new RpcError("FileError", errorText(cause)) }))

export const fileTexts = familyOf((file: LocalFile) => attempt(() => readText(file)))

export const appOpenings = familyOf((file: LocalFile, name: string, mimeType: string | null) =>
  attempt(() => openInAnotherApp(file, name, mimeType ?? undefined)),
)

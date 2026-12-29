import { constants } from "node:fs"
import { existsSync } from "node:fs"
import { copyFile, mkdir, open, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join, parse } from "node:path"
import { Effect, Schema } from "effect"
import { RpcMethods, type RpcResponse } from "../shared/contract.ts"
import { safeFileName, type SharedFileRef } from "../shared/fileTransfer.ts"
import type { HandlerError } from "./rpc.ts"
import { Environments, type ForwardedCall } from "./services/Environments.ts"
import { AgentRunner } from "./services/AgentRunner.ts"
import { Files } from "./services/Files.ts"
import { SharedFileGoneError, SharedFiles } from "./services/SharedFiles.ts"

const decodeChunk = Schema.decodeUnknownEffect(RpcMethods["fs.readChunk"].response)
const decodeFound = Schema.decodeUnknownEffect(RpcMethods["sharedFiles.find"].response)

const copyFailed = (cause: unknown): HandlerError => ({
  _tag: "CopyFailed",
  message: cause instanceof Error ? cause.message : String(cause),
})

type FileChunk = RpcResponse<"fs.readChunk">

const writeChunks = <R>(target: string, readChunk: (offset: number) => Effect.Effect<FileChunk, HandlerError, R>) =>
  Effect.acquireUseRelease(
    Effect.tryPromise({ try: () => open(target, "wx"), catch: copyFailed }),
    (handle) =>
      Effect.gen(function* () {
        let offset = 0
        while (true) {
          const chunk = yield* readChunk(offset)
          const bytes = Buffer.from(chunk.data, "base64")
          yield* Effect.tryPromise({ try: () => handle.write(bytes), catch: copyFailed })
          offset += bytes.length
          if (bytes.length === 0 || offset >= chunk.size) return
        }
      }),
    (handle) => Effect.promise(() => handle.close()),
  ).pipe(Effect.onError(() => Effect.promise(() => rm(target, { force: true }))))

const askCloud = (cloud: string, call: ForwardedCall) =>
  Effect.gen(function* () {
    const envelope = yield* Environments.use((environments) => environments.forward(cloud, call))
    if ("error" in envelope) return yield* Effect.fail({ _tag: envelope.error.tag, message: envelope.error.message })
    return envelope.result
  })

const pullFromCloud = (cloud: string, root: string, path: string, target: string) =>
  writeChunks(target, (offset) =>
    askCloud(cloud, { method: "fs.readChunk", payload: { root, path, offset } }).pipe(Effect.flatMap(decodeChunk)),
  )

const copyProjectFile = (root: string, path: string, target: string) =>
  Effect.gen(function* () {
    const cloud = (yield* Environments).owner("root", root)
    if (cloud !== undefined) return yield* pullFromCloud(cloud, root, path, target)
    const source = yield* Files.use((files) => files.resolve(root, path))
    yield* Effect.tryPromise({ try: () => copyFile(source, target, constants.COPYFILE_EXCL), catch: copyFailed })
  })

export const localFileOf = (root: string, path: string) =>
  Effect.gen(function* () {
    const cloud = (yield* Environments).owner("root", root)
    if (cloud === undefined) return yield* Files.use((files) => files.resolve(root, path))
    const folder = join(tmpdir(), "hinacode-drag")
    yield* Effect.tryPromise({
      try: async () => {
        await rm(folder, { recursive: true, force: true })
        await mkdir(folder, { recursive: true })
      },
      catch: copyFailed,
    })
    const target = join(folder, basename(path))
    yield* pullFromCloud(cloud, root, path, target)
    return target
  })

const freePath = (folder: string, name: string) => {
  const { name: stem, ext } = parse(name)
  for (let copy = 0; ; copy++) {
    const candidate = join(folder, copy === 0 ? name : `${stem} (${copy})${ext}`)
    if (!existsSync(candidate)) return candidate
  }
}

export const downloadProjectFile = (root: string, path: string, folder: string) =>
  Effect.gen(function* () {
    const target = freePath(folder, basename(path))
    yield* copyProjectFile(root, path, target)
    return target
  })

const outputOf = (ref: SharedFileRef) => AgentRunner.use((runner) => runner.toolOutput(ref))

export const findSharedFile = (ref: SharedFileRef) =>
  Effect.flatMap(outputOf(ref), (output) => SharedFiles.use((files) => files.find(output)))

export const readSharedChunk = (ref: SharedFileRef, offset: number) =>
  Effect.flatMap(outputOf(ref), (output) => SharedFiles.use((files) => files.readChunk(output, offset)))

const localSharedFile = (ref: SharedFileRef) =>
  Effect.gen(function* () {
    const files = yield* SharedFiles
    const output = yield* outputOf(ref)
    return {
      found: yield* files.find(output),
      readChunk: (offset: number): Effect.Effect<FileChunk, HandlerError> => files.readChunk(output, offset),
    }
  })

const cloudSharedFile = (cloud: string, ref: SharedFileRef) =>
  Effect.gen(function* () {
    const environments = yield* Environments
    return {
      found: yield* askCloud(cloud, { method: "sharedFiles.find", payload: ref }).pipe(Effect.flatMap(decodeFound)),
      readChunk: (offset: number): Effect.Effect<FileChunk, HandlerError> =>
        askCloud(cloud, { method: "sharedFiles.readChunk", payload: { ...ref, offset } }).pipe(
          Effect.flatMap(decodeChunk),
          Effect.provideService(Environments, environments),
        ),
    }
  })

export const downloadSharedFile = (ref: SharedFileRef, folder: string) =>
  Effect.gen(function* () {
    const cloud = (yield* Environments).owner("thread", ref.threadId)
    const { found, readChunk } = yield* cloud === undefined ? localSharedFile(ref) : cloudSharedFile(cloud, ref)
    if (found === null) return yield* new SharedFileGoneError()
    const target = freePath(folder, safeFileName(found.name))
    yield* writeChunks(target, readChunk)
    return target
  })

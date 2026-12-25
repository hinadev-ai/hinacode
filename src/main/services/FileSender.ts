import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, open, realpath, stat } from "node:fs/promises"
import { basename, isAbsolute } from "node:path"
import { Clock, Context, Effect, Fiber, Layer, Schema, type Scope, Semaphore } from "effect"
import {
  type RpcEnvelope,
  type RpcMethod,
  RpcMethods,
  type RpcRequest,
  type RpcResponse,
} from "../../shared/contract.ts"
import { isSwitchedOff } from "../../shared/domain.ts"
import {
  type FileTransfer,
  MAX_TRANSFER_FILE_BYTES,
  type TransferFile,
  type TransferSource,
} from "../../shared/fileTransfer.ts"
import { RemoteAccess } from "../remote/access.ts"
import { Peers } from "../remote/peers.ts"
import { Environments } from "./Environments.ts"
import { WindowPush } from "./Events.ts"
import { FileReceiver } from "./FileReceiver.ts"
import { CHUNK_BYTES, Files } from "./Files.ts"

export class FileSendError extends Schema.TaggedError<FileSendError>()("FileSendError", {
  message: Schema.String,
}) {}

interface SendInput {
  readonly sources: ReadonlyArray<TransferSource>
  readonly machine: string | null
  readonly folder?: string
  readonly mayRead?: (realPath: string) => Promise<boolean>
}

export class FileSender extends Context.Service<
  FileSender,
  {
    readonly list: Effect.Effect<ReadonlyArray<FileTransfer>>
    readonly start: (input: SendInput) => Effect.Effect<FileTransfer, FileSendError>
    readonly send: (input: SendInput) => Effect.Effect<FileTransfer, FileSendError>
    readonly retry: (id: string) => Effect.Effect<void, FileSendError>
    readonly cancel: (id: string) => Effect.Effect<void>
    readonly dismiss: (id: string) => Effect.Effect<void>
  }
>()("hinacode/FileSender") {}

type ReceiveMethod = Extract<RpcMethod, `files.receive.${string}`>
type Failed = { readonly message: string }

interface Target {
  readonly id: string
  readonly name: string
  readonly self: boolean
  readonly call: (method: ReceiveMethod, payload: unknown) => Effect.Effect<RpcEnvelope<unknown>>
}

interface Source {
  readonly size: number
  readonly read: (offset: number) => Effect.Effect<Buffer, Failed>
}

interface Job {
  readonly input: SendInput
  readonly target: Target
  shown: FileTransfer
  fiber: Fiber.Fiber<void> | null
}

const SEND_CHUNK_BYTES = 64 * 1024
const MAX_CHUNKS_IN_FLIGHT = 64
const SHORT_QUEUE_MS = 60
const LONG_QUEUE_MS = 150
const FIRST_PULL_BYTES = 256 * 1024
const FAST_PULL_MS = 200
const SLOW_PULL_MS = 500
const PROGRESS_INTERVAL_MS = 200
const CLEAN_UP_TIMEOUT = "5 seconds"
const LOST_TAGS = new Set(["EnvironmentOffline", "Timeout", "HubGone"])

const fail = (message: string) => Effect.fail(new FileSendError({ message }))

const promised = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      cause instanceof FileSendError
        ? cause
        : new FileSendError({ message: cause instanceof Error ? cause.message : String(cause) }),
  })

const nameOf = (source: TransferSource) => ("root" in source ? source.path.split("/").at(-1)! : basename(source.path))

const ask = <M extends ReceiveMethod>(target: Target, method: M, payload: RpcRequest<M>) =>
  Effect.flatMap(target.call(method, payload), (envelope): Effect.Effect<RpcResponse<M>, FileSendError> => {
    if ("error" in envelope) {
      const { tag, message } = envelope.error
      if (tag === "SchemaError" && method === "files.receive.begin") {
        return fail(`${target.name} runs an older HinaCode that cannot receive files. Update HinaCode there.`)
      }
      if (LOST_TAGS.has(tag)) {
        return fail(
          method === "files.receive.end"
            ? `The connection to ${target.name} was lost as the file finished. Look for it there before sending it again.`
            : `The connection to ${target.name} was lost. The unfinished file is removed there within a few minutes.`,
        )
      }
      return fail(message)
    }
    return (
      Schema.decodeUnknownEffect(RpcMethods[method].response)(envelope.result) as Effect.Effect<
        RpcResponse<M>,
        Schema.SchemaError
      >
    ).pipe(Effect.mapError(() => new FileSendError({ message: `${target.name} gave an unexpected answer.` })))
  })

const openLocal = (path: string, mayRead?: SendInput["mayRead"]): Effect.Effect<Source, FileSendError, Scope.Scope> =>
  Effect.gen(function* () {
    if (!isAbsolute(path)) return yield* fail(`${path} is not an absolute path.`)
    const found = yield* promised(() => lstat(path).catch(() => null))
    if (found === null) return yield* fail(`${path} does not exist or cannot be read.`)
    if (found.isSymbolicLink()) return yield* fail(`${path} is a symbolic link. Choose the file it points to.`)
    if (found.isDirectory()) return yield* fail(`${path} is a folder. Only files can be sent.`)
    if (!found.isFile()) return yield* fail(`${path} is not a regular file.`)
    const handle = yield* Effect.acquireRelease(
      promised(() => open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))),
      (opened) => Effect.promise(() => opened.close()),
    )
    const size = yield* promised(async () => {
      const real = await realpath(path)
      const [opened, named] = await Promise.all([handle.stat({ bigint: true }), stat(real, { bigint: true })])
      if (opened.dev !== named.dev || opened.ino !== named.ino)
        throw new FileSendError({ message: `${path} was replaced while it was being opened.` })
      if (mayRead !== undefined && !(await mayRead(real)))
        throw new FileSendError({ message: `${path} is private to HinaCode or to another thread and cannot be sent.` })
      return Number(opened.size)
    })
    return {
      size,
      read: (offset) =>
        promised(async () => {
          const buffer = Buffer.allocUnsafe(Math.min(SEND_CHUNK_BYTES, size - offset))
          let filled = 0
          while (filled < buffer.length) {
            const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, offset + filled)
            if (bytesRead === 0) throw new FileSendError({ message: `${path} got shorter while it was being sent.` })
            filled += bytesRead
          }
          return buffer
        }),
    }
  })

const make = Effect.gen(function* () {
  const environments = yield* Environments
  const peers = yield* Peers
  const receiver = yield* FileReceiver
  const files = yield* Files
  const windows = yield* WindowPush
  const { identity } = yield* RemoteAccess
  const scope = yield* Effect.scope
  const jobs = new Map<string, Job>()
  const lanes = new Map<string, Semaphore.Semaphore>()

  const laneOf = (machine: string) => {
    const existing = lanes.get(machine)
    if (existing !== undefined) return existing
    const lane = Semaphore.makeUnsafe(1)
    lanes.set(machine, lane)
    return lane
  }

  const receiveHere = (method: ReceiveMethod, payload: unknown): Effect.Effect<RpcEnvelope<unknown>> => {
    const answered = (() => {
      switch (method) {
        case "files.receive.begin":
          return receiver.begin(payload as RpcRequest<"files.receive.begin">)
        case "files.receive.chunk":
          return receiver.chunk(payload as RpcRequest<"files.receive.chunk">)
        case "files.receive.end":
          return receiver.end(payload as RpcRequest<"files.receive.end">)
        case "files.receive.cancel":
          return receiver.cancel((payload as RpcRequest<"files.receive.cancel">).id)
      }
    })() as Effect.Effect<unknown, { readonly _tag: string; readonly message: string }>
    return answered.pipe(
      Effect.map((result) => ({ result })),
      Effect.catch((error) => Effect.succeed({ error: { tag: error._tag, message: error.message } })),
    )
  }

  const findTarget = (id: string | null): Effect.Effect<Target, FileSendError> =>
    Effect.gen(function* () {
      if (id === null || id === identity.id) return { ...identity, self: true, call: receiveHere }
      const { clouds } = yield* environments.list.pipe(Effect.mapError(({ message }) => new FileSendError({ message })))
      const cloud = clouds.find((each) => each.id === id)
      if (cloud !== undefined && cloud.status === "connected") {
        return {
          id,
          name: cloud.name,
          self: false,
          call: (method, payload) => environments.forward(id, { method, payload }),
        }
      }
      const courier = peers.courier()
      const machine = courier && (yield* courier.machines).find((each) => each.id === id)
      if (machine !== undefined) {
        return {
          id,
          name: machine.name,
          self: false,
          call: (method, payload) => courier!.deliver(id, method, payload),
        }
      }
      if (cloud !== undefined) {
        return yield* fail(
          isSwitchedOff(cloud.status)
            ? `${cloud.name} is stopped. Start it and try again.`
            : `${cloud.name} is not connected. Try again when it is back online.`,
        )
      }
      const reachable = yield* peers
        .ask("machines.list", undefined)
        .pipe(Effect.orElseSucceed((): RpcResponse<"machines.list"> => []))
      const name = reachable.find((each) => each.id === id)?.name
      return yield* fail(
        name === undefined
          ? `No machine has id ${id}. Call list_machines for the ids.`
          : `This machine reaches ${name} through a HinaCode desktop that cannot pass files on. Update HinaCode there.`,
      )
    })

  const openProjectFile = (root: string, path: string): Effect.Effect<Source, Failed, Scope.Scope> =>
    Effect.gen(function* () {
      const owner = environments.owner("root", root)
      if (owner === undefined) return yield* Effect.flatMap(files.resolve(root, path), (local) => openLocal(local))
      let held = { offset: 0, bytes: Buffer.alloc(0) }
      let length = FIRST_PULL_BYTES
      const pull = (offset: number) =>
        Effect.gen(function* () {
          const startedAt = yield* Clock.currentTimeMillis
          const envelope = yield* environments.forward(owner, {
            method: "fs.readChunk",
            payload: { root, path, offset, length },
          })
          if ("error" in envelope) return yield* fail(envelope.error.message)
          const { data, size } = envelope.result as RpcResponse<"fs.readChunk">
          const tookMs = (yield* Clock.currentTimeMillis) - startedAt
          if (tookMs < FAST_PULL_MS) length = Math.min(length * 2, CHUNK_BYTES)
          else if (tookMs > SLOW_PULL_MS) length = Math.max(length / 2, SEND_CHUNK_BYTES)
          held = { offset, bytes: Buffer.from(data, "base64") }
          return size
        })
      const size = yield* pull(0)
      return {
        size,
        read: (offset) =>
          Effect.gen(function* () {
            const isHeld = offset >= held.offset && offset < held.offset + held.bytes.length
            if (!isHeld && (yield* pull(offset)) !== size)
              return yield* fail(`${path} changed while it was being sent.`)
            const start = offset - held.offset
            const bytes = held.bytes.subarray(start, start + SEND_CHUNK_BYTES)
            if (bytes.length === 0) return yield* fail(`${path} got shorter while it was being sent.`)
            return bytes
          }),
      }
    })

  const sendFile = (
    target: Target,
    source: TransferSource,
    { folder, mayRead }: SendInput,
    progress: (patch: Partial<TransferFile>) => Effect.Effect<void>,
  ) =>
    Effect.gen(function* () {
      const opened = yield* "root" in source
        ? openProjectFile(source.root, source.path)
        : openLocal(source.path, mayRead)
      const { size } = opened
      if (size > MAX_TRANSFER_FILE_BYTES) {
        return yield* fail(
          `${nameOf(source)} is larger than ${MAX_TRANSFER_FILE_BYTES / 1024 ** 3} GB, the most one file can be.`,
        )
      }
      yield* progress({ size, sent: 0 })
      const beginning = yield* Effect.acquireRelease(
        Effect.forkIn(
          ask(target, "files.receive.begin", { name: nameOf(source), size, ...(folder !== undefined && { folder }) }),
          scope,
        ),
        (fiber, exit) =>
          exit._tag === "Success"
            ? Effect.void
            : Fiber.join(fiber).pipe(
                Effect.flatMap(({ id: receiving }) => target.call("files.receive.cancel", { id: receiving })),
                Effect.timeoutOption(CLEAN_UP_TIMEOUT),
                Effect.ignore,
              ),
      )
      const { id } = yield* Fiber.join(beginning)
      const hash = createHash("sha256")
      const inFlight: Array<Fiber.Fiber<{ readonly tookMs: number; readonly upTo: number }, FileSendError>> = []
      let window = 1
      let fastestMs = Number.POSITIVE_INFINITY
      const settleOldest = Effect.gen(function* () {
        const { tookMs, upTo } = yield* Fiber.join(inFlight.shift()!)
        fastestMs = Math.min(fastestMs, tookMs)
        const queuedMs = tookMs - fastestMs
        if (queuedMs < SHORT_QUEUE_MS) window = Math.min(window + 1, MAX_CHUNKS_IN_FLIGHT)
        else if (queuedMs > LONG_QUEUE_MS) window = Math.max(window - 1, 1)
        yield* progress({ sent: upTo })
      })
      for (let offset = 0; offset < size;) {
        const bytes = yield* opened.read(offset)
        hash.update(bytes)
        const at = offset
        offset += bytes.length
        const upTo = offset
        inFlight.push(
          yield* Effect.gen(function* () {
            const startedAt = yield* Clock.currentTimeMillis
            yield* ask(target, "files.receive.chunk", { id, offset: at, data: bytes.toString("base64") })
            return { tookMs: (yield* Clock.currentTimeMillis) - startedAt, upTo }
          }).pipe(Effect.forkScoped({ startImmediately: true })),
        )
        while (inFlight.length >= window) yield* settleOldest
      }
      while (inFlight.length > 0) yield* settleOldest
      const { path } = yield* ask(target, "files.receive.end", { id, sha256: hash.digest("hex") })
      yield* progress({ sent: size, path })
    }).pipe(Effect.scoped)

  const show = (job: Job) =>
    Effect.suspend(() =>
      jobs.get(job.shown.id) === job
        ? windows.send({ type: "fileTransfer.changed", transfer: job.shown })
        : Effect.void,
    )

  const work = (job: Job) =>
    Effect.gen(function* () {
      let shownAt = 0
      for (const [index, source] of job.input.sources.entries()) {
        if (job.shown.files[index]!.path !== null) continue
        yield* sendFile(job.target, source, job.input, (patch) =>
          Effect.gen(function* () {
            job.shown = {
              ...job.shown,
              files: job.shown.files.map((file, at) => (at === index ? { ...file, ...patch } : file)),
            }
            const now = yield* Clock.currentTimeMillis
            if (now - shownAt < PROGRESS_INTERVAL_MS) return
            shownAt = now
            yield* show(job)
          }),
        )
      }
      job.shown = { ...job.shown, state: { status: "done" } }
    }).pipe(
      laneOf(job.target.id).withPermits(1),
      Effect.catch(({ message }) =>
        Effect.sync(() => {
          job.shown = { ...job.shown, state: { status: "failed", message } }
        }),
      ),
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          job.shown = { ...job.shown, state: { status: "cancelled" } }
        }),
      ),
      Effect.ensuring(Effect.suspend(() => show(job))),
    )

  const prepare = (input: SendInput) =>
    Effect.map(findTarget(input.machine), (target): Job => ({
      input,
      target,
      fiber: null,
      shown: {
        id: randomUUID(),
        machine: { id: target.id, name: target.name, self: target.self },
        files: input.sources.map((source) => ({ name: nameOf(source), size: null, sent: 0, path: null })),
        state: { status: "sending" },
      },
    }))

  const run = (job: Job) =>
    Effect.gen(function* () {
      jobs.set(job.shown.id, job)
      yield* show(job)
      job.fiber = yield* Effect.forkIn(work(job), scope)
    })

  const cancel = (id: string) =>
    Effect.suspend(() => {
      const fiber = jobs.get(id)?.fiber
      return fiber == null ? Effect.void : Fiber.interrupt(fiber)
    })

  return FileSender.of({
    list: Effect.sync(() => [...jobs.values()].map(({ shown }) => shown)),
    start: (input) =>
      Effect.gen(function* () {
        const job = yield* prepare(input)
        yield* run(job)
        return job.shown
      }),
    send: (input) =>
      Effect.gen(function* () {
        const job = yield* prepare(input)
        yield* work(job)
        return job.shown
      }),
    retry: (id) =>
      Effect.gen(function* () {
        const failed = jobs.get(id)
        if (failed === undefined || failed.shown.state.status === "sending") return
        const target = yield* findTarget(failed.input.machine)
        if (jobs.get(id) !== failed) return
        yield* run({ ...failed, target, shown: { ...failed.shown, state: { status: "sending" } } })
      }),
    cancel,
    dismiss: (id) =>
      Effect.andThen(
        cancel(id),
        Effect.suspend(() => {
          jobs.delete(id)
          return windows.send({ type: "fileTransfer.dismissed", id })
        }),
      ),
  })
})

export const layer = Layer.effect(FileSender, make)

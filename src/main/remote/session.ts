import type { NonEmptyReadonlyArray } from "effect/Array"
import { createServer, type RequestListener, type Server } from "node:http"
import { Clock, Duration, Effect, Fiber, Option, Schedule, Schema, type Scope } from "effect"
import { WebSocket, WebSocketServer } from "ws"
import { compactPushes } from "../../shared/compactTranscript.ts"
import {
  desktopOnlyMethods,
  desktopOnlyPushes,
  machineOnlyMethods,
  mutations,
  type PushEvent,
  type RpcEnvelope,
  type RpcMethod,
} from "../../shared/contract.ts"
import {
  ClientFrame,
  CLOSE_LISTENER_STOPPED,
  CLOSE_MALFORMED_FRAME,
  isAddressNotUpYet,
  isDroppableStreamFrame,
  REMOTE_PATH,
  REMOTE_PROTOCOL_VERSION,
  reachesPeer,
  type RemoteFeature,
  type ServerFrame,
  WS_DROP_STREAM_HIGH_WATER_BYTES,
  WS_MAX_BUFFERED_BYTES,
} from "../../shared/remote.ts"
import type { EnvironmentIdentity } from "./access.ts"

const HEARTBEAT_INTERVAL = Duration.seconds(20)
const ADDRESS_RETRY = Schedule.min([Schedule.exponential("500 millis"), Schedule.spaced("30 seconds")])
const CALL_KEY_TTL_MS = Duration.toMillis(Duration.minutes(5))
const OPENING_MS = Duration.toMillis(Duration.seconds(10))
export const MAX_CALL_KEYS = 2000

const decodeClientFrame = Schema.decodeUnknownOption(ClientFrame)

export const parseClientFrame = (text: string): ClientFrame | undefined => {
  try {
    return Option.getOrUndefined(decodeClientFrame(JSON.parse(text)))
  } catch {
    return undefined
  }
}

export const readFrame = (socket: WebSocket, raw: unknown, isBinary: boolean): ClientFrame | undefined => {
  // FIXME: ws still emits frames that arrive during the close handshake
  if (socket.readyState !== WebSocket.OPEN) return undefined
  const frame = isBinary ? undefined : parseClientFrame(String(raw))
  if (frame === undefined) socket.close(CLOSE_MALFORMED_FRAME, "malformed frame")
  return frame
}

export interface SessionChannel {
  readonly send: (frame: typeof ServerFrame.Encoded) => void
  readonly close: (code: number, reason: string) => void
  readonly ping: () => void
  readonly terminate: () => void
  readonly onPong: (listener: () => void) => void
  readonly onClose: (listener: () => void) => void
}

export interface SocketChannelOptions {
  readonly dropHighWaterBytes?: number
  readonly maxBufferedBytes?: number
  readonly recoveryIntervalMs?: number
  readonly sealOverheadBytes?: number
}

const TERMINAL_RECOVERY_INTERVAL_MS = 100

const byteLengthOf = (payload: string | Uint8Array): number =>
  typeof payload === "string" ? Buffer.byteLength(payload) : payload.byteLength

export const socketChannel = (
  socket: WebSocket,
  seal: (json: string) => string | Uint8Array = (json) => json,
  options?: SocketChannelOptions,
): SessionChannel => {
  const dropHighWater = options?.dropHighWaterBytes ?? WS_DROP_STREAM_HIGH_WATER_BYTES
  const maxBuffered = options?.maxBufferedBytes ?? WS_MAX_BUFFERED_BYTES
  const recoveryIntervalMs = options?.recoveryIntervalMs ?? TERMINAL_RECOVERY_INTERVAL_MS
  const sealOverhead = options?.sealOverheadBytes ?? 0
  const droppedTerminalOffsets = new Map<string, number>()
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined
  let queuedEventBytes = 0

  const stopRecovery = () => {
    if (recoveryTimer !== undefined) {
      clearTimeout(recoveryTimer)
      recoveryTimer = undefined
    }
  }

  const terminateStalled = () => {
    stopRecovery()
    droppedTerminalOffsets.clear()
    queuedEventBytes = 0
    socket.terminate()
  }

  const transmit = (frame: typeof ServerFrame.Encoded): boolean => {
    if (socket.readyState !== WebSocket.OPEN) return false
    const isEvent = frame.type === "event"
    if (isEvent && queuedEventBytes >= maxBuffered) {
      terminateStalled()
      return false
    }
    const json = JSON.stringify(frame)
    if (isEvent && queuedEventBytes + Buffer.byteLength(json) + sealOverhead > maxBuffered) {
      terminateStalled()
      return false
    }
    const payload = seal(json)
    const wireBytes = byteLengthOf(payload)
    if (isEvent && queuedEventBytes + wireBytes > maxBuffered) {
      terminateStalled()
      return false
    }
    if (isEvent) {
      queuedEventBytes += wireBytes
      socket.send(payload, () => {
        queuedEventBytes = Math.max(0, queuedEventBytes - wireBytes)
      })
    } else {
      socket.send(payload)
    }
    return true
  }

  const flushDroppedTerminals = () => {
    recoveryTimer = undefined
    if (droppedTerminalOffsets.size === 0) return
    if (socket.readyState !== WebSocket.OPEN) {
      droppedTerminalOffsets.clear()
      return
    }
    if (queuedEventBytes >= maxBuffered) {
      terminateStalled()
      return
    }
    if (socket.bufferedAmount >= dropHighWater) {
      scheduleRecovery()
      return
    }
    for (const [id, offset] of droppedTerminalOffsets) {
      if (socket.bufferedAmount >= dropHighWater) {
        scheduleRecovery()
        return
      }
      if (!transmit({ type: "event", event: { type: "terminal.data", id, offset, data: "" } })) return
      droppedTerminalOffsets.delete(id)
    }
  }

  const scheduleRecovery = () => {
    if (recoveryTimer !== undefined) return
    recoveryTimer = setTimeout(flushDroppedTerminals, recoveryIntervalMs)
  }

  socket.on("close", () => {
    stopRecovery()
    droppedTerminalOffsets.clear()
    queuedEventBytes = 0
  })

  return {
    send: (frame) => {
      if (socket.readyState !== WebSocket.OPEN) return
      if (frame.type === "event" && queuedEventBytes >= maxBuffered) {
        terminateStalled()
        return
      }
      if (socket.bufferedAmount >= dropHighWater && isDroppableStreamFrame(frame)) {
        if (frame.type === "event" && frame.event.type === "terminal.data" && frame.event.offset !== undefined) {
          droppedTerminalOffsets.set(frame.event.id, frame.event.offset + frame.event.data.length)
          scheduleRecovery()
        }
        return
      }
      if (frame.type === "event" && frame.event.type === "terminal.data") {
        if (transmit(frame)) droppedTerminalOffsets.delete(frame.event.id)
        return
      }
      if (frame.type === "event" && frame.event.type === "terminal.exited") {
        const missedEndOffset = droppedTerminalOffsets.get(frame.event.id)
        if (missedEndOffset !== undefined) {
          droppedTerminalOffsets.delete(frame.event.id)
          if (
            !transmit({
              type: "event",
              event: { type: "terminal.data", id: frame.event.id, offset: missedEndOffset, data: "" },
            })
          ) {
            return
          }
        }
      }
      transmit(frame)
    },
    close: (code, reason) => {
      stopRecovery()
      droppedTerminalOffsets.clear()
      queuedEventBytes = 0
      socket.close(code, reason)
    },
    ping: () => socket.ping(),
    terminate: () => {
      terminateStalled()
    },
    onPong: (listener) => void socket.on("pong", listener),
    onClose: (listener) => void socket.on("close", listener),
  }
}

const desktopOnly = (method: string): RpcEnvelope<never> => ({
  error: { tag: "DesktopOnly", message: `${method} is only available in the desktop window` },
})

const machineOnly = (method: string): RpcEnvelope<never> => ({
  error: { tag: "MachineOnly", message: `${method} is only available on the machine itself` },
})

const busy: RpcEnvelope<never> = {
  error: { tag: "RemoteBusy", message: "Too many actions are still running. Try again when one finishes." },
}

export const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error))

interface KeyedCall {
  readonly result: Promise<RpcEnvelope<unknown>>
  readonly settledAt: number | null
}

interface Peer {
  awaitingPong: boolean
  watching: ReadonlySet<string> | null
  watchVersion: number
  readonly isPhone: boolean
  readonly openingUntil: Map<string, number>
  readonly attachedTerminals: Set<string>
  readonly subagentThreads: Set<string>
}

const asksForHistory = Schema.is(
  Schema.Struct({
    method: Schema.Literal("threads.transcript"),
    payload: Schema.Struct({ threadId: Schema.String }),
  }),
)

const isThreadIdPayload = Schema.is(Schema.Struct({ threadId: Schema.String }))
const isSubagentTranscriptRef = Schema.is(Schema.Struct({ spawn: Schema.Unknown, calls: Schema.Array(Schema.Unknown) }))
const hasSubagentTranscript = (value: unknown) =>
  isSubagentTranscriptRef(value) && (value.spawn !== null || value.calls.length > 0)

const isTerminalIdPayload = Schema.is(Schema.Struct({ id: Schema.String }))
const isTerminalSessionRef = Schema.is(Schema.Struct({ id: Schema.String, threadId: Schema.String }))
const isTerminalAttachmentRef = Schema.is(
  Schema.Struct({ session: Schema.Struct({ id: Schema.String, threadId: Schema.String }) }),
)
const isThreadWorktreeRef = Schema.is(Schema.Struct({ id: Schema.String, worktreeId: Schema.NullOr(Schema.String) }))

type SessionFrame = Extract<ClientFrame, { type: "call" | "ping" | "watch" }>

interface SessionOptions<R> {
  readonly call: (
    raw: { method: string; payload: unknown },
    byUser: boolean,
  ) => Effect.Effect<RpcEnvelope<unknown>, never, R>
  readonly subscribe: (sink: (event: typeof PushEvent.Encoded) => void) => Effect.Effect<void, never, Scope.Scope>
  readonly environment: EnvironmentIdentity
  readonly features: ReadonlyArray<RemoteFeature>
  readonly remote: boolean
}

export const makeSessions = <R>({ call, subscribe, environment, features, remote }: SessionOptions<R>) =>
  Effect.gen(function* () {
    const services = yield* Effect.context<R>()
    const runFork = Effect.runForkWith(services)
    const runPromise = Effect.runPromiseWith(services)
    const now = () => Effect.runSyncWith(services)(Clock.currentTimeMillis)

    const peers = new Map<SessionChannel, Peer>()
    const threadWorktree = new Map<string, string>()
    const worktreeThreads = new Map<string, Set<string>>()
    const terminalThreads = new Map<string, string>()

    const linkWorktree = (threadId: string, worktreeId: string | null) => {
      const previous = threadWorktree.get(threadId)
      if (previous === worktreeId) return
      if (previous !== undefined) {
        const set = worktreeThreads.get(previous)
        set?.delete(threadId)
        if (set !== undefined && set.size === 0) worktreeThreads.delete(previous)
        threadWorktree.delete(threadId)
      }
      if (worktreeId === null) return
      threadWorktree.set(threadId, worktreeId)
      let set = worktreeThreads.get(worktreeId)
      if (set === undefined) {
        set = new Set()
        worktreeThreads.set(worktreeId, set)
      }
      set.add(threadId)
    }

    const learnFromEvent = (event: typeof PushEvent.Encoded) => {
      switch (event.type) {
        case "thread.updated":
          return linkWorktree(event.thread.id, event.thread.worktreeId)
        case "thread.removed":
          return linkWorktree(event.id, null)
        case "terminal.updated":
          return void terminalThreads.set(event.session.id, event.session.threadId)
        case "terminal.exited":
          terminalThreads.delete(event.id)
          for (const peer of peers.values()) peer.attachedTerminals.delete(event.id)
          return
      }
    }

    const learnFromResult = (
      peer: Peer | undefined,
      watchVersion: number | undefined,
      method: string,
      payload: unknown,
      envelope: RpcEnvelope<unknown>,
    ) => {
      if ("error" in envelope) {
        if (method === "terminal.attach" && peer !== undefined && isTerminalIdPayload(payload)) {
          peer.attachedTerminals.delete(payload.id)
        }
        return
      }
      const { result } = envelope
      switch (method) {
        case "terminal.open":
          if (isTerminalSessionRef(result)) {
            terminalThreads.set(result.id, result.threadId)
            peer?.attachedTerminals.add(result.id)
          }
          return
        case "terminal.attach":
          if (isTerminalAttachmentRef(result)) {
            terminalThreads.set(result.session.id, result.session.threadId)
          }
          return
        case "terminal.list":
          if (Array.isArray(result)) {
            for (const item of result) {
              if (isTerminalSessionRef(item)) terminalThreads.set(item.id, item.threadId)
            }
          }
          return
        case "threads.list":
          if (Array.isArray(result)) {
            for (const item of result) {
              if (isThreadWorktreeRef(item)) linkWorktree(item.id, item.worktreeId)
            }
          }
          return
        case "threads.create":
        case "threads.update":
        case "threads.sidechat":
          if (isThreadWorktreeRef(result)) linkWorktree(result.id, result.worktreeId)
          return
        case "subagents.transcript":
          if (
            peer !== undefined &&
            peer.watchVersion === watchVersion &&
            isThreadIdPayload(payload) &&
            hasSubagentTranscript(result)
          ) {
            peer.subagentThreads.add(payload.threadId)
          }
          return
      }
    }

    const attach = (
      channel: SessionChannel,
      {
        compactEvents,
        relay,
        hosts,
      }: { compactEvents: boolean; relay?: string; hosts?: NonEmptyReadonlyArray<string> },
    ) => {
      const peer: Peer = {
        awaitingPong: false,
        watching: null,
        watchVersion: 0,
        isPhone: compactEvents,
        openingUntil: new Map(),
        attachedTerminals: new Set(),
        subagentThreads: new Set(),
      }
      const isThreadWatched = (threadId: string) =>
        peer.watching === null || peer.watching.has(threadId) || now() < (peer.openingUntil.get(threadId) ?? 0)
      const isSubagentWatched = (threadId: string) => isThreadWatched(threadId) || peer.subagentThreads.has(threadId)
      const isWorktreeWatched = (worktreeId: string) => {
        if (peer.watching === null) return true
        const threads = worktreeThreads.get(worktreeId)
        if (threads === undefined) return false
        for (const threadId of threads) if (isThreadWatched(threadId)) return true
        return false
      }
      const isTerminalWatched = (terminalId: string) => peer.attachedTerminals.has(terminalId)
      const watch = { isThreadWatched, isSubagentWatched, isWorktreeWatched, isTerminalWatched }
      peers.set(channel, peer)
      channel.onPong(() => {
        peer.awaitingPong = false
      })
      const compactPush = compactPushes()
      const subscription = runFork(
        Effect.scoped(
          subscribe((event) => {
            learnFromEvent(event)
            if (desktopOnlyPushes.has(event.type) || !reachesPeer(event, watch)) return
            const outgoing = compactEvents ? compactPush(event) : event
            if (outgoing !== null) channel.send({ type: "event", event: outgoing })
          }).pipe(Effect.andThen(Effect.never)),
        ),
      )
      channel.onClose(() => {
        peers.delete(channel)
        runFork(Fiber.interrupt(subscription))
      })
      channel.send({
        type: "ready",
        version: REMOTE_PROTOCOL_VERSION,
        environment,
        features,
        ...(hosts !== undefined && { hosts }),
        ...(relay !== undefined && { relay }),
      })
    }

    const run = (method: string, payload: unknown, byUser: boolean): Promise<RpcEnvelope<unknown>> =>
      desktopOnlyMethods.has(method as RpcMethod)
        ? Promise.resolve(desktopOnly(method))
        : remote && machineOnlyMethods.has(method as RpcMethod)
          ? Promise.resolve(machineOnly(method))
          : runPromise(call({ method, payload }, byUser)).catch((error: unknown) => ({
              error: { tag: "Defect", message: describeError(error) },
            }))

    const keyed = new Map<string, KeyedCall>()

    const oldestSettled = () => {
      for (const [stored, entry] of keyed) if (entry.settledAt !== null) return stored
      return undefined
    }

    const markSettled = (key: string, result: Promise<RpcEnvelope<unknown>>) => {
      keyed.delete(key)
      keyed.set(key, { result, settledAt: now() })
    }

    const runOnce = (key: string, method: string, payload: unknown, byUser: boolean): Promise<RpcEnvelope<unknown>> => {
      const at = now()
      for (const [stored, entry] of keyed) {
        if (entry.settledAt === null) continue
        if (at - entry.settledAt < CALL_KEY_TTL_MS) break
        keyed.delete(stored)
      }
      const existing = keyed.get(key)
      if (existing !== undefined) return existing.result
      if (keyed.size >= MAX_CALL_KEYS) {
        const evicted = oldestSettled()
        if (evicted === undefined) return Promise.resolve(busy)
        keyed.delete(evicted)
      }
      const result = run(method, payload, byUser)
      keyed.set(key, { result, settledAt: null })
      void result.then(() => markSettled(key, result))
      return result
    }

    const receive = (channel: SessionChannel, frame: SessionFrame) => {
      if (frame.type === "ping") return channel.send({ type: "pong", at: frame.at })
      const peer = peers.get(channel)
      if (frame.type === "watch") {
        if (peer === undefined) return
        peer.watching = new Set(frame.threadIds)
        if (frame.threadIds.length > 0) {
          peer.watchVersion += 1
          peer.subagentThreads.clear()
        }
        for (const threadId of frame.threadIds) peer.openingUntil.delete(threadId)
        return
      }
      if (asksForHistory(frame) && !peer?.watching?.has(frame.payload.threadId))
        peer?.openingUntil.set(frame.payload.threadId, now() + OPENING_MS)
      const { id, method, payload, key } = frame
      const watchVersion = peer?.watchVersion
      if (peer !== undefined && isTerminalIdPayload(payload)) {
        if (method === "terminal.attach") peer.attachedTerminals.add(payload.id)
        else if (method === "terminal.close") peer.attachedTerminals.delete(payload.id)
      }
      // FIXME: phones from before byUser never send it, but only the phone app asks for compact events and it runs no agents
      const byUser = frame.byUser === true || peer?.isPhone === true
      const result =
        key !== undefined && mutations.has(method)
          ? runOnce(key, method, payload, byUser)
          : run(method, payload, byUser)
      void result.then((envelope) => {
        if (peers.get(channel) === peer) learnFromResult(peer, watchVersion, method, payload, envelope)
        channel.send({ type: "result", id, envelope })
      })
    }

    const heartbeat = Effect.sync(() => {
      for (const [channel, peer] of peers) {
        if (peer.awaitingPong) {
          channel.terminate()
          continue
        }
        peer.awaitingPong = true
        channel.ping()
      }
    })
    yield* heartbeat.pipe(Effect.repeat(Schedule.spaced(HEARTBEAT_INTERVAL)), Effect.forkScoped)

    return {
      attach,
      receive,
      count: () => peers.size,
    }
  })

const answerNotFound: RequestListener = (_, response) => response.writeHead(404).end()

export const listenWebSockets = ({
  listen,
  accept,
  maxPayload,
  request = answerNotFound,
}: {
  readonly listen: (server: Server, listening: () => void) => void
  readonly accept: (socket: WebSocket) => void
  readonly maxPayload: number
  readonly request?: RequestListener
}) =>
  Effect.acquireRelease(
    Effect.callback<{ server: Server; wss: WebSocketServer }, Error>((resume) => {
      const server = createServer(request)
      const wss = new WebSocketServer({
        server,
        path: REMOTE_PATH,
        maxPayload,
        perMessageDeflate: false,
      })
      wss.on("connection", accept)
      // FIXME: ws re-emits the http server's errors on wss, and an unhandled emit throws
      wss.on("error", (error) => resume(Effect.fail(error)))
      listen(server, () => resume(Effect.succeed({ server, wss })))
    }),
    // FIXME: wss.close() leaves an external http server listening
    // FIXME: closeAllConnections() skips upgraded sockets
    ({ server, wss }) =>
      Effect.sync(() => {
        for (const socket of wss.clients) socket.close(CLOSE_LISTENER_STOPPED, "listener stopped")
        server.closeAllConnections()
        server.close()
      }),
  )

export const retryUntilAddressIsUp = <A, R>(listen: Effect.Effect<A, Error, R>) =>
  listen.pipe(Effect.retry({ while: (error) => isAddressNotUpYet(error.message), schedule: ADDRESS_RETRY }))

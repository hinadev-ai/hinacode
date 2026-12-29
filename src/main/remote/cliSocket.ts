import { chmodSync, mkdirSync, rmSync, statSync } from "node:fs"
import { createConnection } from "node:net"
import { dirname } from "node:path"
import { Cause, Effect, Layer } from "effect"
import type { WebSocket } from "ws"
import { CLOSE_MALFORMED_FRAME, REMOTE_MAX_FRAME_BYTES, RemoteFeature } from "../../shared/remote.ts"
import { route } from "../environments/route.ts"
import { WindowBroadcast } from "../services/Events.ts"
import { RemoteAccess } from "./access.ts"
import { cliSocketPath } from "./cliSocketPath.ts"
import { listenWebSockets, makeSessions, readFrame, socketChannel } from "./session.ts"

const someoneAnswers = (socketPath: string) =>
  Effect.callback<boolean, Error>((resume) => {
    const probe = createConnection(socketPath)
    probe.once("connect", () => {
      probe.destroy()
      resume(Effect.succeed(true))
    })
    probe.once("error", (error: NodeJS.ErrnoException) =>
      resume(error.code === "ECONNREFUSED" || error.code === "ENOENT" ? Effect.succeed(false) : Effect.fail(error)),
    )
  })

const makePrivate = (folder: string) => {
  // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- one-time startup directory creation before binding CLI socket
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- one-time startup ownership check before binding CLI socket
  if (statSync(folder).uid !== process.getuid?.()) return false
  // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- one-time startup permission tightening before binding CLI socket
  chmodSync(folder, 0o700)
  return true
}

const make = (dataDir: string) =>
  Effect.gen(function* () {
    const socketPath = cliSocketPath(dataDir)
    const access = yield* RemoteAccess
    const windows = yield* WindowBroadcast
    const sessions = yield* makeSessions({
      call: (raw) => route(raw, null),
      subscribe: windows.subscribe,
      environment: access.identity,
      features: RemoteFeature.filter((feature) => feature !== "asks"),
      remote: false,
    })

    const accept = (socket: WebSocket) => {
      const channel = socketChannel(socket)
      socket.on("error", () => {})
      socket.on("message", (raw, isBinary) => {
        const frame = readFrame(socket, raw, isBinary)
        if (frame === undefined) return
        if (frame.type === "call" || frame.type === "ping" || frame.type === "watch")
          return sessions.receive(channel, frame)
        socket.close(CLOSE_MALFORMED_FRAME, "malformed frame")
      })
      sessions.attach(channel, { compactEvents: true })
    }

    yield* Effect.gen(function* () {
      if (!makePrivate(dirname(socketPath)))
        return yield* Effect.logWarning("cli socket refused: another user owns its folder", dirname(socketPath))
      if (yield* someoneAnswers(socketPath))
        return yield* Effect.logWarning(`another HinaCode listens on ${socketPath}`)
      // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- removes stale socket file once at CLI server startup
      rmSync(socketPath, { force: true })
      yield* listenWebSockets({
        listen: (server, listening) => server.listen(socketPath, listening),
        accept,
        maxPayload: REMOTE_MAX_FRAME_BYTES,
      })
      // oxlint-disable-next-line hinacode/no-sync-fs-in-service -- sets socket permissions once at CLI server startup
      chmodSync(socketPath, 0o600)
      yield* Effect.logInfo("cli socket listening", socketPath)
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("cli socket failed", Cause.pretty(cause))))
  })

export const layer = (dataDir: string) =>
  process.platform === "win32" ? Layer.empty : Layer.effectDiscard(make(dataDir))

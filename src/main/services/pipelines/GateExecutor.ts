import { spawn } from "node:child_process"
import { Clock, Context, Effect, Layer } from "effect"
import { MAX_OUTPUT_BYTES, truncateOutput } from "../../../shared/pipeline.ts"
import { scriptShell } from "../../scriptShell.ts"

const TIMED_OUT_EXIT_CODE = 124
const DID_NOT_RUN_EXIT_CODE = -1
const FORCE_KILL_AFTER_MS = 2_000
const TRUNCATION_MARKER = "... [truncated]\n"
const MARKER_BYTES = Buffer.byteLength(TRUNCATION_MARKER, "utf8")

export interface GateCommandRequest {
  readonly command: string
  readonly cwd: string
  readonly timeoutSeconds: number
}

export interface GateCommandResult {
  readonly exitCode: number
  readonly output: string
  readonly durationMs: number
  readonly timedOut: boolean
}

export class GateExecutor extends Context.Service<
  GateExecutor,
  {
    readonly run: (request: GateCommandRequest) => Effect.Effect<GateCommandResult>
  }
>()("hinacode/GateExecutor") {}

interface TailBuffer {
  readonly bytes: Uint8Array
  readonly truncated: boolean
}

const appendTailBytes = (state: TailBuffer, chunk: Uint8Array, maxBytes: number): TailBuffer => {
  if (chunk.byteLength === 0) return state
  const budget = Math.max(0, maxBytes - MARKER_BYTES)
  if (!state.truncated && state.bytes.byteLength + chunk.byteLength <= maxBytes) {
    const merged = new Uint8Array(state.bytes.byteLength + chunk.byteLength)
    merged.set(state.bytes, 0)
    merged.set(chunk, state.bytes.byteLength)
    return { bytes: merged, truncated: false }
  }
  if (chunk.byteLength >= budget) {
    return { bytes: chunk.slice(chunk.byteLength - budget), truncated: true }
  }
  const keepFromExisting = budget - chunk.byteLength
  const tailExisting =
    state.bytes.byteLength > keepFromExisting
      ? state.bytes.subarray(state.bytes.byteLength - keepFromExisting)
      : state.bytes
  const merged = new Uint8Array(tailExisting.byteLength + chunk.byteLength)
  merged.set(tailExisting, 0)
  merged.set(chunk, tailExisting.byteLength)
  return { bytes: merged, truncated: true }
}

const decodeTail = (state: TailBuffer): string => {
  if (!state.truncated) return Buffer.from(state.bytes).toString("utf8")
  let start = 0
  while (start < state.bytes.byteLength && (state.bytes[start]! & 0xc0) === 0x80) start += 1
  return `${TRUNCATION_MARKER}${Buffer.from(state.bytes.subarray(start)).toString("utf8")}`
}

const killWindowsTree = (pid: number) => {
  const fallbackKill = () => {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      return
    }
  }
  try {
    const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    })
    killer.on("error", fallbackKill)
    killer.unref()
  } catch {
    fallbackKill()
  }
}

const signalPosixGroup = (pid: number, signal: NodeJS.Signals) => {
  try {
    process.kill(-pid, signal)
  } catch {
    return
  }
}

const run = (request: GateCommandRequest): Effect.Effect<GateCommandResult> =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const shell = yield* Effect.promise(scriptShell)
    if (shell === undefined) {
      return {
        exitCode: DID_NOT_RUN_EXIT_CODE,
        output: "No shell available to run deterministic gate commands.",
        durationMs: 0,
        timedOut: false,
      }
    }
    const timeoutMs = Math.max(1, request.timeoutSeconds) * 1000
    return yield* Effect.callback<GateCommandResult>((resume) => {
      let settled = false
      let closed = false
      let stopped = false
      let stdout: TailBuffer = { bytes: new Uint8Array(0), truncated: false }
      let stderr: TailBuffer = { bytes: new Uint8Array(0), truncated: false }

      const child = spawn(shell, ["-c", request.command], {
        cwd: request.cwd,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      })

      const stopChild = () => {
        if (closed || stopped) return
        stopped = true
        const pid = child.pid
        if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return
        if (process.platform === "win32") {
          if (child.exitCode === null && child.signalCode === null) killWindowsTree(pid)
          return
        }
        signalPosixGroup(pid, "SIGTERM")
        const forceKillTimer = setTimeout(() => {
          signalPosixGroup(pid, "SIGKILL")
        }, FORCE_KILL_AFTER_MS)
        forceKillTimer.unref?.()
      }

      const settle = (result: GateCommandResult) => {
        if (settled) return
        settled = true
        clearTimeout(timeoutTimer)
        resume(Effect.succeed(result))
      }

      const timeoutTimer = setTimeout(() => {
        stopChild()
        const captured = [decodeTail(stdout), decodeTail(stderr)].filter((part) => part.length > 0).join("\n")
        const message = `Gate timed out after ${request.timeoutSeconds}s`
        const output = captured.length > 0 ? truncateOutput(`${captured}\n${message}`, MAX_OUTPUT_BYTES) : message
        settle({
          exitCode: TIMED_OUT_EXIT_CODE,
          output,
          durationMs: Math.max(0, Date.now() - startedAt),
          timedOut: true,
        })
      }, timeoutMs)

      child.stdout.on("data", (chunk: Buffer) => {
        if (!settled) stdout = appendTailBytes(stdout, chunk, MAX_OUTPUT_BYTES)
      })

      child.stderr.on("data", (chunk: Buffer) => {
        if (!settled) stderr = appendTailBytes(stderr, chunk, MAX_OUTPUT_BYTES)
      })

      child.on("error", (error) => {
        closed = true
        settle({
          exitCode: DID_NOT_RUN_EXIT_CODE,
          output: truncateOutput(error.message, MAX_OUTPUT_BYTES),
          durationMs: Math.max(0, Date.now() - startedAt),
          timedOut: false,
        })
      })

      child.on("close", (code, signal) => {
        closed = true
        const combined = [decodeTail(stdout), decodeTail(stderr)].filter((part) => part.length > 0).join("\n")
        settle({
          exitCode: code ?? (signal ? 128 : DID_NOT_RUN_EXIT_CODE),
          output: truncateOutput(combined, MAX_OUTPUT_BYTES),
          durationMs: Math.max(0, Date.now() - startedAt),
          timedOut: false,
        })
      })

      return Effect.sync(() => {
        settled = true
        clearTimeout(timeoutTimer)
        stopChild()
      })
    })
  })

export const layer = Layer.succeed(GateExecutor, GateExecutor.of({ run }))

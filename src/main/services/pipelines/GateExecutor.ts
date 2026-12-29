import { Clock, Context, Duration, Effect, Layer, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { MAX_OUTPUT_BYTES, truncateOutput } from "../../../shared/pipeline.ts"
import { scriptShell } from "../../scriptShell.ts"

const TIMED_OUT_EXIT_CODE = 124
const DID_NOT_RUN_EXIT_CODE = -1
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

const drainTail = <E, R>(stream: Stream.Stream<Uint8Array, E, R>, maxBytes: number) =>
  stream.pipe(
    Stream.runFold(
      (): TailBuffer => ({ bytes: new Uint8Array(0), truncated: false }),
      (state, chunk) => appendTailBytes(state, chunk, maxBytes),
    ),
    Effect.map(decodeTail),
  )

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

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
      const timeout = Duration.seconds(Math.max(1, request.timeoutSeconds))
      const execution = Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(shell, ["-c", request.command], {
            cwd: request.cwd,
            stdin: "ignore",
            extendEnv: true,
            forceKillAfter: "3 seconds",
          }),
        )
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [drainTail(handle.stdout, MAX_OUTPUT_BYTES), drainTail(handle.stderr, MAX_OUTPUT_BYTES), handle.exitCode],
          { concurrency: "unbounded" },
        )
        const combined = [stdout, stderr].filter((part) => part.length > 0).join("\n")
        const finishedAt = yield* Clock.currentTimeMillis
        return {
          exitCode,
          output: truncateOutput(combined, MAX_OUTPUT_BYTES),
          durationMs: Math.max(0, finishedAt - startedAt),
          timedOut: false,
        }
      }).pipe(
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.map(Clock.currentTimeMillis, (finishedAt) => ({
              exitCode: TIMED_OUT_EXIT_CODE,
              output: `Gate timed out after ${request.timeoutSeconds}s`,
              durationMs: Math.max(0, finishedAt - startedAt),
              timedOut: true,
            })),
        }),
        Effect.catchCause((cause) =>
          Effect.map(Clock.currentTimeMillis, (finishedAt) => ({
            exitCode: DID_NOT_RUN_EXIT_CODE,
            output: truncateOutput(String(cause), MAX_OUTPUT_BYTES),
            durationMs: Math.max(0, finishedAt - startedAt),
            timedOut: false,
          })),
        ),
      )
      return yield* execution
    })

  return GateExecutor.of({ run })
})

export const layer = Layer.effect(GateExecutor, make)

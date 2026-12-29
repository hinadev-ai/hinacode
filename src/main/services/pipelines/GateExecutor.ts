import { Clock, Context, Duration, Effect, Layer, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { MAX_OUTPUT_BYTES, truncateOutput } from "../../../shared/pipeline.ts"
import { scriptShell } from "../../scriptShell.ts"

const TIMED_OUT_EXIT_CODE = 124
const DID_NOT_RUN_EXIT_CODE = -1
const TRUNCATION_MARKER = "... [truncated]\n"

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
  readonly text: string
  readonly truncated: boolean
}

const appendTail = (state: TailBuffer, chunk: string, maxBytes: number): TailBuffer => {
  if (chunk.length === 0) return state
  const budget = Math.max(0, maxBytes - TRUNCATION_MARKER.length)
  if (!state.truncated && state.text.length + chunk.length <= maxBytes) {
    return { text: state.text + chunk, truncated: false }
  }
  const combined = state.text + chunk
  return {
    text: combined.length <= budget ? combined : combined.slice(combined.length - budget),
    truncated: true,
  }
}

const drainTail = <E, R>(stream: Stream.Stream<Uint8Array, E, R>, maxBytes: number) =>
  Stream.decodeText(stream).pipe(
    Stream.runFold(
      (): TailBuffer => ({ text: "", truncated: false }),
      (state, chunk) => appendTail(state, chunk, maxBytes),
    ),
    Effect.map((state) => (state.truncated ? `${TRUNCATION_MARKER}${state.text}` : state.text)),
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

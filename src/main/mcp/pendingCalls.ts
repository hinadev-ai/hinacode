import { randomUUID } from "node:crypto"
import { Context, Effect, Fiber, Layer, Option } from "effect"
import { McpSchema } from "effect/ai"
import { stillRunning, stillWaiting } from "../../shared/agent.ts"
import { AgentRunner } from "../services/AgentRunner.ts"
import { callLimit } from "./callLimit.ts"

interface PendingCall {
  readonly threadId: string
  readonly tool: string
  readonly fiber: Fiber.Fiber<McpSchema.CallToolResult>
  readonly isAsking: () => boolean
}

export class PendingCalls extends Context.Service<
  PendingCalls,
  {
    readonly run: (
      threadId: string,
      tool: string,
      call: Effect.Effect<McpSchema.CallToolResult>,
      isAsking?: () => boolean,
    ) => Effect.Effect<McpSchema.CallToolResult>
    readonly wait: (threadId: string, callId: string) => Effect.Effect<Option.Option<McpSchema.CallToolResult>>
  }
>()("hinacode/mcp/PendingCalls") {}

export const layer = Layer.effect(
  PendingCalls,
  Effect.gen(function* () {
    const runner = yield* AgentRunner
    const scope = yield* Effect.scope
    const calls = new Map<string, PendingCall>()

    const drop = (callId: string, { fiber }: PendingCall) =>
      Effect.suspend(() => {
        calls.delete(callId)
        return Fiber.interrupt(fiber)
      })

    const keepUntilTurnEnds = (callId: string, call: PendingCall) =>
      Effect.gen(function* () {
        calls.set(callId, call)
        if (!(yield* runner.isBusy(call.threadId))) return
        yield* Effect.forkIn(Effect.andThen(runner.turnEnded(call.threadId), drop(callId, call)), scope)
      })

    const answer = (callId: string, call: PendingCall) =>
      Effect.gen(function* () {
        const result = yield* Effect.timeoutOption(Fiber.join(call.fiber), yield* callLimit)
        if (Option.isSome(result)) {
          calls.delete(callId)
          return result.value
        }
        if (!calls.has(callId)) yield* keepUntilTurnEnds(callId, call)
        const answered = call.isAsking() ? stillWaiting(call.tool, callId) : stillRunning(call.tool, callId)
        return new McpSchema.CallToolResult({
          content: [{ type: "text", text: answered }],
          isError: false,
        })
      })

    return PendingCalls.of({
      run: (threadId, tool, call, isAsking = () => false) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.flatMap(Effect.forkIn(call, scope), (fiber) => {
            const callId = randomUUID()
            const pending = { threadId, tool, fiber, isAsking }
            return restore(answer(callId, pending)).pipe(Effect.onInterrupt(() => drop(callId, pending)))
          }),
        ),
      wait: (threadId, callId) =>
        Effect.suspend(() => {
          const call = calls.get(callId)
          return call?.threadId === threadId
            ? Effect.asSome(answer(callId, call).pipe(Effect.onInterrupt(() => drop(callId, call))))
            : Effect.succeedNone
        }),
    })
  }),
)

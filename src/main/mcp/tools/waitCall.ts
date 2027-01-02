import { Effect, Option, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { outputText, WAIT_CALL_TOOL } from "../../../shared/agent.ts"
import { PendingCalls } from "../pendingCalls.ts"
import * as McpTool from "./tool.ts"

export const WaitCallTools = Toolkit.make(
  McpTool.make(WAIT_CALL_TOOL, {
    description:
      "Keep waiting for a hinacode tool call that answered `is still running`, such as `vm_hand_over` while the user signs in. Returns that call's result, or says again that it is still running: then call this again.",
    parameters: Schema.Struct({
      callId: Schema.String.annotate({ description: "The callId from the `is still running` answer." }),
    }),
  }).annotate(Tool.Readonly, true),
)

export const waitCallToolsLayer = WaitCallTools.toLayer(
  Effect.gen(function* () {
    const pending = yield* PendingCalls
    return WaitCallTools.of({
      [WAIT_CALL_TOOL]: ({ callId }) =>
        Effect.gen(function* () {
          const result = yield* pending.wait(yield* McpTool.CallingThread, callId)
          if (Option.isNone(result))
            return yield* Effect.fail({ message: `No call ${callId} is running in this turn.` })
          if (result.value.isError === true) return yield* Effect.fail({ message: outputText(result.value) })
          return result.value.content
        }),
    })
  }),
)

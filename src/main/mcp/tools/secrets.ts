import { Effect, Option, Schema } from "effect"
import { Toolkit } from "effect/ai"
import { AgentRunner } from "../../services/AgentRunner.ts"
import * as McpTool from "./tool.ts"

const SecretName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)).annotate({
  description:
    "Name the value is saved under, for example STRIPE_API_KEY. Letters, digits, dots, dashes and underscores.",
})

const envFlag = (name: string) => {
  const variable = name
    .replace(/\W/g, "_")
    .replace(/^(?=\d)/, "_")
    .toUpperCase()
  return variable === name ? name : `${variable}=${name}`
}

export const SecretTools = Toolkit.make(
  McpTool.make("request_secret", {
    description:
      "Ask the user for a secret (API key, token, password) instead of asking them to paste it into the chat. Call it as soon as you need one, or when the user asks how to give you one, instead of explaining. HinaCode shows them a masked input in this thread and keeps what they enter. You never get the value. The result is the command line that runs a program with the secret in an environment variable. Blocks until they answer or the turn ends.",
    parameters: Schema.Struct({
      name: SecretName,
      description: Schema.String.annotate({ description: "What the secret is for, shown to the user." }),
    }),
  }),
)

export const secretToolsLayer = SecretTools.toLayer(
  Effect.gen(function* () {
    const runner = yield* AgentRunner
    return SecretTools.of({
      request_secret: ({ name, description }) =>
        Effect.gen(function* () {
          const threadId = yield* McpTool.CallingThread
          const command = yield* runner.requestSecret(threadId, name, description)
          if (Option.isNone(command))
            return yield* Effect.fail({ message: `The user declined to provide secret "${name}".` })
          return `Saved secret "${name}". Run the command that needs it as '${command.value}' --env ${envFlag(name)} -- <command>`
        }),
    })
  }),
)

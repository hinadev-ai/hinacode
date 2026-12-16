import { Cache, Context, Duration, Effect, Exit, Layer, Option } from "effect"
import type { AgentAccount } from "../../../shared/agent.ts"
import { SAKANA_KEY_SECRET } from "../../../shared/providers.ts"
import { Secrets } from "../../services/Secrets.ts"
import { makeClaudeHarness } from "../claude/index.ts"
import { AgentError, type AgentProvider, type SessionInput } from "../provider.ts"
import { modelsOf, resolveConnection, sakanaLaunchEnv, sakanaModelInfos } from "./client.ts"

export class SakanaProvider extends Context.Service<SakanaProvider, AgentProvider>()("hinacode/SakanaProvider") {
  static readonly layer = Layer.effect(
    SakanaProvider,
    Effect.gen(function* () {
      const secrets = yield* Secrets

      const connection = Effect.map(secrets.get(SAKANA_KEY_SECRET), Option.getOrNull).pipe(
        Effect.flatMap((saved) => resolveConnection(saved)),
        Effect.mapError((error) => new AgentError({ provider: "sakana", message: error.message })),
      )

      const cachedModels = yield* Cache.makeWith(modelsOf, {
        capacity: 4,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(10) : Duration.zero),
      })

      const listModels = connection.pipe(
        Effect.flatMap((connected) => Cache.get(cachedModels, connected)),
        Effect.map(sakanaModelInfos),
        Effect.orElseSucceed(() => []),
      )

      const launchEnv = ({ model }: SessionInput) =>
        Effect.map(connection, (connected) => sakanaLaunchEnv(connected, { id: model }))

      const account = () =>
        connection.pipe(
          Effect.flatMap((connected) => Effect.as(modelsOf(connected), connected)),
          Effect.match({
            onFailure: (): AgentAccount => ({ type: "signedOut" }),
            onSuccess: (connected): AgentAccount =>
              connected.source === "cli" ? { type: "external", service: "Sakana CLI" } : { type: "apiKey" },
          }),
        )

      const harness = yield* makeClaudeHarness({ id: "sakana", listModels, launchEnv })
      return SakanaProvider.of({ ...harness, account, planLimits: () => Effect.succeed(null) })
    }),
  )
}

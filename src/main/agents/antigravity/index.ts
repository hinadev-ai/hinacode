import { execFile } from "node:child_process"
import { homedir } from "node:os"
import { promisify } from "node:util"
import { Context, Effect, Layer } from "effect"
import { providerInfo } from "../../../shared/providers.ts"
import { makeAcpProvider } from "../acp/index.ts"
import { installedBinary } from "../binary.ts"
import type { AgentProvider } from "../provider.ts"
import { readAntigravityPlanLimits } from "./limits.ts"
import { sessionToolFields } from "./toolCalls.ts"

const execFileAsync = promisify(execFile)

const binary = installedBinary("antigravity", providerInfo.antigravity.binary)

const deleteConversation = (sessionId: string) =>
  Effect.gen(function* () {
    const path = yield* binary
    yield* Effect.tryPromise(() =>
      execFileAsync(path, ["conversations", "clean", "--yes", sessionId], {
        cwd: homedir(),
        timeout: 30_000,
        killSignal: "SIGKILL",
      }),
    )
  }).pipe(Effect.ignore({ log: "Warn", message: `Antigravity kept probe conversation ${sessionId}` }))

export class AntigravityProvider extends Context.Service<AntigravityProvider, AgentProvider>()(
  "hinacode/AntigravityProvider",
) {
  static readonly layer = Layer.effect(
    AntigravityProvider,
    makeAcpProvider({
      id: "antigravity",
      args: ["acp"],
      env: {},
      loginCommand: "agy acp --login",
      account: binary.pipe(Effect.as({ type: "external", service: "Antigravity" } as const)),
      planLimits: readAntigravityPlanLimits(binary),
      forgetSession: deleteConversation,
      asksWithForms: true,
      sessionToolFields,
    }),
  )
}

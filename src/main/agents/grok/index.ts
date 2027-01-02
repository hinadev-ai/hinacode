import { execFile } from "node:child_process"
import { homedir } from "node:os"
import { promisify } from "node:util"
import { Context, Effect, Layer } from "effect"
import { providerInfo } from "../../../shared/providers.ts"
import { makeAcpProvider } from "../acp/index.ts"
import { installedBinary } from "../binary.ts"
import type { AgentProvider } from "../provider.ts"
import { grokDialect } from "./dialect.ts"

const execFileAsync = promisify(execFile)

const binary = installedBinary("grok", providerInfo.grok.binary)

const deleteSession = (sessionId: string) =>
  Effect.gen(function* () {
    const path = yield* binary
    yield* Effect.tryPromise(() =>
      execFileAsync(path, ["sessions", "delete", sessionId], {
        cwd: homedir(),
        timeout: 30_000,
        killSignal: "SIGKILL",
      }),
    )
  }).pipe(Effect.ignore({ log: "Warn", message: `Grok kept probe session ${sessionId}` }))

export class GrokProvider extends Context.Service<GrokProvider, AgentProvider>()("hinacode/GrokProvider") {
  static readonly layer = Layer.effect(
    GrokProvider,
    makeAcpProvider({
      id: "grok",
      // FIXME: without the flag Grok takes its mode from the user's config, where always-approve skips every approval
      args: ["--permission-mode", "default", "agent", "--no-leader", "stdio"],
      env: { GROK_DISABLE_AUTOUPDATER: "1" },
      loginCommand: "grok login",
      account: binary.pipe(Effect.as({ type: "external", service: "Grok" } as const)),
      forgetSession: deleteSession,
      dialect: grokDialect,
    }),
  )
}

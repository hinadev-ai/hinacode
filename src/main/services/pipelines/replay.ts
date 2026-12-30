import { join } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { Deferred, Effect, Layer, Stream } from "effect"
import type { AgentEvent, RunTurnInput } from "../../../shared/agent.ts"
import type { PushEvent } from "../../../shared/contract.ts"
import { AntigravityProvider } from "../../agents/antigravity/index.ts"
import { ClaudeProvider } from "../../agents/claude/index.ts"
import { CodexProvider } from "../../agents/codex/index.ts"
import { GrokProvider } from "../../agents/grok/index.ts"
import { MagpieProvider } from "../../agents/magpie/index.ts"
import { MuseProvider } from "../../agents/muse/index.ts"
import { OpencodeProvider } from "../../agents/opencode/index.ts"
import { PiProvider } from "../../agents/pi/index.ts"
import type { AgentProvider } from "../../agents/provider.ts"
import { SakanaProvider } from "../../agents/sakana/index.ts"
import * as Db from "../../db/client.ts"
import { McpCredentials, layer as credentialsLayer } from "../../mcp/credentials.ts"
import * as AgentAccounts from "../AgentAccounts.ts"
import * as AgentRunner from "../AgentRunner.ts"
import * as Artifacts from "../Artifacts.ts"
import * as Attachments from "../Attachments.ts"
import { Events } from "../Events.ts"
import * as Git from "../Git.ts"
import * as GitHub from "../GitHub.ts"
import * as Linear from "../Linear.ts"
import * as Messages from "../Messages.ts"
import * as Projects from "../Projects.ts"
import * as PullRequests from "../PullRequests.ts"
import * as RemoteServices from "../remoteServices/RemoteServices.ts"
import * as Scratch from "../Scratch.ts"
import * as Secrets from "../Secrets.ts"
import * as Settings from "../Settings.ts"
import * as SourceControl from "../SourceControl.ts"
import * as Terminals from "../Terminals.ts"
import * as ThreadNaming from "../ThreadNaming.ts"
import * as Threads from "../Threads.ts"
import * as ThreadSecrets from "../ThreadSecrets.ts"
import * as Worktrees from "../Worktrees.ts"
import {
  type GateCommandRequest,
  type GateCommandResult,
  GateExecutor,
  layer as liveGateLayer,
} from "./GateExecutor.ts"
import { layer as pipelinesLayer } from "./Pipelines.ts"

export type ScriptedTurn = (input: RunTurnInput) => Effect.Effect<ReadonlyArray<AgentEvent>>
export type ScriptedGate = (request: GateCommandRequest) => Effect.Effect<GateCommandResult>

export interface PipelineReplayOptions {
  readonly dataDir: string
  readonly dbPath?: string | undefined
  readonly pushes: Array<PushEvent>
  readonly turns?: ReadonlyArray<ScriptedTurn> | undefined
  readonly onTurn?: ScriptedTurn | undefined
  readonly onGate?: ScriptedGate | undefined
}

const makeReplayProvider = (
  id: AgentProvider["id"],
  nextTurn: (input: RunTurnInput) => Effect.Effect<ReadonlyArray<AgentEvent>>,
): AgentProvider => {
  const stopSignals = new Map<string, Deferred.Deferred<void>>()
  return {
    id,
    listModels: Effect.succeed([]),
    account: () => Effect.succeed({ type: "signedOut" }),
    planLimits: () => Effect.succeed(null),
    usage: () => Effect.succeed(null),
    listCommands: () => Effect.succeed([]),
    runTurn: (input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const stop = Deferred.makeUnsafe<void>()
          stopSignals.set(input.threadId, stop)
          const events = yield* Effect.raceFirst(
            nextTurn(input),
            Effect.as(Deferred.await(stop), [
              { type: "turn_failed", message: "Turn interrupted", stopped: true },
            ] as const),
          )
          stopSignals.delete(input.threadId)
          return Stream.fromIterable(events)
        }),
      ),
    steer: () => Effect.succeed(true),
    interrupt: (threadId) =>
      Effect.suspend(() => {
        const signal = stopSignals.get(threadId)
        return signal === undefined ? Effect.void : Effect.asVoid(Deferred.succeed(signal, undefined))
      }),
    respondApproval: () => Effect.succeed(false),
    respondQuestion: () => Effect.succeed(true),
    setAccessMode: () => Effect.void,
  }
}

const defaultTurn: ScriptedTurn = () =>
  Effect.succeed([{ type: "text_delta", text: "Done." }, { type: "turn_completed" }])

export const makePipelineReplayLayer = ({
  dataDir,
  dbPath = ":memory:",
  pushes,
  turns,
  onTurn,
  onGate,
}: PipelineReplayOptions) => {
  let turnIndex = 0
  const nextTurn: ScriptedTurn = (input) => {
    const scripted = turns?.[turnIndex]
    turnIndex += 1
    if (scripted !== undefined) return scripted(input)
    return (onTurn ?? defaultTurn)(input)
  }

  const secrets = ThreadSecrets.layer.pipe(Layer.provideMerge(Secrets.layer), Layer.provide(Secrets.noKeyring))
  const domain = Layer.mergeAll(
    Threads.layer.pipe(
      Layer.provideMerge(Scratch.layer(join(dataDir, "scratch"))),
      Layer.provideMerge(secrets),
      Layer.provide(Terminals.layer),
      Layer.provideMerge(Worktrees.layer),
      Layer.provideMerge(Projects.layer),
      Layer.provideMerge(AgentAccounts.layer),
      Layer.provideMerge(Settings.layer(dataDir)),
    ),
    Messages.layer,
    Attachments.layer(join(dataDir, "attachments")),
    Artifacts.layer(join(dataDir, "artifacts")),
    Linear.layer.pipe(Layer.provide(secrets)),
    Layer.effectDiscard(McpCredentials.use((credentials) => credentials.listening("http://127.0.0.1:1/mcp"))).pipe(
      Layer.provideMerge(credentialsLayer),
    ),
    RemoteServices.layer.pipe(Layer.provide(secrets)),
  )
  const agents = AgentRunner.layer.pipe(
    Layer.provideMerge(ThreadNaming.layer.pipe(Layer.provide(domain))),
    Layer.provideMerge(PullRequests.layer.pipe(Layer.provide(domain))),
    Layer.provideMerge(domain),
  )
  const gateLayer =
    onGate === undefined
      ? liveGateLayer
      : Layer.succeed(GateExecutor, GateExecutor.of({ run: (request) => onGate(request) }))

  return pipelinesLayer(join(dataDir, "pipeline-objects")).pipe(
    Layer.provideMerge(gateLayer),
    Layer.provideMerge(agents),
    Layer.provideMerge(SourceControl.layer),
    Layer.provide(
      Layer.mergeAll(
        Git.layer,
        GitHub.layer,
        Layer.succeed(ClaudeProvider, makeReplayProvider("claude", nextTurn)),
        Layer.succeed(CodexProvider, makeReplayProvider("codex", nextTurn)),
        Layer.succeed(MuseProvider, makeReplayProvider("muse", nextTurn)),
        Layer.succeed(OpencodeProvider, makeReplayProvider("opencode", nextTurn)),
        Layer.succeed(MagpieProvider, makeReplayProvider("magpie", nextTurn)),
        Layer.succeed(PiProvider, makeReplayProvider("pi", nextTurn)),
        Layer.succeed(AntigravityProvider, makeReplayProvider("antigravity", nextTurn)),
        Layer.succeed(SakanaProvider, makeReplayProvider("sakana", nextTurn)),
        Layer.succeed(GrokProvider, makeReplayProvider("grok", nextTurn)),
      ).pipe(
        Layer.provideMerge(Layer.succeed(Events, { publish: (event) => Effect.sync(() => void pushes.push(event)) })),
      ),
    ),
    Layer.provideMerge(Db.layer(dbPath)),
    Layer.provide(NodeServices.layer),
  )
}

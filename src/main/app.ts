import { join } from "node:path"
import { ProviderId } from "../shared/agent.ts"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, Layer, Option } from "effect"
import { AgentBinaries } from "./agents/binary.ts"
import * as ClaudeProvider from "./agents/claude/index.ts"
import { mockScenarios, usageLimitLayer } from "./agents/claude/mock.ts"
import { CodexProvider } from "./agents/codex/index.ts"
import { MuseProvider } from "./agents/muse/index.ts"
import { MagpieProvider } from "./agents/magpie/index.ts"
import { OpencodeProvider } from "./agents/opencode/index.ts"
import { AntigravityProvider } from "./agents/antigravity/index.ts"
import { PiProvider } from "./agents/pi/index.ts"
import { SakanaProvider } from "./agents/sakana/index.ts"
import { GrokProvider } from "./agents/grok/index.ts"
import * as AppConnections from "./apps/AppConnections.ts"
import * as AppServer from "./apps/server.ts"
import * as Db from "./db/client.ts"
import { answerAsksLayer } from "./environments/route.ts"
import { hubClaimsLayer } from "./services/devices/hubClaims.ts"
import * as Mcp from "./mcp/index.ts"
import { memoryGuardLayer } from "./memoryGuard.ts"
import { oneStartPerTurnLayer } from "./processStarts.ts"
import * as RemoteAccess from "./remote/access.ts"
import * as CliSocket from "./remote/cliSocket.ts"
import * as Peers from "./remote/peers.ts"
import * as Relay from "./remote/relay.ts"
import * as RemoteServer from "./remote/server.ts"
import { applyServeConfig, type ServeConfig } from "./serve.ts"
import type { PushEvent } from "../shared/contract.ts"
import * as AgentAccounts from "./services/AgentAccounts.ts"
import * as AgentLogins from "./services/AgentLogins.ts"
import * as SessionImports from "./services/SessionImports.ts"
import * as AgentRunner from "./services/AgentRunner.ts"
import * as ArtifactFeedback from "./services/ArtifactFeedback.ts"
import * as ArtifactInspector from "./services/ArtifactInspector.ts"
import * as Artifacts from "./services/Artifacts.ts"
import * as Attachments from "./services/Attachments.ts"
import * as Boat from "./services/boat/Boat.ts"
import * as Instabox from "./services/instabox/Instabox.ts"
import * as SandboxRecords from "./services/sandboxes/records.ts"
import * as SandboxKeeper from "./services/sandboxes/SandboxKeeper.ts"
import * as Placement from "./services/sandboxes/Placement.ts"
import * as Sandboxes from "./services/sandboxes/Sandboxes.ts"
import * as Settle from "./services/Settle.ts"
import * as Browser from "./services/Browser.ts"
import * as Routines from "./services/routines/Routines.ts"
import * as GateExecutor from "./services/pipelines/GateExecutor.ts"
import * as Pipelines from "./services/pipelines/Pipelines.ts"
import * as Scheduler from "./services/Scheduler.ts"
import * as ClientSettings from "./services/ClientSettings.ts"
import * as Deliveries from "./services/Deliveries.ts"
import * as Environments from "./services/Environments.ts"
import { type Events, makeEventsLayer } from "./services/Events.ts"
import * as Favicons from "./services/Favicons.ts"
import * as FileReceiver from "./services/FileReceiver.ts"
import * as FileSender from "./services/FileSender.ts"
import * as Files from "./services/Files.ts"
import * as Git from "./services/Git.ts"
import * as GitHub from "./services/GitHub.ts"
import * as SourceControl from "./services/SourceControl.ts"
import * as Linear from "./services/Linear.ts"
import * as Messages from "./services/Messages.ts"
import * as Ports from "./services/Ports.ts"
import * as ProjectWorkers from "./services/ProjectWorkers.ts"
import * as Bots from "./services/Bots.ts"
import * as Projects from "./services/Projects.ts"
import * as PullRequestGuides from "./services/PullRequestGuides.ts"
import * as PullRequestWatcher from "./services/PullRequestWatcher.ts"
import * as RelayAccount from "./services/RelayAccount.ts"
import * as RemoteServices from "./services/remoteServices/RemoteServices.ts"
import * as Scratch from "./services/Scratch.ts"
import * as MediaSources from "./services/MediaSources.ts"
import * as SharedFiles from "./services/SharedFiles.ts"
import * as Search from "./services/Search.ts"
import * as Secrets from "./services/Secrets.ts"
import * as Settings from "./services/Settings.ts"
import * as SystemResources from "./services/SystemResources.ts"
import * as Terminals from "./services/Terminals.ts"
import * as ThreadNaming from "./services/ThreadNaming.ts"
import * as Threads from "./services/Threads.ts"
import * as ThreadTransfer from "./services/ThreadTransfer.ts"
import * as TinyVm from "./services/tinyVm/TinyVm.ts"
import type { Updates } from "./services/Updates.ts"
import * as Worktrees from "./services/Worktrees.ts"
import { makeAndroidDriver } from "./services/devices/android.ts"
import { makeLimrunDriver } from "./services/devices/limrun.ts"
import { LIMRUN_API_KEY_SECRET } from "../shared/device.ts"
import { RemoteFeature } from "../shared/remote.ts"
import { devicesLayer } from "./services/devices/Devices.ts"
import { makeIosDriver } from "./services/devices/ios.ts"
import { simhelperSources } from "./services/devices/simhelperSources.ts"
import { appendStall } from "./stallLog.ts"
import { SpanLedger, traceLayer } from "./trace.ts"
import { STALL_MS, watchdogLayer } from "./watchdog.ts"

export interface AppOptions {
  readonly userData: string
  readonly sbxConfigPath: string
  readonly keyring: Layer.Layer<Secrets.Keyring>
  readonly updates: Layer.Layer<Updates, never, Events | Threads.Threads | Worktrees.Worktrees | Terminals.Terminals>
  readonly toWindows: (event: typeof PushEvent.Encoded) => void
  readonly serve?: ServeConfig
  readonly downloadsFolder?: string
  readonly artifactInspector?: Layer.Layer<ArtifactInspector.ArtifactInspector>
  readonly onSuspend?: (listener: () => void) => () => void
  readonly onResume?: (listener: () => void) => () => void
}

const simulatedClaude = (variable: "HINACODE_MOCK_AGENTS" | "HINACODE_MOCK_CLAUDE", env: NodeJS.ProcessEnv) => {
  const mode = env[variable]
  if (mode === undefined) return undefined
  const scenario = mockScenarios.find((candidate) => candidate === mode)
  if (scenario === undefined) throw new Error(`${variable} must be one of ${mockScenarios.join(", ")}`)
  if (!env["HINACODE_USER_DATA"]) throw new Error("Claude simulation requires HINACODE_USER_DATA")
  const resetMs = Number(env["HINACODE_MOCK_RESET_MS"] ?? 60000)
  if (!Number.isFinite(resetMs) || Math.abs(resetMs) > 3600000)
    throw new Error("HINACODE_MOCK_RESET_MS must be between -3600000 and 3600000")
  return usageLimitLayer(scenario, resetMs)
}

export const agentProviders = (env: NodeJS.ProcessEnv) => {
  const everyAgent = simulatedClaude("HINACODE_MOCK_AGENTS", env)
  if (everyAgent !== undefined)
    return {
      simulated: true,
      simulatedProviders: new Set(ProviderId.literals),
      layer: Layer.mergeAll(
        Layer.effect(
          CodexProvider,
          ClaudeProvider.ClaudeProvider.useSync((claude) => ({ ...claude, id: "codex" })),
        ),
        Layer.effect(
          MuseProvider,
          ClaudeProvider.ClaudeProvider.useSync((claude) => ({ ...claude, id: "muse" })),
        ),
        Layer.effect(
          OpencodeProvider,
          ClaudeProvider.ClaudeProvider.useSync((claude) => ({ ...claude, id: "opencode" })),
        ),
        Layer.effect(
          MagpieProvider,
          ClaudeProvider.ClaudeProvider.useSync((claude) => ({ ...claude, id: "magpie" })),
        ),
        Layer.effect(
          PiProvider,
          ClaudeProvider.ClaudeProvider.useSync((claude) => ({ ...claude, id: "pi" })),
        ),
        Layer.effect(
          AntigravityProvider,
          ClaudeProvider.ClaudeProvider.useSync((claude) => ({ ...claude, id: "antigravity" })),
        ),
        Layer.effect(
          SakanaProvider,
          ClaudeProvider.ClaudeProvider.useSync((claude) => ({ ...claude, id: "sakana" })),
        ),
        Layer.effect(
          GrokProvider,
          ClaudeProvider.ClaudeProvider.useSync((claude) => ({ ...claude, id: "grok" })),
        ),
      ).pipe(Layer.provideMerge(everyAgent)),
    }
  const claude = simulatedClaude("HINACODE_MOCK_CLAUDE", env)
  return {
    simulated: claude !== undefined,
    simulatedProviders: new Set<ProviderId>(claude === undefined ? [] : ["claude"]),
    layer: Layer.mergeAll(
      claude ?? ClaudeProvider.layer,
      CodexProvider.layer,
      MuseProvider.layer,
      OpencodeProvider.layer,
      MagpieProvider.layer,
      PiProvider.layer,
      AntigravityProvider.layer,
      SakanaProvider.layer,
      GrokProvider.layer,
    ),
  }
}

const linearLayer = (env: NodeJS.ProcessEnv) => {
  if (env["HINACODE_MOCK_LINEAR"] === undefined) return Linear.layer.pipe(Layer.provide(Secrets.layer))
  if (!env["HINACODE_USER_DATA"]) throw new Error("Linear simulation requires HINACODE_USER_DATA")
  return Linear.mockLayer
}

export const threadStore = (
  userData: string,
  settings: Layer.Layer<Settings.Settings, never, NodeServices.NodeServices>,
) => {
  const scratchRoot = Scratch.scratchRootOf(userData)
  const chats = Layer.effectDiscard(Projects.Projects.use((projects) => projects.ensureChats(join(userData, "chats"))))
  return Layer.mergeAll(
    Threads.layer.pipe(
      Layer.provideMerge(chats),
      Layer.provideMerge(
        Scratch.layer(scratchRoot, {
          privatePaths: [
            join(userData, "hinacode.sqlite*"),
            join(userData, "chromium", "**"),
            join(userData, "tiny-vm", "chromium-profile*"),
          ],
        }),
      ),
      Layer.provideMerge(Bots.layer(join(userData, "bots"))),
      Layer.provideMerge(Secrets.layer),
      Layer.provideMerge(Terminals.layer),
      Layer.provideMerge(Worktrees.layer),
      Layer.provideMerge(Projects.layer),
      Layer.provideMerge(AgentAccounts.layer),
      Layer.provideMerge(settings),
    ),
    Messages.layer,
    Attachments.layer(join(userData, "attachments"), {
      artifactsRoot: join(userData, "artifacts"),
      scratchRoot,
    }),
    Artifacts.layer(join(userData, "artifacts")),
  )
}

export const makeAppLayer = ({
  userData,
  sbxConfigPath,
  keyring,
  updates,
  toWindows,
  serve,
  downloadsFolder,
  artifactInspector = ArtifactInspector.unavailable,
  onSuspend,
  onResume,
}: AppOptions) => {
  const providers = agentProviders(process.env)
  const settings = Settings.layer(userData, Settings.defaultsFor(process.env))
  const binaries = Layer.effect(
    AgentBinaries,
    Effect.gen(function* () {
      const store = yield* Settings.Settings
      return {
        configured: store.get.pipe(
          Effect.map((current) => current.providerBinary),
          Effect.orElseSucceed(() => ({})),
        ),
        simulated: providers.simulatedProviders,
      }
    }),
  ).pipe(Layer.provide(settings))
  const spans = new SpanLedger(STALL_MS)
  const store = threadStore(userData, settings)
  const domain = Layer.mergeAll(
    store,
    MediaSources.layer.pipe(Layer.provide(store)),
    SharedFiles.layer.pipe(Layer.provide(store)),
    ClientSettings.layer(userData),
    artifactInspector,
    Search.layer,
    Files.layer,
  )
  const naming = providers.simulated
    ? Layer.effect(
        ThreadNaming.ThreadNaming,
        Effect.map(Threads.Threads, (threads) => ({
          nameFromPrompt: () => Effect.void,
          regenerateTitle: (threadId: string) => threads.get(threadId),
        })),
      )
    : ThreadNaming.layer
  const remoteAccess = RemoteAccess.layer.pipe(Layer.provide(Secrets.layer))
  const relayServiceUrl = process.env["HINACODE_RELAY_URL"] ?? Relay.DEFAULT_RELAY_SERVICE_URL
  const relay = Relay.layer({ serviceUrl: relayServiceUrl, cloudflaredDir: join(userData, "cloudflared") }).pipe(
    Layer.provide(Layer.mergeAll(remoteAccess, Secrets.layer)),
  )
  const boat = Boat.layer(process.env).pipe(Layer.provide(Secrets.layer))
  const tinyVm = TinyVm.layer({ configPath: sbxConfigPath, env: process.env }, join(userData, "tiny-vm"), {
    desktopRedirect: serve === undefined,
  }).pipe(Layer.provide(boat))
  const peers = Peers.layer.pipe(
    Layer.provideMerge(Environments.layer),
    Layer.provide(Layer.mergeAll(remoteAccess, Secrets.layer)),
  )
  const devices = Layer.unwrap(
    Effect.gen(function* () {
      const secrets = yield* Secrets.Secrets
      const limrunKey = () => Effect.runPromise(secrets.get(LIMRUN_API_KEY_SECRET).pipe(Effect.map(Option.getOrNull)))
      return devicesLayer({
        drivers: {
          ios: makeIosDriver({ cacheDir: join(userData, "devices"), sources: simhelperSources }),
          android: makeAndroidDriver(),
          limrun: makeLimrunDriver(limrunKey),
        },
        uploadsDir: join(userData, "devices", "uploads"),
      })
    }),
  ).pipe(Layer.provide(Secrets.layer))
  const transfers = FileSender.layer.pipe(
    Layer.provideMerge(
      downloadsFolder === undefined
        ? FileReceiver.layer
        : FileReceiver.layer.pipe(Layer.provide(Layer.succeed(FileReceiver.DownloadsFolder, () => downloadsFolder))),
    ),
    Layer.provide(Layer.mergeAll(peers, remoteAccess)),
  )
  const features = Layer.mergeAll(
    transfers,
    Mcp.credentialsLayer,
    RemoteServices.layer.pipe(Layer.provide(Secrets.layer)),
    Ports.layer,
    Browser.layer,
    SystemResources.layer,
    naming,
    remoteAccess,
    relay,
    AppConnections.layer.pipe(Layer.provide(remoteAccess)),
    tinyVm,
    peers,
    devices,
    linearLayer(process.env),
  ).pipe(Layer.provide(domain))
  const agents = Layer.mergeAll(ProjectWorkers.layer, Deliveries.layer).pipe(
    Layer.provideMerge(AgentRunner.layer.pipe(Layer.provideMerge(Layer.mergeAll(domain, features)))),
  )
  const relayAccount = RelayAccount.layer({ serviceUrl: relayServiceUrl }).pipe(Layer.provide(Secrets.layer))
  const services = Layer.mergeAll(
    ArtifactFeedback.layer,
    PullRequestWatcher.layer,
    providers.simulated ? PullRequestGuides.idleLayer : PullRequestGuides.layer,
    updates,
    Mcp.serverLayer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          Settle.layer,
          Routines.layer.pipe(Layer.provide(Scheduler.layer)),
          Pipelines.layer(join(userData, "pipeline-objects")).pipe(Layer.provide(GateExecutor.layer)),
        ),
      ),
    ),
    AgentLogins.layer(join(userData, "cache")),
    SessionImports.layer,
    AppConnections.followRelayLayer,
    Routines.followRelayLayer,
    AppServer.layer.pipe(Layer.provide(Secrets.layer)),
    process.env["HINACODE_MEMORY_GUARD"] === "0" ? Layer.empty : memoryGuardLayer,
  ).pipe(
    Layer.provideMerge(Placement.layer),
    Layer.provideMerge(
      Sandboxes.layer(process.env).pipe(
        Layer.provide(SandboxKeeper.layer),
        Layer.provide(SandboxRecords.layer),
        Layer.provide(Layer.mergeAll(boat, Instabox.layer(process.env).pipe(Layer.provide(Secrets.layer)))),
      ),
    ),
    Layer.provideMerge(ThreadTransfer.layer),
    Layer.provideMerge(relayAccount),
    Layer.provideMerge(agents),
  )
  const remoteFeatures = serve === undefined ? RemoteFeature : RemoteFeature.filter((feature) => feature !== "reveal")
  return Layer.mergeAll(
    RemoteServer.layer(remoteFeatures),
    CliSocket.layer(userData),
    answerAsksLayer,
    hubClaimsLayer,
  ).pipe(
    Layer.provideMerge(Layer.effectDiscard(serve ? applyServeConfig(serve) : Effect.void)),
    Layer.provideMerge(services),
    Layer.provide(providers.layer.pipe(Layer.provide(Layer.mergeAll(settings, Secrets.layer, binaries)))),
    Layer.provideMerge(binaries),
    Layer.provideMerge(SourceControl.layer),
    Layer.provideMerge(Layer.mergeAll(Git.layer, GitHub.layer, Favicons.layer)),
    Layer.provideMerge(makeEventsLayer(toWindows)),
    Layer.provide(Layer.mergeAll(Db.layer(join(userData, "hinacode.sqlite")), keyring)),
    Layer.provide(Layer.provideMerge(oneStartPerTurnLayer, NodeServices.layer)),
    Layer.provideMerge(
      watchdogLayer(spans, appendStall(join(userData, "stalls.ndjson")), undefined, { onSuspend, onResume }),
    ),
    Layer.provideMerge(traceLayer(process.env["HINACODE_TRACE"], spans)),
  )
}

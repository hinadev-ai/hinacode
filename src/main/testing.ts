import { dirname, join } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import type { ClaudeProvider } from "./agents/claude/index.ts"
import type { CodexProvider } from "./agents/codex/index.ts"
import type { MuseProvider } from "./agents/muse/index.ts"
import type { MagpieProvider } from "./agents/magpie/index.ts"
import type { OpencodeProvider } from "./agents/opencode/index.ts"
import type { AntigravityProvider } from "./agents/antigravity/index.ts"
import type { PiProvider } from "./agents/pi/index.ts"
import type { SakanaProvider } from "./agents/sakana/index.ts"
import type { GrokProvider } from "./agents/grok/index.ts"
import * as AppConnections from "./apps/AppConnections.ts"
import * as AppServer from "./apps/server.ts"
import * as Db from "./db/client.ts"
import { sendToWindows } from "./ipc.ts"
import { answerAsksLayer } from "./environments/route.ts"
import { hubClaimsLayer } from "./services/devices/hubClaims.ts"
import * as Mcp from "./mcp/index.ts"
import * as RemoteAccess from "./remote/access.ts"
import * as Peers from "./remote/peers.ts"
import { RemoteFeature } from "../shared/remote.ts"
import * as Relay from "./remote/relay.ts"
import * as RemoteServer from "./remote/server.ts"
import * as AgentAccounts from "./services/AgentAccounts.ts"
import * as AgentLogins from "./services/AgentLogins.ts"
import * as SessionImports from "./services/SessionImports.ts"
import * as AgentRunner from "./services/AgentRunner.ts"
import * as ArtifactFeedback from "./services/ArtifactFeedback.ts"
import * as ArtifactInspector from "./services/ArtifactInspector.ts"
import * as Artifacts from "./services/Artifacts.ts"
import * as Attachments from "./services/Attachments.ts"
import * as Browser from "./services/Browser.ts"
import { Routines } from "./services/routines/Routines.ts"
import * as ClientSettings from "./services/ClientSettings.ts"
import * as Boat from "./services/boat/Boat.ts"
import * as Instabox from "./services/instabox/Instabox.ts"
import * as SandboxRecords from "./services/sandboxes/records.ts"
import * as SandboxKeeper from "./services/sandboxes/SandboxKeeper.ts"
import * as Placement from "./services/sandboxes/Placement.ts"
import * as Sandboxes from "./services/sandboxes/Sandboxes.ts"
import * as Deliveries from "./services/Deliveries.ts"
import * as Environments from "./services/Environments.ts"
import { type Events, makeEventsLayer, type PushBroadcast, type WindowPush } from "./services/Events.ts"
import * as Favicons from "./services/Favicons.ts"
import * as FileReceiver from "./services/FileReceiver.ts"
import * as FileSender from "./services/FileSender.ts"
import * as Files from "./services/Files.ts"
import * as Git from "./services/Git.ts"
import * as GitHub from "./services/GitHub.ts"
import * as SourceControl from "./services/SourceControl.ts"
import * as Linear from "./services/Linear.ts"
import * as MediaSources from "./services/MediaSources.ts"
import * as SharedFiles from "./services/SharedFiles.ts"
import * as Messages from "./services/Messages.ts"
import * as Ports from "./services/Ports.ts"
import * as SystemResources from "./services/SystemResources.ts"
import * as ProjectWorkers from "./services/ProjectWorkers.ts"
import * as Bots from "./services/Bots.ts"
import * as Projects from "./services/Projects.ts"
import * as GateExecutor from "./services/pipelines/GateExecutor.ts"
import * as Pipelines from "./services/pipelines/Pipelines.ts"
import * as PullRequestGuides from "./services/PullRequestGuides.ts"
import * as RelayAccount from "./services/RelayAccount.ts"
import * as RoutinesModule from "./services/routines/Routines.ts"
import * as Scheduler from "./services/Scheduler.ts"
import * as RemoteServices from "./services/remoteServices/RemoteServices.ts"
import * as Scratch from "./services/Scratch.ts"
import * as Search from "./services/Search.ts"
import * as Secrets from "./services/Secrets.ts"
import * as Settings from "./services/Settings.ts"
import * as Settle from "./services/Settle.ts"
import * as Terminals from "./services/Terminals.ts"
import * as Threads from "./services/Threads.ts"
import * as ThreadTransfer from "./services/ThreadTransfer.ts"
import { ThreadNaming } from "./services/ThreadNaming.ts"
import * as TinyVm from "./services/tinyVm/TinyVm.ts"
import { unavailableDevicesLayer } from "./services/devices/unavailable.ts"
import { unsupported, Updates } from "./services/Updates.ts"
import * as Worktrees from "./services/Worktrees.ts"

const routinesStub = Layer.succeed(Routines, { webhookTarget: () => null } as unknown as typeof Routines.Service)
const updatesStub = Layer.succeed(Updates, unsupported("0.0.0"))

interface TestAppOptions {
  readonly providers: Layer.Layer<
    | ClaudeProvider
    | CodexProvider
    | MuseProvider
    | OpencodeProvider
    | MagpieProvider
    | PiProvider
    | AntigravityProvider
    | SakanaProvider
    | GrokProvider
  >
  readonly events?: Layer.Layer<Events | PushBroadcast | WindowPush>
  readonly relay?: Relay.RelayOptions
  readonly machines?: Layer.Layer<Environments.Environments>
  readonly realRoutines?: boolean
}

export const makeTestAppLayer = (
  dbPath: string,
  {
    providers,
    events = makeEventsLayer(sendToWindows),
    relay: relayOptions = {},
    realRoutines = false,
    machines,
  }: TestAppOptions,
) => {
  const store = Layer.mergeAll(
    Threads.layer.pipe(
      Layer.provideMerge(Scratch.layer(join(dirname(dbPath), "scratch"), { tmpRoot: join(dirname(dbPath), "tmp") })),
      Layer.provideMerge(Bots.layer(join(dirname(dbPath), "bots"))),
      Layer.provideMerge(Secrets.layer),
      Layer.provideMerge(Terminals.layer),
      Layer.provideMerge(Worktrees.layer),
      Layer.provideMerge(Projects.layer),
      Layer.provideMerge(AgentAccounts.layer),
      Layer.provideMerge(Settings.layer(dirname(dbPath))),
    ),
    Messages.layer,
    Attachments.layer(join(dirname(dbPath), "attachments"), { artifactsRoot: join(dirname(dbPath), "artifacts") }),
    Artifacts.layer(join(dirname(dbPath), "artifacts")),
  )
  const domain = Layer.mergeAll(
    store,
    MediaSources.layer.pipe(Layer.provide(store)),
    SharedFiles.layer.pipe(Layer.provide(store)),
    ClientSettings.layer(dirname(dbPath)),
    ArtifactInspector.unavailable,
    Search.layer,
    Files.layer,
  )
  const remoteAccess = RemoteAccess.layer.pipe(Layer.provide(Secrets.layer))
  const relay = Relay.layer(relayOptions).pipe(Layer.provide(Layer.mergeAll(remoteAccess, Secrets.layer)))
  const tinyVm = TinyVm.layer(
    { configPath: join(dirname(dbPath), "sbx", "config.json"), env: {} },
    join(dirname(dbPath), "tiny-vm"),
  )
  const linear = Linear.layer.pipe(Layer.provide(Secrets.layer))
  const peers = Peers.layer.pipe(
    Layer.provideMerge(Environments.layer),
    Layer.provide(Layer.mergeAll(remoteAccess, Secrets.layer)),
  )
  const transfers = FileSender.layer.pipe(
    Layer.provideMerge(
      FileReceiver.layer.pipe(
        Layer.provide(Layer.succeed(FileReceiver.DownloadsFolder, () => join(dirname(dbPath), "Downloads"))),
      ),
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
    remoteAccess,
    relay,
    AppConnections.layer.pipe(Layer.provide(remoteAccess)),
    tinyVm,
    linear,
    peers,
    unavailableDevicesLayer,
  ).pipe(Layer.provide(domain))
  const agents = Layer.mergeAll(
    machines === undefined ? ProjectWorkers.layer : ProjectWorkers.layer.pipe(Layer.provide(machines)),
    Deliveries.layer,
  ).pipe(
    Layer.provideMerge(
      AgentRunner.layer.pipe(
        Layer.provide(providers),
        Layer.provideMerge(
          Layer.succeed(ThreadNaming, {
            nameFromPrompt: () => Effect.void,
            regenerateTitle: () => Effect.die("unused"),
          }),
        ),
        Layer.provideMerge(Layer.mergeAll(domain, features)),
      ),
    ),
  )
  const logins = AgentLogins.layer(join(dirname(dbPath), "cache")).pipe(
    Layer.provide(Layer.mergeAll(providers, agents)),
  )
  const imports = SessionImports.layer.pipe(Layer.provide(Layer.mergeAll(providers, agents)))
  const environments = RelayAccount.layer({ serviceUrl: Relay.DEFAULT_RELAY_SERVICE_URL }).pipe(
    Layer.provide(Layer.mergeAll(Secrets.layer, agents)),
  )
  const transfer = ThreadTransfer.layer.pipe(Layer.provide(agents))
  const sandboxes = Sandboxes.layer({}).pipe(
    Layer.provide(SandboxKeeper.layer),
    Layer.provide(SandboxRecords.layer),
    Layer.provide(
      Layer.mergeAll(
        Boat.layer({}).pipe(Layer.provide(Secrets.layer)),
        Instabox.layer({}).pipe(Layer.provide(Secrets.layer)),
        environments,
        agents,
        transfer,
      ),
    ),
  )
  const placement = Placement.layer.pipe(Layer.provide(Layer.mergeAll(agents, sandboxes)))
  const routines = realRoutines
    ? RoutinesModule.layer.pipe(Layer.provide(Layer.mergeAll(agents, placement, Scheduler.layer)))
    : routinesStub
  const base = Layer.mergeAll(
    agents,
    sandboxes,
    placement,
    transfer,
    routines,
    Pipelines.layer(join(dirname(dbPath), "pipeline-objects")).pipe(
      Layer.provide(GateExecutor.layer),
      Layer.provide(agents),
    ),
    updatesStub,
    logins,
    imports,
    environments,
    PullRequestGuides.idleLayer,
    Settle.layer.pipe(Layer.provide(agents)),
    ArtifactFeedback.layer.pipe(Layer.provide(agents)),
  )
  const app = Layer.mergeAll(
    base,
    Mcp.serverLayer.pipe(Layer.provide(base)),
    AppServer.layer.pipe(Layer.provide(Layer.mergeAll(base, Secrets.layer))),
  )
  return Layer.mergeAll(RemoteServer.layer(RemoteFeature), answerAsksLayer, hubClaimsLayer).pipe(
    Layer.provideMerge(app),
    Layer.provideMerge(SourceControl.layer),
    Layer.provideMerge(Layer.mergeAll(Git.layer, GitHub.layer, Favicons.layer)),
    Layer.provideMerge(events),
    Layer.provideMerge(Db.layer(dbPath)),
    Layer.provide(Layer.mergeAll(NodeServices.layer, Secrets.noKeyring)),
  )
}

import { Context, Effect, Layer } from "effect"
import { McpSchema, Toolkit } from "effect/ai"
import { Devices } from "../../services/devices/Devices.ts"
import { TinyVm } from "../../services/tinyVm/TinyVm.ts"
import * as PendingCalls from "../pendingCalls.ts"
import { AgentTools, agentToolsLayer } from "./agents.ts"
import { registerArtifactTools } from "./artifacts.ts"
import { ProjectTools, projectToolsLayer } from "./projects.ts"
import { FileTools, fileToolsLayer } from "./files.ts"
import { DeviceTools, deviceToolsLayer } from "./devices.ts"
import { LinearTools, linearToolsLayer } from "./linear.ts"
import { PullRequestTools, pullRequestToolsLayer } from "./pullRequests.ts"
import { ReviewTools, reviewToolsLayer } from "./reviewChanges.ts"
import { ScriptTools, scriptToolsLayer } from "./runScript.ts"
import { RoutineTools, routineToolsLayer } from "./routines.ts"
import { SecretTools, secretToolsLayer } from "./secrets.ts"
import { TerminalTools, terminalToolsLayer } from "./terminals.ts"
import { ThreadTools, threadToolsLayer } from "./threads.ts"
import { VmTools, vmToolsLayer } from "./tinyVm.ts"
import * as McpTool from "./tool.ts"
import { WaitCallTools, waitCallToolsLayer } from "./waitCall.ts"

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tinyVm = yield* TinyVm
    const devices = yield* Devices
    yield* McpTool.register(
      Toolkit.merge(
        SecretTools,
        ThreadTools,
        ProjectTools,
        AgentTools,
        ReviewTools,
        PullRequestTools,
        LinearTools,
        TerminalTools,
        RoutineTools,
        FileTools,
        ScriptTools,
        WaitCallTools,
      ),
    )
    yield* registerArtifactTools
    yield* McpTool.register(
      VmTools,
      Context.make(McpSchema.EnabledWhen, () => tinyVm.enabled()),
    )
    yield* McpTool.register(
      DeviceTools,
      Context.make(McpSchema.EnabledWhen, () => devices.enabled()),
    )
  }),
).pipe(
  Layer.provide(
    Layer.mergeAll(
      secretToolsLayer,
      threadToolsLayer,
      projectToolsLayer,
      agentToolsLayer,
      reviewToolsLayer,
      pullRequestToolsLayer,
      linearToolsLayer,
      terminalToolsLayer,
      routineToolsLayer,
      vmToolsLayer,
      deviceToolsLayer,
      fileToolsLayer,
      scriptToolsLayer,
      waitCallToolsLayer,
    ),
  ),
  Layer.provide(PendingCalls.layer),
)

import { homedir } from "node:os"
import { Cause, Effect, Option, Schema } from "effect"
import { availableUpdates, installUpdate } from "./agents/updates.ts"
import { binaryStatuses } from "./agents/binary.ts"
import { bindKey, keyFor, probe } from "./agents/magpie/gateway.ts"
import { probe as probeSakana } from "./agents/sakana/client.ts"
import { MAGPIE_KEY_SECRET, SAKANA_KEY_SECRET } from "../shared/providers.ts"
import { AgentError } from "./agents/provider.ts"
import { compactMessage, previewTranscriptMessage, transcriptPage } from "../shared/compactTranscript.ts"
import { compactSubagentWork, previewSubagentWork } from "../shared/subagents.ts"
import { isSwitchedOff, isWiderAccess } from "../shared/domain.ts"
import { claimHolds, senderMayNotStart, stoppedSince } from "../shared/threadLifecycle.ts"
import { isUserMessageId } from "../shared/userMessageId.ts"
import type {
  NativeNotification,
  NotificationPermission,
  Opener,
  OpenerId,
  OpenTarget,
  PermissionRequestOutcome,
  OpenPullRequest,
  Project,
  PullRequestDetail,
  PullRequestListItem,
  Thread,
  TrayThreadItem,
  WorkspaceChoice,
} from "../shared/domain.ts"
import { type RpcEnvelope, type RpcMethod, RpcMethods, type RpcRequest, type RpcResponse } from "../shared/contract.ts"
import type { ArtifactExportRequest } from "../shared/artifact.ts"
import { type ArtifactSnapshot, withEntry } from "../shared/artifactShare.ts"
import type { BrowserProfile, BrowserTouch } from "../shared/browser.ts"
import {
  downloadProjectFile,
  downloadSharedFile,
  findSharedFile,
  localFileOf,
  readSharedChunk,
} from "./projectFileCopy.ts"
import { AgentAccounts } from "./services/AgentAccounts.ts"
import { AgentLogins } from "./services/AgentLogins.ts"
import { AgentRunner } from "./services/AgentRunner.ts"
import { ArtifactFeedback } from "./services/ArtifactFeedback.ts"
import { ArtifactInspector } from "./services/ArtifactInspector.ts"
import { Artifacts } from "./services/Artifacts.ts"
import { Attachments } from "./services/Attachments.ts"
import { Browser } from "./services/Browser.ts"
import { FileReceiver } from "./services/FileReceiver.ts"
import { FileSender } from "./services/FileSender.ts"
import {
  NotFoundError,
  ThreadAccessError,
  ThreadArchivedError,
  ThreadResetError,
  ThreadStoppedError,
  UnknownRootError,
} from "./services/errors.ts"
import { Messages, userMessageId } from "./services/Messages.ts"
import { ClientSettings } from "./services/ClientSettings.ts"
import { lowMemoryAtFirstTurn, Placement } from "./services/sandboxes/Placement.ts"
import { Sandboxes } from "./services/sandboxes/Sandboxes.ts"
import { Environments } from "./services/Environments.ts"
import { Events } from "./services/Events.ts"
import { Files } from "./services/Files.ts"
import { completeDirectory } from "./services/directoryCompletion.ts"
import { Git } from "./services/Git.ts"
import { Favicons } from "./services/Favicons.ts"
import { GitHub, pullRequestFiles } from "./services/GitHub.ts"
import { type RepositoryRoot, SourceControl } from "./services/SourceControl.ts"
import { codeHostOfUrl } from "../shared/codeHost.ts"
import { Routines } from "./services/routines/Routines.ts"
import { Pipelines } from "./services/pipelines/Pipelines.ts"
import { Linear } from "./services/Linear.ts"
import { AppConnections } from "./apps/AppConnections.ts"
import { McpCredentials } from "./mcp/index.ts"
import { botChat } from "./services/botChat.ts"
import { newThreadOptions, newThreadProvider } from "./services/newThread.ts"
import { Ports } from "./services/Ports.ts"
import { networkAddresses } from "./network.ts"
import { sshAccess, sshHostOf } from "./ssh.ts"
import type { SshEndpoint } from "./sshConfig.ts"
import { RemoteAccess } from "./remote/access.ts"
import { Relay } from "./remote/relay.ts"
import { Bots } from "./services/Bots.ts"
import { Deliveries } from "./services/Deliveries.ts"
import { Projects } from "./services/Projects.ts"
import { PullRequestGuides } from "./services/PullRequestGuides.ts"
import { PullRequests } from "./services/PullRequests.ts"
import { RelayAccount } from "./services/RelayAccount.ts"
import { MediaSources } from "./services/MediaSources.ts"
import { RemoteServices } from "./services/remoteServices/RemoteServices.ts"
import type { SharedFiles } from "./services/SharedFiles.ts"
import { Search } from "./services/Search.ts"
import { Secrets } from "./services/Secrets.ts"
import { Settings } from "./services/Settings.ts"
import { Settle } from "./services/Settle.ts"
import { SystemResources } from "./services/SystemResources.ts"
import { Terminals } from "./services/Terminals.ts"
import { Updates } from "./services/Updates.ts"
import { SessionImports } from "./services/SessionImports.ts"
import { randomName, Threads } from "./services/Threads.ts"
import { ThreadNaming } from "./services/ThreadNaming.ts"
import { TinyVm } from "./services/tinyVm/TinyVm.ts"
import { Devices } from "./services/devices/Devices.ts"
import { callHub } from "./services/devices/hub.ts"
import { Worktrees } from "./services/Worktrees.ts"

export type AppServices =
  | Deliveries
  | Messages
  | AgentAccounts
  | Bots
  | AppConnections
  | Sandboxes
  | Placement
  | AgentLogins
  | SessionImports
  | Projects
  | Threads
  | ThreadNaming
  | Worktrees
  | Settings
  | Settle
  | SystemResources
  | ClientSettings
  | Environments
  | AgentRunner
  | ArtifactFeedback
  | McpCredentials
  | PullRequests
  | PullRequestGuides
  | Search
  | Secrets
  | Ports
  | Terminals
  | Attachments
  | Artifacts
  | ArtifactInspector
  | Browser
  | Routines
  | Pipelines
  | Git
  | GitHub
  | SourceControl
  | Linear
  | Files
  | MediaSources
  | SharedFiles
  | FileReceiver
  | FileSender
  | Favicons
  | Updates
  | RemoteAccess
  | Relay
  | RelayAccount
  | RemoteServices
  | Events
  | TinyVm
  | Devices

export interface HandlerError {
  readonly _tag: string
  readonly message: string
}

export interface DesktopCalls {
  readonly show: Effect.Effect<void>
  readonly focus: Effect.Effect<void>
  readonly openPullRequestWindow: (threadId: string, url: string) => Effect.Effect<void>
  readonly openThreadWindow: (threadId: string) => Effect.Effect<void>
  readonly closeThreadWindow: (threadId: string) => Effect.Effect<void>
  readonly threadWindows: Effect.Effect<ReadonlyArray<string>>
  readonly setBadgeCount: (count: number) => Effect.Effect<void>
  readonly setColorScheme: (scheme: "dark" | "light" | "system") => Effect.Effect<void>
  readonly setWindowTitle: (title: string, representedFilename: string | null) => Effect.Effect<void>
  readonly syncTray: (payload: {
    readonly attentionCount: number
    readonly runningCount: number
    readonly items: ReadonlyArray<TrayThreadItem>
  }) => Effect.Effect<void>
  readonly emulateTouch: (webContentsId: number, enabled: boolean) => Effect.Effect<void>
  readonly touch: (webContentsId: number, touch: BrowserTouch) => Effect.Effect<void>
  readonly browserProfiles: Effect.Effect<ReadonlyArray<BrowserProfile>>
  readonly importBrowserProfile: (
    profile: RpcRequest<"browser.importProfile">,
  ) => Effect.Effect<RpcResponse<"browser.importProfile">, HandlerError>
  readonly reveal: (path: string) => Effect.Effect<void>
  readonly openers: Effect.Effect<ReadonlyArray<Opener>>
  readonly openWith: (path: string, opener: OpenerId) => Effect.Effect<void, HandlerError>
  readonly openRemoteWith: (
    host: SshEndpoint,
    target: Pick<OpenTarget, "path" | "kind">,
    opener: OpenerId,
  ) => Effect.Effect<void, HandlerError>
  readonly dragFile: (path: string) => Effect.Effect<void, HandlerError>
  readonly downloadsFolder: string
  readonly openExternal: (url: string) => Effect.Effect<void, HandlerError>
  readonly pickFolder: Effect.Effect<string | null>
  readonly pickFiles: Effect.Effect<ReadonlyArray<string>>
  readonly exportArtifact: (request: ArtifactExportRequest) => Effect.Effect<string | null, HandlerError>
  readonly openArtifactSnapshot: (snapshot: ArtifactSnapshot) => Effect.Effect<void, HandlerError>
  readonly notificationPermission: Effect.Effect<NotificationPermission>
  readonly askNotificationPermission: (title: string, body: string) => Effect.Effect<PermissionRequestOutcome>
  readonly showNotification: (request: NativeNotification) => Effect.Effect<boolean>
  readonly closeNotification: (threadId: string, questionId?: string) => Effect.Effect<void>
  readonly testNotification: (title: string, body: string) => Effect.Effect<boolean>
}

type Handlers = {
  readonly [M in RpcMethod]: (
    payload: RpcRequest<M>,
    desktop: DesktopCalls | null,
    byUser: boolean,
  ) => Effect.Effect<RpcResponse<M>, HandlerError, AppServices>
}

const rememberNewThreadOptions = (thread: Thread, { account }: { readonly account: boolean }) =>
  Effect.gen(function* () {
    if (yield* Threads.use((threads) => threads.started(thread.id))) return
    if ((yield* Projects.use((projects) => projects.get(thread.projectId))).kind === "bot") return
    const settings = yield* Settings.use((service) => service.get)
    const provider = thread.provider
    const remembersAccount =
      account && (yield* Threads.use((threads) => threads.projectAccount(thread, provider))) === null
    yield* Settings.use((service) =>
      service.set({
        defaultProvider: provider,
        defaultModel: { ...settings.defaultModel, [provider]: thread.model },
        defaultEffort: { ...settings.defaultEffort, [provider]: thread.effort },
        defaultFastMode: { ...settings.defaultFastMode, [provider]: thread.fastMode },
        defaultAccessMode: thread.accessMode,
        ...(remembersAccount && {
          defaultAccount: { ...settings.defaultAccount, [provider]: thread.accountId },
        }),
      }),
    )
  })

const rememberWorkspaceMode = (threadId: string, mode: WorkspaceChoice["mode"]) =>
  Effect.gen(function* () {
    const thread = yield* Threads.use((threads) => threads.get(threadId))
    const project = yield* Projects.use((projects) => projects.get(thread.projectId))
    const first = thread.worktreeId === null && !(yield* Threads.use((threads) => threads.started(threadId)))
    return first && project.kind === "folder"
      ? Settings.use((service) => service.set({ defaultWorkspaceMode: mode })).pipe(Effect.asVoid)
      : Effect.void
  })

const admit = (threadId: string, by: string | undefined) =>
  Effect.gen(function* () {
    if (by === undefined) return
    const thread = yield* Threads.use((threads) => threads.get(threadId))
    if (senderMayNotStart(thread, by) !== null)
      return yield* new AgentError({
        provider: thread.provider,
        message: "The user stopped this thread, or it keeps failing. Only the user can start it again.",
      })
  })

const allowTriesAgain = (threadId: string, by: string | undefined) =>
  Effect.gen(function* () {
    if (by !== undefined && !claimHolds(yield* Threads.use((threads) => threads.get(threadId)), by)) return
    yield* PullRequests.use((pullRequests) => pullRequests.resetCi(threadId))
    yield* Threads.use((threads) => threads.forgetFailures(threadId))
  })

const messageIdFrom = (by: string | undefined, byUser: boolean) =>
  by === undefined && byUser ? userMessageId : Effect.succeed(undefined)

const knownRoot = (root: string) =>
  Effect.gen(function* () {
    const projects = yield* Projects.use((service) => service.list)
    const worktrees = yield* Worktrees.use((service) => service.list)
    const known =
      projects.some((project) => project.rootPath === root) ||
      worktrees.some((worktree) => worktree.path === root && worktree.status !== "removed")
    if (!known) return yield* new UnknownRootError({ root })
    return root
  })

const toOpenPullRequest = ({ number, title, headRefName, author, status }: PullRequestListItem): OpenPullRequest => ({
  number,
  title,
  headRefName,
  author,
  isDraft: status === "draft",
})

const repositoryRoots = (project: Project): ReadonlyArray<RepositoryRoot> => [{ path: project.rootPath, folder: null }]

const announceThread = (thread: Thread) => Events.use((events) => events.publish({ type: "thread.updated", thread }))

const closeTerminals = (threadId: string) => Terminals.use((terminals) => terminals.closeThread(threadId))

const startGuideForHead = (detail: PullRequestDetail) =>
  codeHostOfUrl(detail.url) === "github" ? PullRequestGuides.use((guides) => guides.ensure(detail)) : Effect.void

const userWrote = (threadId: string, by: string | undefined) =>
  Effect.gen(function* () {
    yield* allowTriesAgain(threadId, by)
    if (by !== undefined) return
    const { projectId } = yield* Threads.use((threads) => threads.get(threadId))
    yield* Projects.use((projects) => projects.resetPeerCount(projectId))
  })

const reopen = (thread: Thread) =>
  thread.status === "archived"
    ? Effect.flatMap(
        Threads.use((threads) => threads.unarchive(thread.id)),
        announceThread,
      )
    : Effect.void

const prepareSend = (threadId: string, workspace: WorkspaceChoice | undefined) =>
  Effect.gen(function* () {
    const remember = yield* rememberWorkspaceMode(threadId, workspace?.mode ?? "local")
    yield* reopen(yield* Threads.use((threads) => threads.get(threadId)))
    return remember
  })

const sendMessage = (
  { threadId, prompt, attachments = [], workspace, by }: RpcRequest<"threads.send">,
  byUser: boolean,
) =>
  Effect.gen(function* () {
    yield* admit(threadId, by)
    yield* userWrote(threadId, by)
    const messageId = yield* messageIdFrom(by, byUser)
    const remember = yield* prepareSend(threadId, workspace)
    const lowMemory = yield* lowMemoryAtFirstTurn(threadId)
    yield* AgentRunner.use((runner) => runner.send(threadId, prompt, attachments, { workspace, messageId, lowMemory }))
    yield* remember
  })

const acceptMessage = (message: RpcRequest<"threads.deliver">, byUser: boolean) =>
  Effect.gen(function* () {
    const { id, threadId, text, seen } = message
    const messages = yield* Messages
    const threads = yield* Threads
    const deliveries = yield* Deliveries
    const runner = yield* AgentRunner
    if ((message.by !== undefined || !byUser) && isUserMessageId(id))
      return yield* new AgentError({ provider: "hinacode", message: "Only the user's own messages can have this id." })
    yield* admit(threadId, message.by)
    const refusal = Effect.gen(function* () {
      const thread = yield* threads.get(threadId)
      const { status, accessMode } = thread
      if (!message.reopen && status === "archived") return new ThreadArchivedError({ id: threadId })
      if (!message.reopen && seen !== null && !(yield* messages.hasUpTo(threadId, seen)))
        return new ThreadResetError({ id: threadId })
      const missedStop = stoppedSince(thread, message.stop) && !(yield* runner.isStopping(threadId))
      if (deliveries.isStopped(id) || missedStop) return new ThreadStoppedError({ id: threadId })
      return isWiderAccess(accessMode, message.access) ? new ThreadAccessError({ id: threadId }) : null
    })
    const refused = yield* refusal
    if (refused !== null) return yield* refused
    const when = refusal.pipe(
      Effect.map((reason) => reason === null),
      Effect.catchTag("NotFoundError", () => Effect.succeed(false)),
    )
    const staged = yield* Effect.forEach(message.files, (file) =>
      Attachments.use((service) => service.stage(threadId, file)),
    )
    const attachments = [...message.attachments, ...staged]
    const thread = yield* threads.get(threadId)
    const busy = yield* runner.isBusy(threadId)
    const started = yield* threads.started(threadId)
    const starts = !busy && !started
    const workspace = starts && thread.worktreeId === null ? message.workspace : undefined
    const refusedSince = yield* refusal
    if (refusedSince !== null) return yield* refusedSince
    const remember = starts ? yield* prepareSend(threadId, workspace) : Effect.void
    const lowMemory = yield* lowMemoryAtFirstTurn(threadId)
    if (!starts) yield* reopen(thread)
    const fromUser = message.by === undefined
    const accepted = yield* busy && started && message.steer
      ? runner.steerWhen({ threadId, text, attachments, messageId: id, when, orQueue: true, fromUser, lowMemory })
      : runner.queue(threadId, text, attachments, { messageId: id, when, workspace, fromUser, lowMemory })
    if (!accepted) return yield* (yield* refusal) ?? new ThreadResetError({ id: threadId })
    yield* userWrote(threadId, message.by).pipe(
      Effect.catch((error) => Effect.logWarning("could not reset the counts for a delivered message", error)),
    )
    yield* remember
  })

const handlers: Handlers = {
  "browser.open": (input) => Browser.use((browser) => browser.open(input)),
  "browser.command": (input) => Browser.use((browser) => browser.command(input)),
  "browser.frame": (input) => Browser.use((browser) => browser.frame(input)),
  "browser.close": (input) => Browser.use((browser) => browser.close(input)),
  "browser.emulateTouch": ({ webContentsId, enabled }, desktop) =>
    desktop?.emulateTouch(webContentsId, enabled) ?? Effect.void,
  "browser.touch": ({ webContentsId, ...touch }, desktop) => desktop?.touch(webContentsId, touch) ?? Effect.void,
  "browser.profiles": (_, desktop) => desktop?.browserProfiles ?? Effect.succeed([]),
  "browser.importProfile": (profile, desktop) =>
    desktop?.importBrowserProfile(profile) ?? Effect.succeed({ cookies: 0 }),
  "app.ready": (_, desktop) => desktop?.show ?? Effect.void,
  "app.focus": (_, desktop) => desktop?.focus ?? Effect.void,
  "windows.openPullRequest": ({ threadId, url }, desktop) =>
    desktop?.openPullRequestWindow(threadId, url) ?? Effect.void,
  "windows.openThread": ({ threadId }, desktop) => desktop?.openThreadWindow(threadId) ?? Effect.void,
  "windows.closeThread": ({ threadId }, desktop) => desktop?.closeThreadWindow(threadId) ?? Effect.void,
  "windows.threads": (_, desktop) => desktop?.threadWindows ?? Effect.succeed([]),
  "windows.addLineComment": ({ threadId, comment }) =>
    Events.use((events) => events.publish({ type: "thread.lineComment", threadId, comment })),
  "app.setBadgeCount": ({ count }, desktop) => desktop?.setBadgeCount(count) ?? Effect.void,
  "app.setColorScheme": (scheme, desktop) => desktop?.setColorScheme(scheme) ?? Effect.void,
  "app.setWindowTitle": ({ title, representedFilename }, desktop) =>
    desktop?.setWindowTitle(title, representedFilename) ?? Effect.void,
  "app.syncTray": (payload, desktop) => desktop?.syncTray(payload) ?? Effect.void,
  "projects.list": () => Projects.use((projects) => projects.listWithRepositories),
  "projects.create": (input) => Projects.use((projects) => projects.create(input)),
  "projects.createBot": (input) => Bots.use((bots) => bots.create(input)),
  "projects.clone": (input) => Projects.use((projects) => projects.clone(input)),
  "projects.cancelClone": ({ cloneId }) => Projects.use((projects) => projects.cancelClone(cloneId)),
  "projects.update": (input) =>
    Effect.gen(function* () {
      const project = yield* Projects.use((projects) => projects.update(input))
      if (project.kind === "bot" && input.name !== undefined) {
        const { id } = yield* botChat(project)
        yield* announceThread(yield* Threads.use((threads) => threads.update({ id, title: project.name })))
      }
      return project
    }),
  "projects.delete": ({ id }) =>
    Effect.gen(function* () {
      const threads = (yield* Threads.use((service) => service.list)).filter((thread) => thread.projectId === id)
      yield* Effect.forEach(threads, (thread) => closeTerminals(thread.id))
      yield* Projects.use((projects) => projects.remove(id))
      yield* Effect.forEach(threads, (thread) =>
        Events.use((events) => events.publish({ type: "thread.removed", id: thread.id })),
      )
    }),

  "threads.list": () => Threads.use((threads) => threads.list),
  "threads.sidechats": () => Threads.use((threads) => threads.sidechats),
  "threads.create": ({
    projectId,
    title,
    provider: chosenProvider,
    model,
    effort,
    accessMode,
    worktree,
    createdBy,
    ownerProjectId,
    projectBrief,
  }) =>
    Effect.gen(function* () {
      const provider = chosenProvider ?? (yield* newThreadProvider)
      const defaults =
        model === undefined ? yield* newThreadOptions(provider) : { model, effort: undefined, fastMode: undefined }
      const thread = yield* Threads.use((threads) =>
        threads.create({
          projectId,
          title: title ?? randomName(),
          provider,
          ...defaults,
          effort: effort ?? defaults.effort,
          accessMode,
          worktree,
          createdBy,
          ownerProjectId,
          projectBrief,
        }),
      )
      yield* Events.use((events) => events.publish({ type: "thread.updated", thread }))
      return thread
    }),
  "threads.draft": ({ projectId, ownerProjectId, projectBrief }) =>
    Effect.gen(function* () {
      const project = yield* Projects.use((projects) => projects.get(projectId))
      if (project.kind === "bot") return yield* botChat(project)
      const owner =
        typeof ownerProjectId === "string"
          ? yield* Projects.use((projects) => projects.get(ownerProjectId)).pipe(
              Effect.catchTag("NotFoundError", () => Effect.succeed(null)),
            )
          : null
      const provider = yield* newThreadProvider
      const options = owner?.threadModel ?? { provider, ...(yield* newThreadOptions(provider)) }
      const thread = yield* Threads.use((threads) =>
        threads.draft({ projectId, title: randomName(), ...options, ownerProjectId, projectBrief }),
      )
      yield* Events.use((events) => events.publish({ type: "thread.updated", thread }))
      return thread
    }),
  "threads.update": (input) =>
    Effect.gen(function* () {
      if (input.ownerProjectId !== undefined && input.ownerProjectId !== null) {
        const owner = yield* Projects.use((projects) => projects.get(input.ownerProjectId!)).pipe(
          Effect.catchTag("NotFoundError", () => Effect.succeed(null)),
        )
        if (owner !== null && owner.kind !== "bot") {
          return yield* new NotFoundError({ entity: "project", id: input.ownerProjectId })
        }
      }
      const { provider: switchTo } = input
      const thread =
        switchTo === undefined
          ? yield* Threads.use((threads) => threads.update(input))
          : yield* newThreadOptions(switchTo).pipe(
              Effect.flatMap((defaults) =>
                AgentRunner.use((runner) => runner.switchAgent({ ...defaults, ...input, provider: switchTo })),
              ),
            )
      if (input.accessMode !== undefined) {
        yield* AgentRunner.use((runner) => runner.setAccessMode(thread.id, thread.accessMode))
      }
      const { provider, model, effort, fastMode, accessMode } = input
      if ([provider, model, effort, fastMode, accessMode].some((option) => option !== undefined)) {
        yield* rememberNewThreadOptions(thread, { account: false })
      }
      yield* Events.use((events) => events.publish({ type: "thread.updated", thread }))
      return thread
    }),
  "threads.delete": ({ id, removeWorktree }) =>
    Threads.use((threads) => threads.sidechatOf(id)).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: (sidechat) => AgentRunner.use((runner) => runner.stop(sidechat.id)),
        }),
      ),
      Effect.andThen(AgentRunner.use((runner) => runner.stop(id))),
      Effect.andThen(closeTerminals(id)),
      Effect.andThen(Threads.use((threads) => threads.remove(id, { removeWorktree }))),
      Effect.andThen(Events.use((events) => events.publish({ type: "thread.removed", id }))),
      Effect.andThen(
        Attachments.use((attachments) => attachments.prune).pipe(
          Effect.catchCause((cause) => Effect.logWarning("attachment prune failed", cause)),
          Effect.forkDetach,
        ),
      ),
      Effect.asVoid,
    ),

  "threads.resumeAtReset": ({ id, enabled }) => AgentRunner.use((runner) => runner.resumeAtReset(id, enabled)),
  "threads.continue": ({ threadId, by }) =>
    Effect.gen(function* () {
      yield* admit(threadId, by)
      yield* allowTriesAgain(threadId, by)
      yield* AgentRunner.use((runner) => runner.continueInterrupted(threadId))
    }),
  "threads.switchAccount": ({ id, accountId, resend }) =>
    AgentRunner.use((runner) => runner.switchAccount(id, accountId, { resend: resend ?? false })).pipe(
      Effect.tap((thread) => rememberNewThreadOptions(thread, { account: true })),
    ),

  "worktrees.list": () => Worktrees.use((worktrees) => worktrees.list),
  "worktrees.create": (input) => Worktrees.use((worktrees) => worktrees.create(input)),
  "worktrees.remove": ({ id, deleteBranch }) => Worktrees.use((worktrees) => worktrees.remove(id, deleteBranch)),
  "worktrees.checkouts": () => Worktrees.use((worktrees) => worktrees.checkouts),
  "worktrees.checkoutState": ({ id }) => Worktrees.use((worktrees) => worktrees.checkoutState(id)),
  "worktrees.stopSetup": ({ id }) => Worktrees.use((worktrees) => worktrees.stopSetup(id)),
  "worktrees.retrySetup": ({ id }) => Worktrees.use((worktrees) => worktrees.retrySetup(id)),
  "worktrees.pullRequest": ({ id }) => Worktrees.use((worktrees) => worktrees.pullRequest(id)),
  "threads.changes": ({ threadId, scope }) => Threads.use((threads) => threads.changes(threadId, scope)),
  "threads.undoTurn": ({ threadId }) => Threads.use((threads) => threads.undoTurn(threadId)),
  "threads.rewind": (input) => AgentRunner.use((runner) => runner.rewind(input)),
  "threads.reset": ({ threadId }) => AgentRunner.use((runner) => runner.reset(threadId)),
  "threads.race": (input) =>
    Effect.flatMap(lowMemoryAtFirstTurn(input.threadId), (lowMemory) =>
      AgentRunner.use((runner) => runner.race({ ...input, lowMemory })),
    ),
  "threads.pickRaceWinner": ({ threadId }) => AgentRunner.use((runner) => runner.pickRaceWinner(threadId)),
  "threads.archive": ({ threadId, discardChanges }) =>
    Threads.use((threads) => threads.archive(threadId, { discardChanges })).pipe(Effect.tap(announceThread)),
  "threads.unarchive": ({ threadId }) =>
    Threads.use((threads) => threads.unarchive(threadId)).pipe(Effect.tap(announceThread)),
  "threads.settle": ({ threadId }) => Settle.use((settle) => settle.settle(threadId)).pipe(Effect.tap(announceThread)),
  "threads.unsettle": ({ threadId }) =>
    Threads.use((threads) => threads.unsettle(threadId)).pipe(Effect.tap(announceThread)),
  "threads.regenerateTitle": ({ threadId }) => ThreadNaming.use((naming) => naming.regenerateTitle(threadId)),
  "threads.fork": ({ threadId, messageId }) =>
    Threads.use((threads) => threads.fork(threadId, messageId)).pipe(Effect.tap(announceThread)),
  "sessions.listExternal": ({ projectId }) => SessionImports.use((imports) => imports.list(projectId)),
  "sessions.import": (input) => SessionImports.use((imports) => imports.import(input)).pipe(Effect.tap(announceThread)),
  "threads.sidechat": ({ threadId }) => Threads.use((threads) => threads.sidechat(threadId)),
  "projects.currentBranch": ({ id }) => Worktrees.use((worktrees) => worktrees.currentBranch(id)),
  "projects.defaultBranch": ({ id }) => Worktrees.use((worktrees) => worktrees.defaultBranch(id)),
  "projects.branches": ({ id }) => Worktrees.use((worktrees) => worktrees.branches(id)),
  "projects.takenBranches": ({ id }) => Worktrees.use((worktrees) => worktrees.takenBranches(id)),
  "projects.fetch": ({ id }) => Worktrees.use((worktrees) => worktrees.fetch(id)),
  "projects.pullRequests": ({ id }) =>
    Projects.use((projects) => projects.get(id)).pipe(
      Effect.flatMap(({ rootPath }) =>
        SourceControl.use((sourceControl) => sourceControl.pullRequests([{ path: rootPath, folder: null }])),
      ),
      Effect.map((groups) => groups.flatMap((group) => group.pullRequests).map(toOpenPullRequest)),
      Effect.catchTags({
        GitHubCliMissingError: () => Effect.succeed([]),
        GitHubSignedOutError: () => Effect.succeed([]),
        GitLabCliMissingError: () => Effect.succeed([]),
        GitLabSignedOutError: () => Effect.succeed([]),
      }),
    ),
  "projects.repositoryPullRequests": ({ id, fresh }) =>
    Projects.use((projects) => projects.get(id)).pipe(
      Effect.flatMap((project) =>
        SourceControl.use((sourceControl) => sourceControl.pullRequests(repositoryRoots(project), { fresh })),
      ),
    ),
  "projects.searchPullRequests": ({ id, query }) =>
    Effect.gen(function* () {
      const { rootPath } = yield* Projects.use((projects) => projects.get(id))
      const repository = yield* GitHub.use((github) => github.repository(rootPath))
      if (repository === null) return []
      return yield* GitHub.use((github) => github.searchPullRequests(repository, query))
    }).pipe(
      Effect.catchTags({
        GitHubCliMissingError: () => Effect.succeed([]),
        GitHubSignedOutError: () => Effect.succeed([]),
      }),
    ),
  "projects.icon": ({ id }) => Projects.use((projects) => projects.icon(id)),
  "projects.repoConfig": ({ id }) => Projects.use((projects) => projects.repoConfig(id)),
  "git.log": ({ root, limit = 200 }) => knownRoot(root).pipe(Effect.andThen(Git.use((git) => git.log(root, limit)))),
  "git.show": ({ root, hash }) => knownRoot(root).pipe(Effect.andThen(Git.use((git) => git.show(root, hash)))),
  "shell.reveal": ({ path }, desktop) => desktop?.reveal(path) ?? Effect.void,
  "shell.openers": (_, desktop) => desktop?.openers ?? Effect.succeed([]),
  "shell.openWith": ({ path, kind, environmentId, opener }, desktop) => {
    if (desktop === null) return Effect.void
    return environmentId === null
      ? desktop.openWith(path, opener)
      : Effect.flatMap(sshHostOf(environmentId), (host) => desktop.openRemoteWith(host, { path, kind }, opener))
  },
  "shell.dragFile": ({ root, path }, desktop) =>
    desktop ? localFileOf(root, path).pipe(Effect.flatMap(desktop.dragFile)) : Effect.void,
  "shell.download": ({ root, path }, desktop) =>
    desktop
      ? Effect.map(downloadProjectFile(root, path, desktop.downloadsFolder), (saved) => ({ path: saved }))
      : Effect.fail({ _tag: "DesktopOnly", message: "Downloads need the desktop app." }),

  "shell.downloadShared": (ref, desktop) =>
    desktop
      ? Effect.map(downloadSharedFile(ref, desktop.downloadsFolder), (path) => ({ path }))
      : Effect.fail({ _tag: "DesktopOnly", message: "Downloads need the desktop app." }),
  "settings.get": () => Settings.use((settings) => settings.get),
  "settings.set": (patch) => Settings.use((settings) => settings.set(patch)),
  "clientSettings.get": () => ClientSettings.use((settings) => settings.get),
  "clientSettings.set": (patch) => ClientSettings.use((settings) => settings.set(patch)),
  "environments.list": () => Environments.use((environments) => environments.list),
  "environments.add": (input) => Environments.use((environments) => environments.add(input)),
  "environments.remove": ({ id }) => Environments.use((environments) => environments.remove(id)),
  "environments.rename": ({ id, name }) => Environments.use((environments) => environments.rename(id, name)),
  "environments.reconnect": ({ id }) => Sandboxes.use((sandboxes) => sandboxes.reconnect(id)),
  "environments.confirmHost": ({ id, accepted }) =>
    Environments.use((environments) => environments.confirmHost(id, accepted)),
  "environments.repair": ({ id }) => Environments.use((environments) => environments.repair(id)),
  "sandboxes.list": () => Sandboxes.use((sandboxes) => sandboxes.list),
  "sandboxes.options": ({ provider }) => Sandboxes.use((sandboxes) => sandboxes.options(provider)),
  "sandboxes.act": ({ sandbox, action }) => Sandboxes.use((sandboxes) => sandboxes.act(sandbox, action)),
  "sandboxes.connect": (input) => Sandboxes.use((sandboxes) => sandboxes.connect(input)),
  "sandboxes.forThread": (input) => Sandboxes.use((sandboxes) => sandboxes.forThread(input)),
  "sandboxes.saveSnapshot": (input) => Sandboxes.use((sandboxes) => sandboxes.saveSnapshot(input)),
  "relayAccount.status": () => RelayAccount.use((account) => account.status),
  "relayAccount.signIn": (_, desktop) =>
    Effect.gen(function* () {
      const account = yield* RelayAccount
      const relay = yield* Relay
      const openInBrowser = (url: string) => Effect.ignore(desktop?.openExternal(url) ?? Effect.void)
      const status = yield* account.signIn({ openUrl: openInBrowser })
      if (status.state === "signedIn") yield* desktop?.focus ?? Effect.void
      if (status.state !== "signedIn" || (yield* relay.status).state !== "off") return status
      yield* relay.setup({
        onLink: (link) =>
          account
            .approveOwnLink(link.userCode)
            .pipe(Effect.flatMap((approved) => (approved ? Effect.void : openInBrowser(link.url)))),
      })
      return yield* account.sync
    }),
  "relayAccount.signOut": () =>
    Relay.use((relay) => relay.remove).pipe(Effect.andThen(RelayAccount.use((account) => account.signOut))),
  "relayAccount.sync": () => RelayAccount.use((account) => account.sync),
  "relayAccount.machines": () => RelayAccount.use((account) => account.machines),
  "relayAccount.setShown": (input) => RelayAccount.use((account) => account.setShown(input)),
  "relayAccount.removeMachine": (input) => RelayAccount.use((account) => account.removeMachine(input)),
  "artifactShares.get": ({ artifactId }) => RelayAccount.use((account) => account.shareLink(artifactId)),
  "artifactShares.publish": ({ artifactId, snapshot, lightEntry }) =>
    Effect.gen(function* () {
      const inspector = yield* ArtifactInspector
      const account = yield* RelayAccount
      const cover = yield* inspector.captureCover(withEntry(snapshot, lightEntry))
      return yield* account.publishShare(artifactId, cover === null ? snapshot : { ...snapshot, cover })
    }),
  "artifactShares.stop": ({ artifactId }) => RelayAccount.use((account) => account.stopSharing(artifactId)),
  "relay.useSelfHosted": (input) => Relay.use((relay) => relay.useSelfHosted(input)),
  "relay.stopSelfHosted": () => Relay.use((relay) => relay.stopSelfHosted),
  "appConnections.status": () => AppConnections.use((connections) => connections.status),
  "appConnections.start": () => AppConnections.use((connections) => connections.start),
  "appConnections.answer": (input) => AppConnections.use((connections) => connections.answer(input)),
  "appConnections.remove": ({ id }) => AppConnections.use((connections) => connections.remove(id)),
  "services.list": () => RemoteServices.use((services) => services.list),
  "services.add": (input) => RemoteServices.use((services) => services.add(input)),
  "services.signIn": ({ id }, desktop) =>
    RemoteServices.use((services) =>
      services.signIn({
        id,
        openUrl: (url) => desktop?.openExternal(url) ?? Effect.void,
        onSignedIn: desktop?.focus ?? Effect.void,
      }),
    ),
  "services.cancelSignIn": ({ id }) => RemoteServices.use((services) => services.cancelSignIn(id)),
  "services.signOut": ({ id }) => RemoteServices.use((services) => services.signOut(id)),
  "services.remove": ({ id }) => RemoteServices.use((services) => services.remove(id)),
  "services.check": ({ id }) => RemoteServices.use((services) => services.check(id)),
  "services.acceptReadOnly": ({ id, tool, digest }) =>
    RemoteServices.use((services) => services.acceptReadOnly(id, tool, digest)),
  "services.askAgain": ({ id, tool }) => RemoteServices.use((services) => services.askAgain(id, tool)),
  "notifications.permission": (_, desktop) => desktop?.notificationPermission ?? Effect.succeed("unknown" as const),
  "notifications.askPermission": ({ title, body }, desktop) =>
    desktop?.askNotificationPermission(title, body) ?? Effect.succeed("noAnswer" as const),
  "notifications.show": (request, desktop) => desktop?.showNotification(request) ?? Effect.succeed(false),
  "notifications.close": ({ threadId, questionId }, desktop) =>
    desktop?.closeNotification(threadId, questionId) ?? Effect.void,
  "notifications.test": ({ title, body }, desktop) => desktop?.testNotification(title, body) ?? Effect.succeed(false),

  "models.list": ({ provider }) => AgentRunner.use((runner) => runner.listModels(provider)),
  "agents.account": ({ provider, accountId, refresh }) =>
    AgentLogins.use((logins) => logins.account(provider, accountId, { refresh })),
  "agents.updates": () => (process.env["HINACODE_SKIP_AGENT_UPDATES"] ? Effect.succeed([]) : availableUpdates),
  "agents.update": ({ provider }) => installUpdate(provider),
  "agents.binaries": () => binaryStatuses,
  "magpie.test": ({ endpoint, key }) =>
    Effect.gen(function* () {
      const saved = key === null ? yield* Secrets.use((secrets) => secrets.get(MAGPIE_KEY_SECRET)) : Option.none()
      return yield* probe({ endpoint, key: key ?? keyFor(endpoint, Option.getOrNull(saved)) })
    }).pipe(Effect.mapError((error) => new AgentError({ provider: "magpie", message: error.message }))),
  "magpie.saveKey": ({ endpoint, key }) =>
    Secrets.use((secrets) =>
      Effect.gen(function* () {
        if (endpoint !== null && key !== null) return yield* secrets.set(MAGPIE_KEY_SECRET, bindKey(endpoint, key))
        const saved = Option.getOrNull(yield* secrets.get(MAGPIE_KEY_SECRET))
        if (keyFor(endpoint, saved) === null) yield* secrets.clear(MAGPIE_KEY_SECRET)
      }),
    ),
  "sakana.test": ({ key }) =>
    Effect.gen(function* () {
      const saved = key === null ? yield* Secrets.use((secrets) => secrets.get(SAKANA_KEY_SECRET)) : Option.none()
      return yield* probeSakana({ savedKey: Option.getOrNull(saved), typedKey: key })
    }).pipe(Effect.mapError((error) => new AgentError({ provider: "sakana", message: error.message }))),
  "limits.list": () => AgentRunner.use((runner) => runner.limits),
  "limits.refresh": (target) => AgentRunner.use((runner) => runner.refreshLimits(target)),
  "accounts.list": () => AgentAccounts.use((accounts) => accounts.list),
  "accounts.create": (input) => AgentAccounts.use((accounts) => accounts.create(input)),
  "accounts.rename": ({ id, name }) => AgentAccounts.use((accounts) => accounts.rename(id, name)),
  "accounts.delete": ({ id }) =>
    AgentRunner.use((runner) => runner.removeAccount(id)).pipe(
      Effect.tap(() => AgentLogins.use((logins) => logins.forget(id))),
    ),
  "commands.list": ({ threadId }) => AgentRunner.use((runner) => runner.listCommands(threadId)),
  "files.list": ({ threadId }) => Threads.use((threads) => threads.listFiles(threadId)),
  "search.threads": ({ query, limit }) => Search.use((search) => search.threads(query, limit)),
  "search.files": ({ threadId, query, limit }) => Search.use((search) => search.files(threadId, query, limit)),
  "media.check": ({ threadId, source, kind }) => MediaSources.use((media) => media.check(threadId, source, kind)),
  "media.read": ({ threadId, source, kind }) => MediaSources.use((media) => media.read(threadId, source, kind)),
  "sharedFiles.find": (ref) => findSharedFile(ref),
  "sharedFiles.open": (ref) => findSharedFile(ref),
  "sharedFiles.readChunk": ({ offset, ...ref }) => readSharedChunk(ref, offset),
  "fs.list": ({ root, path }) => Files.use((files) => files.list(root, path)),
  "fs.read": ({ root, path }) => Files.use((files) => files.read(root, path)),
  "fs.preview": ({ root, path }) => Files.use((files) => files.preview(root, path)),
  "fs.readChunk": ({ root, path, offset, length }) => Files.use((files) => files.readChunk(root, path, offset, length)),
  "fs.write": ({ root, path, content, expected }) => Files.use((files) => files.write(root, path, content, expected)),
  "fs.create": ({ root, path, kind }) => Files.use((files) => files.create(root, path, kind)),
  "fs.rename": ({ root, from, to }) => Files.use((files) => files.rename(root, from, to)),
  "fs.delete": ({ root, path }) => Files.use((files) => files.remove(root, path)),
  "fs.watch": ({ root, paths }) => Files.use((files) => files.watch(root, paths)),
  "fs.completeDirectory": ({ path }) => completeDirectory(path),
  "dialog.pickFolder": (_, desktop) => desktop?.pickFolder ?? Effect.succeed(null),

  "updates.status": () => Updates.use((updates) => updates.status),
  "updates.check": () => Updates.use((updates) => updates.check),
  "updates.install": () => Updates.use((updates) => updates.install),

  "threads.transcript": ({ threadId, compact = false, page }) =>
    AgentRunner.use((runner) => runner.transcript(threadId)).pipe(
      Effect.map((transcript) => {
        const messages = transcript.messages.map(compact ? compactMessage : previewTranscriptMessage)
        return page === undefined
          ? { ...transcript, messages }
          : { ...transcript, ...transcriptPage(messages, page.before) }
      }),
    ),
  "threads.todos": ({ threadId }) => AgentRunner.use((runner) => runner.todos(threadId)),
  "threads.toolOutput": (input) =>
    Effect.map(
      AgentRunner.use((runner) => runner.toolCall(input)),
      ({ output }) => output,
    ),
  "threads.send": (input, _, byUser) => sendMessage(input, byUser),
  "threads.place": (input) => Placement.use((placement) => placement.place(input)),
  "threads.steer": ({ threadId, text, attachments = [], by, queuedId }, _, byUser) =>
    Effect.gen(function* () {
      yield* admit(threadId, by)
      yield* userWrote(threadId, by)
      const keepsId = queuedId !== undefined && by === undefined && byUser
      const messageId = keepsId ? queuedId : yield* messageIdFrom(by, byUser)
      const lowMemory = yield* lowMemoryAtFirstTurn(threadId)
      yield* AgentRunner.use((runner) => runner.steer(threadId, text, attachments, { messageId, lowMemory }))
    }),
  "threads.queue": ({ threadId, text, attachments = [], by }, _, byUser) =>
    Effect.gen(function* () {
      yield* admit(threadId, by)
      yield* userWrote(threadId, by)
      const messageId = yield* messageIdFrom(by, byUser)
      const lowMemory = yield* lowMemoryAtFirstTurn(threadId)
      yield* AgentRunner.use((runner) =>
        runner.queue(threadId, text, attachments, { messageId, fromUser: true, lowMemory }),
      )
    }),
  "threads.unqueue": ({ threadId, id }) => AgentRunner.use((runner) => runner.unqueue(threadId, id)),
  "threads.schedule": ({ threadId, text, attachments = [], workspace, sendAt }, _, byUser) =>
    Effect.gen(function* () {
      yield* userWrote(threadId, undefined)
      const messageId = yield* messageIdFrom(undefined, byUser)
      yield* AgentRunner.use((runner) => runner.schedule({ threadId, text, attachments, workspace, sendAt, messageId }))
    }),
  "threads.deliver": (input, _, byUser) =>
    Deliveries.use((deliveries) => deliveries.once(input, acceptMessage(input, byUser))),
  "threads.reschedule": ({ threadId, id, sendAt }) =>
    AgentRunner.use((runner) => runner.reschedule(threadId, id, sendAt)),
  "threads.unschedule": ({ threadId, id }) => AgentRunner.use((runner) => runner.unschedule(threadId, id)),
  "threads.interrupt": ({ threadId, by }) =>
    Effect.gen(function* () {
      if (by === undefined) yield* Deliveries.use((deliveries) => deliveries.stop(threadId))
      yield* AgentRunner.use((runner) => runner.interrupt(threadId, by))
    }),
  "threads.warm": ({ threadId }) => AgentRunner.use((runner) => runner.warm(threadId)),
  "threads.reveal": ({ threadId }) => Events.use((events) => events.publish({ type: "thread.reveal", threadId })),
  "approvals.respond": ({ requestId, decision, note }, _, byUser) =>
    AgentRunner.use((runner) => runner.respondApproval(requestId, decision, note, byUser)),
  "questions.respond": ({ requestId, answers, by }, _, byUser) =>
    Effect.gen(function* () {
      const runner = yield* AgentRunner
      const threadId = yield* runner.askedIn(requestId)
      const isAnswered = Object.values(answers).some((given) => given.length > 0)
      if (threadId !== null && isAnswered) yield* userWrote(threadId, by)
      const isDelivered = yield* runner.respondQuestion(requestId, answers)
      if (isDelivered && threadId !== null && isAnswered && by === undefined && byUser)
        yield* Messages.use((messages) => messages.userAnswered(threadId))
      return isDelivered ? undefined : ("stale" as const)
    }),
  "secrets.respond": ({ requestId, value }) => AgentRunner.use((runner) => runner.respondSecret(requestId, value)),
  "secrets.attach": ({ threadId, name, value }) =>
    AgentRunner.use((runner) => runner.saveSecret(threadId, name, value)),

  "secrets.has": ({ name }) => Secrets.use((secrets) => secrets.has(name)),
  "secrets.storage": () => Secrets.use((secrets) => Effect.succeed(secrets.backend)),
  "secrets.set": ({ name, value }) => Secrets.use((secrets) => secrets.set(name, value)),
  "secrets.clear": ({ name }) => Secrets.use((secrets) => secrets.clear(name)),
  "subagents.list": ({ threadId }) => AgentRunner.use((runner) => runner.subagents(threadId)),
  "subagents.stop": ({ threadId, subagentId }) =>
    AgentRunner.use((runner) => runner.stopSubagent(threadId, subagentId)),
  "subagents.transcript": ({ threadId, callId, compact = true }) =>
    AgentRunner.use((runner) => runner.transcript(threadId)).pipe(
      Effect.map(({ messages }) => (compact ? compactSubagentWork : previewSubagentWork)(messages, callId)),
    ),
  "backgroundTasks.list": ({ threadId }) => AgentRunner.use((runner) => runner.backgroundTasks(threadId)),
  "backgroundTasks.stop": ({ threadId, taskId }) =>
    AgentRunner.use((runner) => runner.stopBackgroundTask(threadId, taskId)),
  "backgroundTasks.moveCommand": ({ threadId, callId }) =>
    AgentRunner.use((runner) => runner.moveCommandToBackground(threadId, callId)),
  "threads.usage": ({ threadId }) => AgentRunner.use((runner) => runner.usage(threadId)),
  "threads.contextBreakdown": ({ threadId }) => AgentRunner.use((runner) => runner.contextBreakdown(threadId)),
  "pullRequests.list": ({ threadId }) => PullRequests.use((pullRequests) => pullRequests.list(threadId)),
  "pullRequests.all": () => PullRequests.use((pullRequests) => pullRequests.listAll),
  "pullRequests.unlink": ({ threadId, url }) => PullRequests.use((pullRequests) => pullRequests.unlink(threadId, url)),
  "pullRequests.create": ({ threadId }) => PullRequests.use((pullRequests) => pullRequests.create(threadId)),
  "pullRequests.watch": ({ threadId, url }) => PullRequests.use((pullRequests) => pullRequests.watch(threadId, url)),
  "pullRequests.unwatch": ({ threadId, url }) =>
    PullRequests.use((pullRequests) => pullRequests.unwatch(threadId, url)),
  "github.auth": () => GitHub.use((github) => github.auth),
  "github.pullRequest": ({ url }) => SourceControl.use((sourceControl) => sourceControl.pullRequest(url)),
  "github.issue": ({ url }) => GitHub.use((github) => github.issue(url)),
  "github.pullRequestDetail": ({ url, fresh }) =>
    SourceControl.use((sourceControl) => sourceControl.pullRequestDetail(url, { fresh })).pipe(
      Effect.tap(startGuideForHead),
    ),
  "github.pullRequestFiles": ({ url }) =>
    GitHub.use((github) => github.pullRequestDiff(url)).pipe(Effect.flatMap(pullRequestFiles)),
  "pullRequestGuides.get": ({ url }) => PullRequestGuides.use((guides) => guides.get(url)),
  "pullRequestGuides.retry": ({ url }) => PullRequestGuides.use((guides) => guides.retry(url)),
  "github.merge": ({ url, method, head, auto }) =>
    SourceControl.use((sourceControl) => sourceControl.merge(url, method, { head, auto })),
  "github.disableAutoMerge": ({ url }) => SourceControl.use((sourceControl) => sourceControl.disableAutoMerge(url)),
  "github.pullRequestTimeline": ({ url }) =>
    SourceControl.use((sourceControl) => sourceControl.pullRequestTimeline(url)),
  "github.close": ({ url }) => SourceControl.use((sourceControl) => sourceControl.close(url)),
  "github.comment": ({ url, body }) => SourceControl.use((sourceControl) => sourceControl.comment(url, body)),
  "github.pullRequestCandidates": ({ url }) => GitHub.use((github) => github.pullRequestCandidates(url)),
  "github.editPullRequest": ({ url, edit }) => GitHub.use((github) => github.editPullRequest(url, edit)),
  "github.assetUrl": ({ id }) => GitHub.use((github) => github.assetUrl(id)),
  "github.fileContent": ({ url, ref, path }) => GitHub.use((github) => github.fileContent(url, ref, path)),
  "github.reviewComment": ({ url, comment }) => GitHub.use((github) => github.reviewComment(url, comment)),
  "github.review": ({ url, review, head }) => GitHub.use((github) => github.review(url, review, head)),
  "github.discardReview": ({ url }) => GitHub.use((github) => github.discardReview(url)),
  "github.deleteReviewComment": ({ url, commentId }) =>
    GitHub.use((github) => github.deleteReviewComment(url, commentId)),
  "github.replyToReviewThread": ({ url, threadId, body }) =>
    GitHub.use((github) => github.replyToReviewThread(url, threadId, body)),
  "github.resolveReviewThread": ({ url, threadId, resolved }) =>
    GitHub.use((github) => github.resolveReviewThread(url, threadId, resolved)),
  "linear.issues": () => Linear.use((linear) => linear.assignedIssues),
  "github.repository": ({ projectId }) =>
    Projects.use((projects) => projects.get(projectId)).pipe(
      Effect.flatMap(({ rootPath }) => GitHub.use((github) => github.repository(rootPath))),
    ),
  "links.favicon": ({ url }) => Favicons.use((favicons) => favicons.favicon(url)),
  "mcp.connection": ({ threadId }) => McpCredentials.use((mcp) => mcp.connectionFor(threadId)),
  "ports.list": ({ threadId }) => Ports.use((ports) => ports.listForThread(threadId)),
  "ports.kill": ({ pid }) => Ports.use((ports) => ports.kill(pid)),
  "terminal.open": (input) => Terminals.use((terminals) => terminals.open(input)),
  "terminal.write": ({ id, data }) => Terminals.use((terminals) => terminals.write(id, data)),
  "terminal.resize": ({ id, cols, rows }) => Terminals.use((terminals) => terminals.resize(id, cols, rows)),
  "terminal.close": ({ id }) => Terminals.use((terminals) => terminals.close(id)),
  "terminal.list": ({ threadId }) => Terminals.use((terminals) => terminals.list(threadId)),
  "terminal.attach": ({ id, since }) => Terminals.use((terminals) => terminals.attach(id, since)),

  "devices.list": () => Devices.use((devices) => devices.list()),
  "devices.checks": ({ hub }) =>
    hub === undefined ? Devices.use((devices) => devices.checks()) : callHub(hub, "devices.checks", {}),
  "devices.hubs": () =>
    Environments.use((environments) => environments.list).pipe(
      Effect.map(({ clouds }) =>
        clouds.filter(({ status }) => !isSwitchedOff(status)).map(({ id, name, status }) => ({ id, name, status })),
      ),
    ),
  "device.get": ({ threadId }) => Devices.use((devices) => devices.get(threadId)),
  "device.attach": ({ threadId, deviceId, client }) =>
    Devices.use((devices) => devices.attach(threadId, deviceId, client)),
  "device.create": ({ threadId, model, client, locale }) =>
    Devices.use((devices) => devices.create(threadId, model, client, locale)),
  "device.detach": ({ threadId, deviceId }) => Devices.use((devices) => devices.detach(threadId, deviceId)),
  "device.delete": ({ threadId, deviceId }) => Devices.use((devices) => devices.delete(threadId, deviceId)),
  "device.shutdown": ({ deviceId }) => Devices.use((devices) => devices.shutdown(deviceId)),
  "device.frame": (input) => Devices.use((devices) => devices.frame(input)),
  "device.stream": ({ threadId, deviceId }) => Devices.use((devices) => devices.stream(threadId, deviceId)),
  "device.command": (input) => Devices.use((devices) => devices.command(input)),
  "device.control": ({ threadId, deviceId, control }) =>
    Devices.use((devices) => devices.control(threadId, deviceId, control)),
  "device.pick": (input) => Devices.use((devices) => devices.pick(input)),
  "devices.claim": (input) => Devices.use((devices) => devices.claim(input)),
  "devices.release": ({ clientId }) => Devices.use((devices) => devices.release(clientId)),
  "devices.setup": ({ requirement }) => Devices.use((devices) => devices.setup(requirement)),
  "device.act": ({ threadId, device, action, input, client }) =>
    Devices.use((devices) => devices.act(threadId, device, action, input, client)),
  "device.look": ({ threadId, device, client }) =>
    Devices.use((devices) =>
      Effect.map(devices.screenshot(threadId, device, client), ({ frame, state, screen }) => ({
        frame,
        device: state.device,
        screen,
      })),
    ),
  "device.describe": ({ threadId, device, client }) =>
    Devices.use((devices) => devices.describe(threadId, device, client)),
  "device.launch": ({ threadId, device, app, client }) =>
    Devices.use((devices) => devices.launch(threadId, device, app, client)),
  "device.logs": (input) => Devices.use((devices) => devices.logs(input)),
  "device.clipboard": (input) => Devices.use((devices) => devices.clipboard(input)),
  "device.install.begin": (input) => Devices.use((devices) => devices.uploadBegin(input)),
  "device.install.path": (input) => Devices.use((devices) => devices.install(input)),
  "device.install.chunk": (input) => Devices.use((devices) => devices.uploadChunk(input)),
  "device.install.end": (input) => Devices.use((devices) => devices.uploadEnd(input)),
  "device.audio": (input) => Devices.use((devices) => devices.audio(input)),
  "device.screenshot.save": ({ threadId, dataUrl, name }) =>
    Attachments.use((attachments) => attachments.stage(threadId, { dataUrl, name })),
  "vm.get": ({ threadId }) => TinyVm.use((vm) => vm.get(threadId)),
  "vm.start": ({ threadId, ...choice }) => TinyVm.use((vm) => vm.start(threadId, choice)),
  "vm.stop": ({ threadId }) => TinyVm.use((vm) => vm.stop(threadId)),
  "vm.control": ({ threadId, control }) => TinyVm.use((vm) => vm.setControl(threadId, control)),
  "vm.host": () => TinyVm.use((vm) => vm.host),
  "vm.desktop.url": ({ threadId }) => TinyVm.use((vm) => vm.desktopUrl(threadId)).pipe(Effect.map((url) => ({ url }))),
  "vm.screen.open": ({ threadId, streamId }) => TinyVm.use((vm) => vm.openScreen(threadId, streamId)),
  "vm.screen.read": ({ streamId, offset }) => TinyVm.use((vm) => vm.readScreen(streamId, offset)),
  "vm.screen.send": ({ streamId, data }) => TinyVm.use((vm) => vm.sendScreen(streamId, data)),
  "vm.screen.close": ({ streamId }) => TinyVm.use((vm) => vm.closeScreen(streamId)),
  "vm.audio": ({ threadId, after, encoding }) => TinyVm.use((vm) => vm.audio(threadId, after, encoding)),
  "vm.files.drop": ({ threadId, paths }) => TinyVm.use((vm) => vm.dropFiles(threadId, paths)),
  "vm.profile.save": ({ threadId }) => TinyVm.use((vm) => vm.saveProfile(threadId)),
  "vm.screenshot.save": ({ threadId }) =>
    Effect.gen(function* () {
      const data = yield* TinyVm.use((vm) => vm.screenshot(threadId))
      return yield* Attachments.use((attachments) =>
        attachments.stage(threadId, {
          dataUrl: `data:image/png;base64,${Buffer.from(data).toString("base64")}`,
          name: "vm-screenshot.png",
        }),
      )
    }),

  "attachments.stage": ({ threadId, source }) => Attachments.use((attachments) => attachments.stage(threadId, source)),
  "attachments.read": ({ path }) => Attachments.use((attachments) => attachments.read(path)),
  "dialog.pickFiles": (_, desktop) => desktop?.pickFiles ?? Effect.succeed([]),

  "files.receive.begin": (input) => FileReceiver.use((receiver) => receiver.begin(input)),
  "files.receive.chunk": (input) => FileReceiver.use((receiver) => receiver.chunk(input)),
  "files.receive.end": (input) => FileReceiver.use((receiver) => receiver.end(input)),
  "files.receive.cancel": ({ id }) => FileReceiver.use((receiver) => receiver.cancel(id)),
  "fileTransfers.list": () => FileSender.use((sender) => sender.list),
  "fileTransfers.start": (input) => FileSender.use((sender) => sender.start(input)),
  "fileTransfers.retry": ({ id }) => FileSender.use((sender) => sender.retry(id)),
  "fileTransfers.cancel": ({ id }) => FileSender.use((sender) => sender.cancel(id)),
  "fileTransfers.dismiss": ({ id }) => FileSender.use((sender) => sender.dismiss(id)),

  "routines.list": () => Routines.use((routines) => routines.list),
  "artifacts.list": () => Artifacts.use((artifacts) => artifacts.list),
  "artifacts.file": ({ id, path }) => Artifacts.use((artifacts) => artifacts.preview(id, path)),
  "artifacts.preview": ({ id, scheme }) =>
    Effect.gen(function* () {
      const artifacts = yield* Artifacts
      const inspector = yield* ArtifactInspector
      return yield* artifacts.artifactPreview(id, scheme, (entry) => inspector.capturePreview(id, entry, scheme))
    }),
  "artifacts.delete": ({ id }) => Artifacts.use((artifacts) => artifacts.remove(id)),
  "artifacts.readDocument": ({ id }) => Artifacts.use((artifacts) => artifacts.readDocument(id)),
  "artifacts.saveDocument": (input) => Artifacts.use((artifacts) => artifacts.saveDocument(input)),
  "artifacts.addDocumentImage": (input) => Artifacts.use((artifacts) => artifacts.addDocumentImage(input)),
  "artifacts.createDocument": (input) => Artifacts.use((artifacts) => artifacts.createDocument(input)),
  "artifacts.createWhiteboard": (input) => Artifacts.use((artifacts) => artifacts.createWhiteboard(input)),
  "artifacts.readWhiteboard": ({ id }) => Artifacts.use((artifacts) => artifacts.readWhiteboard(id)),
  "artifacts.saveWhiteboard": (input) => Artifacts.use((artifacts) => artifacts.saveWhiteboard(input)),
  "artifacts.createSheet": (input) => Artifacts.use((artifacts) => artifacts.createSheet(input)),
  "artifacts.importSheet": (input) => Artifacts.use((artifacts) => artifacts.importSheet(input)),
  "artifacts.readSheet": ({ id }) => Artifacts.use((artifacts) => artifacts.readSheet(id)),
  "artifacts.saveSheet": (input) => Artifacts.use((artifacts) => artifacts.saveSheet(input)),
  "artifacts.feedback": ({ id }) => ArtifactFeedback.use((feedback) => feedback.feedback(id)),
  "artifacts.readData": (input) => Artifacts.use((artifacts) => artifacts.readData(input)),
  "artifacts.writeData": (input) => Artifacts.use((artifacts) => artifacts.writeData(input)),
  "artifacts.comment": (input) => ArtifactFeedback.use((feedback) => feedback.comment(input)),
  "artifacts.resolveComment": (input) => ArtifactFeedback.use((feedback) => feedback.resolveComment(input)),
  "artifacts.rename": ({ id, title }) => Artifacts.use((artifacts) => artifacts.rename(id, title)),
  "artifacts.setTheme": (theme) => ArtifactInspector.use((inspector) => inspector.setTheme(theme)),
  "artifacts.export": (request, desktop) => desktop?.exportArtifact(request) ?? Effect.succeed(null),
  "artifacts.openSnapshot": (snapshot, desktop) => desktop?.openArtifactSnapshot(snapshot) ?? Effect.void,
  "routines.create": (input) => Routines.use((routines) => routines.create(input)),
  "routines.update": (input) => Routines.use((routines) => routines.update(input)),
  "routines.delete": ({ id }) => Routines.use((routines) => routines.remove(id)),
  "routines.run": ({ id }) => Routines.use((routines) => routines.run(id, "manual", null)),
  "routines.runs": ({ id, limit }) => Routines.use((routines) => routines.runs(id, limit)),
  "routines.webhook": ({ id }) => Routines.use((routines) => routines.webhook(id)),
  "routines.rotateWebhookSecret": ({ id }) => Routines.use((routines) => routines.rotateWebhookSecret(id)),
  "pipelines.list": () => Pipelines.use((pipelines) => pipelines.list),
  "pipelines.create": (input) => Pipelines.use((pipelines) => pipelines.create(input)),
  "pipelines.update": (input) => Pipelines.use((pipelines) => pipelines.update(input)),
  "pipelines.delete": ({ id }) => Pipelines.use((pipelines) => pipelines.remove(id)),
  "pipelines.run": ({ id, input }) => Pipelines.use((pipelines) => pipelines.startRun(id, input)),
  "pipelines.runs": ({ limit }) => Pipelines.use((pipelines) => pipelines.listRuns({ limit })),
  "pipelines.attention": () => Pipelines.use((pipelines) => pipelines.attentionRuns),
  "pipelines.getRun": ({ id }) => Pipelines.use((pipelines) => pipelines.getRun(id)),
  "pipelines.decide": ({ id, stageRunId, decision }) =>
    Pipelines.use((pipelines) => pipelines.decide(id, stageRunId, decision)),
  "pipelines.cancelRun": ({ id }) => Pipelines.use((pipelines) => pipelines.cancelRun(id)),
  "pipelines.resumeRun": ({ id }) => Pipelines.use((pipelines) => pipelines.resumeRun(id)),
  "commands.forProject": ({ projectId, provider }) =>
    AgentRunner.use((runner) => runner.listProjectCommands(projectId, provider)),

  "network.addresses": () => Effect.sync(() => networkAddresses()),
  "network.ssh": () => Effect.sync(sshAccess),
  "system.resources": () =>
    Effect.gen(function* () {
      const projects = yield* Projects.use((service) => service.list)
      const { worktreeRoot } = yield* Settings.use((settings) => settings.get)
      const paths = [homedir(), ...projects.map((project) => project.rootPath), ...(worktreeRoot ? [worktreeRoot] : [])]
      return yield* SystemResources.use((resources) => resources.read(paths))
    }),
  "machines.list": () =>
    Effect.gen(function* () {
      const { identity } = yield* RemoteAccess
      const projects = yield* Projects.use((service) => service.list)
      return [{ ...identity, projectIds: projects.map((project) => project.id) }]
    }),
  "remote.status": () => RemoteAccess.use((remote) => remote.status),
  "remote.pairing": () => RemoteAccess.use((remote) => remote.pairing),
  "remote.resetPairing": () => RemoteAccess.use((remote) => remote.resetPairing),
  "remote.devices": () => RemoteAccess.use((remote) => remote.devices),
  "remote.devices.approve": ({ code }) => RemoteAccess.use((remote) => remote.approve(code)),
  "remote.devices.remove": ({ key }) => Relay.use((relay) => relay.removeDevice(key)),
}

export const RpcCall = Schema.Struct({
  method: Schema.Literals(Object.keys(RpcMethods) as [RpcMethod, ...Array<RpcMethod>]),
  payload: Schema.Unknown,
})

const decodeRpcCall = Schema.decodeUnknownEffect(RpcCall)

type CompiledCall = (
  payload: unknown,
  desktop: DesktopCalls | null,
  byUser: boolean,
) => Effect.Effect<unknown, HandlerError | Schema.SchemaError, AppServices>

const compiledCalls = new Map<RpcMethod, CompiledCall>()

const compileCall = <M extends RpcMethod>(method: M): CompiledCall => {
  const spec = RpcMethods[method]
  const handler: Handlers[M] = handlers[method]
  const decodeRequest = Schema.decodeUnknownEffect(spec.request)
  const encodeResponse = Schema.encodeEffect(spec.response)
  return (payload, desktop, byUser) =>
    decodeRequest(payload).pipe(
      Effect.flatMap((request) => handler(request, desktop, byUser)),
      Effect.flatMap(encodeResponse),
      Effect.withSpan(`rpc ${method}`),
    )
}

const call = (method: RpcMethod, payload: unknown, desktop: DesktopCalls | null, byUser: boolean) => {
  let invoke = compiledCalls.get(method)
  if (invoke === undefined) {
    invoke = compileCall(method)
    compiledCalls.set(method, invoke)
  }
  return invoke(payload, desktop, byUser)
}

export const dispatch = (
  raw: unknown,
  desktop: DesktopCalls | null,
  byUser = desktop !== null,
): Effect.Effect<RpcEnvelope<unknown>, never, AppServices> =>
  decodeRpcCall(raw).pipe(
    Effect.flatMap(({ method, payload }) => call(method, payload, desktop, byUser)),
    Effect.map((result) => ({ result })),
    Effect.catch((error: HandlerError) => Effect.succeed({ error: { tag: error._tag, message: error.message } })),
    Effect.catchCause((cause) =>
      Effect.logError("rpc defect", cause).pipe(
        Effect.as({ error: { tag: "Defect", message: Cause.pretty(cause).split("\n")[0] ?? "Unexpected error" } }),
      ),
    ),
  )

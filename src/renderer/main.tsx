import "./index.css"
import { RegistryContext } from "@effect/atom-react"
import { RouterProvider } from "@tanstack/react-router"
import { Effect } from "effect"
import { AsyncResult, AtomRegistry } from "effect/reactivity"
import { StrictMode, useEffect, useLayoutEffect } from "react"
import { createRoot } from "react-dom/client"
import { domMax, LazyMotion, MotionConfig } from "motion/react"
import { toast } from "sonner"
import type { SetupNotice } from "../shared/domain.ts"
import { DockBadge, handleNotificationAction, handleNotificationReply } from "./components/DockBadge.tsx"
import { ImageEditorHost } from "./components/imageEditor/ImageEditorHost.tsx"
import { Toaster } from "./components/ui/sonner.tsx"
import { TooltipProvider } from "./components/ui/tooltip.tsx"
import { applyAppearance, themes, useTheme } from "./lib/appearance.ts"
import { startLoafMonitor } from "./lib/loafMonitor.ts"
import { registry } from "./lib/registry.ts"
import { artifactsAtom, callPromise, clientSettingsAtom, onPushEvent, projectsAtom, settingsAtom } from "./lib/rpc.ts"
import { terminalExited, writeTerminal } from "./lib/terminalScreens.ts"
import { useClientSettings } from "./lib/settings.ts"
import { clearShownThreads, focusShownThread } from "./lib/shownThreads.ts"
import { windowRole } from "./lib/windowEntry.ts"
import { inBrowser } from "./lib/runtime.ts"
import { notifyPullRequestAlert, notifyThreadEvent, recordUnseenOutcome } from "./lib/threadNotifications.ts"
import { notifyDevicesChanged } from "./lib/deviceNotifications.ts"
import { m } from "./paraglide/messages.js"
import { router } from "./router.tsx"
import { pullRequestWindowRouter } from "./pullRequestWindowRouter.ts"
import { openArtifact, reloadThreadArtifact, useArtifacts } from "./stores/artifacts.ts"
import { reloadThreadTabs } from "./stores/panelTabs.ts"
import { ownsThread, useThreadWindows } from "./stores/threadWindows.ts"
import { useBackgroundTasks } from "./stores/backgroundTasks.ts"
import { useActivity } from "./stores/activity.ts"
import { reloadThreadDraft, useDrafts } from "./stores/drafts.ts"
import { useLocale } from "./stores/locale.ts"
import { useMessages } from "./stores/messages.ts"
import { loadMachines, machineChanged, startOutbox } from "./stores/outbox.ts"
import { usePullRequestGuides } from "./stores/pullRequestGuides.ts"
import { loadAllPullRequestsAtom, usePullRequests } from "./stores/pullRequests.ts"
import { useSubagents } from "./stores/subagents.ts"
import { useTerminals } from "./stores/terminals.ts"
import { errorMessage } from "./lib/errorMessage.ts"
import { openSidechat } from "./lib/sidechat.ts"
import { useDeviceActivity } from "./stores/deviceActivity.ts"
import { selectThread, useThreads } from "./stores/threads.ts"
import { reloadProjectPanel, useProjectPanels } from "./stores/projectPanels.ts"
import { reloadThreadSidePanelView, useUi } from "./stores/ui.ts"
import { useUnseen } from "./stores/unseen.ts"
import { useWorkspaceTabs } from "./stores/workspaceTabs.ts"
import { useWorktrees } from "./stores/worktrees.ts"

if (window.hinacode.liquidGlass) document.documentElement.dataset.glass = ""

const activeRouter = windowRole.kind === "pullRequest" ? pullRequestWindowRouter(windowRole.entry) : router
startLoafMonitor(() => activeRouter.state.location.pathname)

const setupNoticeMessage = {
  backgroundOutput: m.panel_setup_background_output,
  timedOut: m.panel_setup_timed_out,
  restoreFailed: m.panel_restore_failed,
} satisfies Record<SetupNotice, (inputs: { branch: string }) => string>

const mounted = Promise.withResolvers<void>()

function App() {
  const locale = useLocale((state) => state.locale)
  const { appearance } = useClientSettings()
  const theme = useTheme(appearance.theme)
  useLayoutEffect(() => applyAppearance(appearance, theme.id), [appearance, theme.id])
  const nativeScheme = themes[appearance.theme].scheme
  useEffect(() => {
    void callPromise("app.setColorScheme", nativeScheme)
  }, [nativeScheme])
  useLayoutEffect(() => {
    void callPromise("app.ready", undefined)
  }, [])
  useEffect(() => mounted.resolve(), [])
  // FIXME: Paraglide messages read the locale when called, so the tree remounts on locale change
  return (
    <LazyMotion features={domMax}>
      <MotionConfig reducedMotion="user">
        <TooltipProvider key={locale}>
          <RouterProvider router={activeRouter} />
          {windowRole.kind === "main" && <DockBadge />}
          {windowRole.kind !== "pullRequest" && <ImageEditorHost />}
          <Toaster position="top-right" offset={{ top: "3.5rem", right: "3.5rem" }} theme={theme.scheme} />
        </TooltipProvider>
      </MotionConfig>
    </LazyMotion>
  )
}

async function loadLists() {
  await Promise.all([
    callPromise("threads.list", undefined).then(useThreads.getState().replaceAll),
    callPromise("worktrees.list", undefined).then(useWorktrees.getState().replaceAll),
  ])
}

async function revealArtifact(threadId: string, id: string) {
  if (!ownsThread(threadId)) return
  registry.refresh(artifactsAtom)
  await Effect.runPromise(Effect.ignore(AtomRegistry.getResult(registry, artifactsAtom, { suspendOnWaiting: true })))
  const onScreen =
    router.matchRoute({ to: "/thread/$threadId", params: { threadId } }) !== false ||
    useProjectPanels.getState().visibleThreadId === threadId
  if (onScreen) openArtifact(threadId, id)
  else useArtifacts.getState().select(threadId, id)
}

onPushEvent((event) => {
  switch (event.type) {
    case "thread.updated":
      if (event.thread.status === "archived") useTerminals.getState().disposeThread(event.thread.id)
      return useThreads.getState().upsert(event.thread)
    case "thread.removed": {
      const sidechat = useThreads.getState().sidechats[event.id]
      if (sidechat !== undefined) {
        useDrafts.getState().discard(sidechat.id)
        useTerminals.getState().disposeThread(sidechat.id)
      }
      useDrafts.getState().discard(event.id)
      useTerminals.getState().disposeThread(event.id)
      useActivity.getState().forget(event.id)
      useUnseen.getState().clear(event.id)
      useWorkspaceTabs.getState().removeThread(event.id)
      useProjectPanels.getState().forget(event.id)
      useMessages.getState().unload(event.id)
      return useThreads.getState().remove(event.id)
    }
    case "message.created":
    case "message.updated":
      return useMessages.getState().receive(event)
    case "transcript.truncated":
      useActivity.getState().forget(event.threadId)
      useUnseen.getState().clear(event.threadId)
      return useMessages.getState().receive(event)
    case "transcript.lost":
      return void useMessages.getState().reload(event.threadId)
    case "device.agentAction":
      return useDeviceActivity.getState().markUnseen(event.threadId)
    case "thread.event": {
      useActivity.getState().receive(event.threadId, event.event)
      useMessages.getState().receive(event)
      if (!ownsThread(event.threadId)) return
      recordUnseenOutcome(event.threadId, event.event)
      const settings = AsyncResult.getOrElse(registry.get(clientSettingsAtom), () => null)
      return settings && notifyThreadEvent(event.threadId, event.event, settings.notifications)
    }
    case "worktree.updated":
      return useWorktrees.getState().upsert(event.worktree)
    case "worktree.setupLog":
      return useWorktrees.getState().appendSetupLog(event.id, event.chunk)
    case "worktree.setupNotice":
      return toast.warning(setupNoticeMessage[event.notice]({ branch: event.branch }))
    case "thread.pullRequests": {
      usePullRequests.getState().replace(event.threadId, event.links)
      if (event.alert === undefined || !ownsThread(event.threadId)) return
      const settings = AsyncResult.getOrElse(registry.get(clientSettingsAtom), () => null)
      return settings && notifyPullRequestAlert(event.threadId, event.alert, settings.notifications)
    }
    case "thread.reveal":
      if (windowRole.kind !== "main") return
      if (!ownsThread(event.threadId)) return void callPromise("windows.openThread", { threadId: event.threadId })
      if (router.matchRoute({ to: "/thread/$threadId", params: { threadId: event.threadId } }) !== false)
        useUi.setState({ sidePanelExpanded: false })
      if (!focusShownThread(event.threadId))
        void router.navigate({ to: "/thread/$threadId", params: { threadId: event.threadId } })
      return void callPromise("app.focus", undefined)
    case "artifact.opened":
      return void revealArtifact(event.threadId, event.id)
    case "notification.reply":
      return void mounted.promise.then(() =>
        ownsThread(event.threadId) ? handleNotificationReply(event.threadId, event.reply, event.questionId) : undefined,
      )
    case "notification.action":
      if (!ownsThread(event.threadId)) return
      return handleNotificationAction(event.threadId, event.actionIndex)
    case "thread.lineComment":
      if (!ownsThread(event.threadId)) return
      return useDrafts.getState().addComment(event.threadId, event.comment)
    case "pullRequest.guide":
      return usePullRequestGuides.getState().replace(event.url, event.state)
    case "thread.subagents":
      return useSubagents.getState().replace(event.threadId, event.subagents)
    case "thread.backgroundTasks":
      return useBackgroundTasks.getState().replace(event.threadId, event.tasks)
    case "terminal.data":
      return writeTerminal(event.id, event.data, event.offset)
    case "terminal.exited":
      terminalExited(event.id, event.exitCode)
      return useTerminals.getState().markExited(event.id, event.exitCode)
    case "terminal.updated":
      return useTerminals.getState().replaceSession(event.session)
    case "environment.status":
      if (windowRole.kind !== "pullRequest") machineChanged(event.id, event.status)
      if (event.status !== "connected") return
      registry.refresh(projectsAtom)
      registry.refresh(loadAllPullRequestsAtom)
      reloadTranscripts(event.id)
      refreshSidechats(event.id)
      reattachTerminals(event.id)
      return void loadLists()
    case "environments.changed":
      if (windowRole.kind !== "pullRequest")
        loadMachines().catch((cause: unknown) => console.error("Could not list machines", cause))
      registry.refresh(projectsAtom)
      return void loadLists()
    case "projects.changed":
      return registry.refresh(projectsAtom)
    case "windows.threads":
      if (windowRole.kind !== "main") return
      for (const threadId of useThreadWindows.getState().replace(event.threadIds)) {
        reloadThreadDraft(threadId)
        reloadThreadTabs(threadId)
        reloadThreadSidePanelView(threadId)
        reloadProjectPanel(threadId)
        reloadThreadArtifact(threadId)
        const sidechat = useThreads.getState().sidechats[threadId]
        if (sidechat !== undefined) reloadThreadDraft(sidechat.id)
      }
      return
    case "remote.devices.changed": {
      if (windowRole.kind !== "main") return
      const settings = AsyncResult.getOrElse(registry.get(clientSettingsAtom), () => null)
      return settings && notifyDevicesChanged(event, settings.notifications)
    }
  }
})

const isOnCloud = (environmentId: string) => {
  const projects = AsyncResult.getOrElse(registry.get(projectsAtom), () => [])
  const onCloud = new Set(
    projects.filter((project) => project.environmentId === environmentId).map((project) => project.id),
  )
  const threads = useThreads.getState()
  return (threadId: string) => onCloud.has(selectThread(threadId)(threads)?.projectId ?? "")
}

const reloadTranscripts = (environmentId: string) => {
  const onCloud = isOnCloud(environmentId)
  const { byThread, reload } = useMessages.getState()
  for (const threadId of Object.keys(byThread)) {
    if (onCloud(threadId)) void reload(threadId)
  }
}

const refreshSidechats = (environmentId: string) => {
  const onCloud = isOnCloud(environmentId)
  for (const parentId of Object.keys(useThreads.getState().sidechats)) {
    if (onCloud(parentId))
      openSidechat(parentId).catch((cause: unknown) =>
        console.error(`Could not refresh a side chat: ${errorMessage(cause)}`),
      )
  }
}

const reattachTerminals = (environmentId: string) => {
  const onCloud = isOnCloud(environmentId)
  const { byThreadId, attach } = useTerminals.getState()
  for (const [threadId, terminals] of Object.entries(byThreadId)) {
    if (onCloud(threadId)) for (const session of terminals.sessions) void attach(session.id)
  }
}

if (windowRole.kind !== "pullRequest") startOutbox()
if (windowRole.kind === "main") clearShownThreads()

const [settings] = await Promise.all([
  Effect.runPromise(AtomRegistry.getResult(registry, clientSettingsAtom)),
  loadLists(),
  Effect.runPromise(Effect.ignore(AtomRegistry.getResult(registry, settingsAtom(null)))),
  windowRole.kind === "main" && !inBrowser()
    ? callPromise("windows.threads", undefined)
        .then(useThreadWindows.getState().replace)
        .catch((cause: unknown) => console.error(`Could not list thread windows: ${errorMessage(cause)}`))
    : undefined,
])
await useLocale.getState().apply(settings.locale)
applyAppearance(settings.appearance)
const root = document.getElementById("root")
if (!root) throw new Error("#root is missing from index.html")

createRoot(root).render(
  <StrictMode>
    <RegistryContext.Provider value={registry}>
      <App />
    </RegistryContext.Provider>
  </StrictMode>,
)

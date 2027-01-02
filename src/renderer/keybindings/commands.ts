import { detectPlatform, formatForDisplay, type Hotkey, normalizeHotkey, validateHotkey } from "@tanstack/react-hotkeys"
import type { RouterHistory, useNavigate } from "@tanstack/react-router"
import { Effect } from "effect"
import { AsyncResult, AtomRegistry } from "effect/reactivity"
import type { RpcRequest } from "../../shared/contract.ts"
import { threadDeviceId } from "../../shared/device.ts"
import { type ClientSettings, type ExperimentalSettings, Locale, type Project } from "../../shared/domain.ts"
import type { Cloud } from "../lib/environments.ts"
import { closeWindow } from "../lib/pendingSaves.ts"
import { registry } from "../lib/registry.ts"
import { openBeside, openToSide, shownBeside, splitWith, toggleBeside } from "../lib/openBeside.ts"
import { revealFloatingThread } from "../lib/shownThreads.ts"
import { openThreadWindow } from "../lib/threadWindow.ts"
import { inBrowser } from "../lib/runtime.ts"
import {
  filterSidebarProjects,
  hiddenEnvironmentIds,
  selectSidebarPinned,
  sidebarEnvironments,
} from "../lib/sidebarFilter.ts"
import { nestChildren } from "../lib/threadTree.ts"
import { windowRole } from "../lib/windowEntry.ts"
import { callPromise, projectsAtom, threadDevicesAtom } from "../lib/rpc.ts"
import {
  COMMAND_PREFIX,
  IMPORT_SESSION_PREFIX,
  NEW_THREAD_PREFIX,
  SEARCH_PREFIX,
  usePalette,
} from "../palette/usePalette.ts"
import { m } from "../paraglide/messages.js"
import { closeShownTab } from "../components/sidePanel/ProjectPanelTabs.tsx"
import { focusSidePanel, requestClose, selectSurface, surfaceHost } from "../components/sidePanel/surfaces.ts"
import { selectBrowserTabs, useBrowserTabs } from "../stores/browserTabs.ts"
import { DEVICE_LIST_TAB, deviceTabKey, selectAfterClosing, useDeviceTabs } from "../stores/deviceTabs.ts"
import { toastError } from "../lib/errorMessage.ts"
import { stopThread, threadsToStop } from "../lib/stopThread.ts"
import { chooseFilesToSend, useFileTransfers } from "../stores/fileTransfers.ts"
import { useLocale } from "../stores/locale.ts"
import { adjacent, selectThreadTabs, shownSurface, usePanelTabs } from "../stores/panelTabs.ts"
import { projectOnlyViews, showsComposer, showThreadView, useProjectPanels } from "../stores/projectPanels.ts"
import { useTerminals } from "../stores/terminals.ts"
import { isStartedByBot, selectProjectThreads, useThreads } from "../stores/threads.ts"
import { openAppUpdate } from "../lib/openAppUpdate.ts"
import { leaveFloating, selectSidePanelShown, shownPanelView, type SidePanelViewId, useUi } from "../stores/ui.ts"
import { activeTabOf, navigateToTab, useWorkspaceTabs } from "../stores/workspaceTabs.ts"

export interface CommandContext {
  readonly navigate: ReturnType<typeof useNavigate>
  readonly history: RouterHistory
  readonly threadId: string | null
  readonly routeThreadId: string | null
  readonly projects: ReadonlyArray<Project>
  readonly clouds: ReadonlyArray<Cloud>
  readonly updateClientSettings: (patch: RpcRequest<"clientSettings.set">) => Promise<ClientSettings>
  readonly experimental: ExperimentalSettings
  readonly fromPalette?: boolean
}

export type KeyContext = Readonly<{ terminalFocus: boolean }>

export type When = keyof KeyContext | `!${keyof KeyContext}`

export const whenHolds = (when: When | undefined, context: KeyContext) => {
  if (when === undefined) return true
  const negated = when.startsWith("!")
  return context[(negated ? when.slice(1) : when) as keyof KeyContext] !== negated
}

export type CommandSection = "thread" | "navigate" | "view" | "tabs" | "terminal" | "settings"

export interface Command {
  readonly id: string
  readonly section: CommandSection
  readonly defaultKeys: string
  readonly title: () => string
  readonly run: (ctx: CommandContext) => void
  readonly when?: When
  readonly applies?: (ctx: CommandContext) => boolean
  readonly experiment?: keyof ExperimentalSettings
  readonly mainWindowOnly?: true
  readonly desktopOnly?: true
}

export const isCommandAvailable = (command: Command, experimental: ExperimentalSettings) =>
  (command.experiment === undefined || experimental[command.experiment]) &&
  (windowRole.kind === "main" || command.mainWindowOnly !== true) &&
  (command.desktopOnly !== true || !inBrowser())

const threadsInSidebarOrder = ({ projects, clouds }: CommandContext) => {
  const state = useThreads.getState()
  const { sidebarEnvironmentFilter, sidebarProjectIds } = useUi.getState()
  const hidden = hiddenEnvironmentIds(sidebarEnvironments(projects, clouds), sidebarEnvironmentFilter)
  const botIds = new Set(projects.filter(({ kind }) => kind === "bot").map(({ id }) => id))
  return [
    ...nestChildren(selectSidebarPinned(projects, hidden, sidebarProjectIds)(state)).map(({ thread }) => thread),
    ...filterSidebarProjects(projects, hidden, sidebarProjectIds)
      .flatMap(({ id }) => selectProjectThreads(id)(state))
      .filter((thread) => thread.pinnedAt === null && !isStartedByBot(state, botIds, thread)),
  ]
}

const goToSiblingThread = (ctx: CommandContext, step: 1 | -1) => {
  const threads = threadsInSidebarOrder(ctx)
  if (threads.length === 0) return
  const index = threads.findIndex((thread) => thread.id === ctx.routeThreadId)
  const target = index === -1 ? threads.at(step === 1 ? 0 : -1) : threads.at((index + step) % threads.length)
  if (target) void ctx.navigate({ to: "/thread/$threadId", params: { threadId: target.id } })
}

const cycleRecentThreads = (ctx: CommandContext, step: 1 | -1) => {
  const { byId } = useThreads.getState()
  useUi.getState().cycleThreadSwitcher(ctx.routeThreadId, step, (id) => id in byId)
}

const showView = (ctx: CommandContext, view: SidePanelViewId) => {
  const threadId = projectOnlyViews.includes(view) ? ctx.routeThreadId : ctx.threadId
  if (threadId && view === "bot" && shownBeside(threadId) !== null && shownPanelView(threadId) === "bot") {
    useProjectPanels.getState().closeThread(threadId)
    requestAnimationFrame(focusSidePanel)
    return
  }
  if (threadId) useUi.getState().toggleView(threadId, view, { focus: true })
}

const panelTabs = (threadId: string) => {
  const tabs = selectThreadTabs(threadId)(usePanelTabs.getState())
  const view = shownPanelView(threadId)
  return { tabs, shown: view === null ? undefined : shownSurface(tabs, view) }
}

const openNewThreadOrProject = () =>
  void Effect.runPromise(AtomRegistry.getResult(registry, projectsAtom).pipe(Effect.orElseSucceed(() => []))).then(
    (projects) =>
      projects.length > 0 ? usePalette.getState().show(NEW_THREAD_PREFIX) : useUi.getState().setAddProjectOpen(true),
  )

const closeActiveDeviceTab = (threadId: string): boolean => {
  const selected = useDeviceTabs.getState().selected[threadId]
  if (selected === DEVICE_LIST_TAB) return false
  const result = registry.get(threadDevicesAtom(threadId))
  const devices = AsyncResult.isSuccess(result) ? result.value : []
  const entry = selected !== undefined ? devices.find((candidate) => deviceTabKey(candidate) === selected) : devices[0]
  if (entry === undefined) return false
  const key = deviceTabKey(entry)
  void callPromise("device.detach", { threadId, deviceId: threadDeviceId(entry) }).then(() =>
    selectAfterClosing(threadId, devices, key),
  )
  return true
}

const closeActiveBrowserTab = (threadId: string): boolean => {
  const browserTabs = selectBrowserTabs(threadId)(useBrowserTabs.getState())
  if (browserTabs.tabs.length <= 1 && browserTabs.tabs[0]?.url === null) return false
  useBrowserTabs.getState().closeTab(threadId, browserTabs.activeId)
  return true
}

const closeActiveWorkspaceTab = (ctx: CommandContext, allowHome = false): boolean => {
  if (windowRole.kind !== "main") return false
  const workspace = useWorkspaceTabs.getState()
  const active = activeTabOf(workspace)
  if (!active) return false
  if (!allowHome && workspace.tabs.length <= 1 && active.kind === "home") return false
  const next = workspace.close(active.id)
  navigateToTab(ctx.navigate, next)
  return true
}

const selectAdjacentWorkspaceTab = (ctx: CommandContext, step: 1 | -1) => {
  const next = useWorkspaceTabs.getState().adjacent(step)
  if (next === null) return
  useWorkspaceTabs.getState().activate(next.id)
  navigateToTab(ctx.navigate, next)
}

const jumpToWorkspaceTab = (ctx: CommandContext, index: number) => {
  const target = useWorkspaceTabs.getState().atIndex(index)
  if (target === null) return
  useWorkspaceTabs.getState().activate(target.id)
  navigateToTab(ctx.navigate, target)
}

const toggleWorkspaceSplit = (ctx: CommandContext) => {
  const workspace = useWorkspaceTabs.getState()
  const { hostId, floating, closeFloating } = useProjectPanels.getState()
  if (floating !== null) {
    if (ctx.threadId === null || ctx.threadId === hostId) return closeFloating()
    if (!openBeside(ctx.threadId)) leaveFloating(ctx.threadId)
    return
  }
  if (hostId !== null && toggleBeside(hostId)) return
  if (hostId === null && workspace.splitThreadId !== null) {
    workspace.closeSplit()
    return
  }
  const threadTabs = workspace.tabs.filter(
    (tab): tab is Extract<(typeof workspace.tabs)[number], { kind: "thread" }> => tab.kind === "thread",
  )
  if (ctx.routeThreadId !== null) {
    const others = threadTabs.map((tab) => tab.threadId).filter((id) => id !== ctx.routeThreadId)
    if (others.length === 0) return
    const otherSet = new Set(others)
    const target = useUi.getState().recentThreadIds.find((id) => otherSet.has(id)) ?? others[0]
    if (target !== undefined) openToSide(target)
    return
  }
  if (threadTabs.length >= 2) {
    splitWith(threadTabs[0]!.threadId, threadTabs[1]!.threadId)
    void ctx.navigate({ to: "/thread/$threadId", params: { threadId: threadTabs[0]!.threadId } })
  }
}

const showFloatingConversation = () => {
  const threadId = useProjectPanels.getState().floating?.threadId
  if (threadId) revealFloatingThread(threadId)
}

const showFocusedConversation = () => {
  const panels = useProjectPanels.getState()
  if (panels.floating !== null) return showFloatingConversation()
  if (panels.hostId !== null && panels.focusedThreadId !== null)
    panels.change(panels.hostId, (panel) => showThreadView(panel, null))
}

const ONE_HOUR_MS = 60 * 60 * 1000

const closePanelTabOrWindow = (ctx: CommandContext) => {
  if (usePanelTabs.getState().closeRequest !== null) return
  const { floating, closeFloating } = useProjectPanels.getState()
  if (floating !== null) return closeFloating()
  const panel = document.activeElement?.closest<HTMLElement>("[data-side-panel]")
  if (ctx.threadId !== null && (panel || ctx.fromPalette)) {
    const view = shownPanelView(ctx.threadId)
    if (panel && view === "devices" && closeActiveDeviceTab(ctx.threadId)) return
    if (panel && view === "browser" && closeActiveBrowserTab(ctx.threadId)) return
    const shown = panelTabs(ctx.threadId).shown
    if (shown !== undefined) {
      requestClose(ctx.threadId, [shown.id])
      if (panel && usePanelTabs.getState().closeRequest === null) requestAnimationFrame(focusSidePanel)
      return
    }
    if (panel && ctx.routeThreadId !== null && closeShownTab(ctx.routeThreadId)) {
      requestAnimationFrame(focusSidePanel)
      return
    }
  }
  if (!ctx.fromPalette && closeActiveWorkspaceTab(ctx)) return
  if (!ctx.fromPalette) void closeWindow()
}

const reopenTabOrPanel = (ctx: CommandContext) => {
  const panel = document.activeElement?.closest<HTMLElement>("[data-side-panel]")
  if (panel && ctx.threadId !== null) {
    const surface = usePanelTabs.getState().reopen(ctx.threadId)
    if (surface) {
      useUi.getState().showView(ctx.threadId, surfaceHost(surface))
      return
    }
  }
  const reopened = useWorkspaceTabs.getState().reopen()
  if (reopened) {
    navigateToTab(ctx.navigate, reopened)
    return
  }
  if (ctx.threadId !== null) {
    const surface = usePanelTabs.getState().reopen(ctx.threadId)
    if (surface) useUi.getState().showView(ctx.threadId, surfaceHost(surface))
  }
}

const selectAdjacentTab = (ctx: CommandContext, step: 1 | -1) => {
  const panel = document.activeElement?.closest<HTMLElement>("[data-side-panel]")
  if (panel && ctx.threadId !== null) {
    const { tabs, shown } = panelTabs(ctx.threadId)
    const next = adjacent(tabs, shown?.id, step)
    if (next) {
      selectSurface(ctx.threadId, next)
      return
    }
  }
  selectAdjacentWorkspaceTab(ctx, step)
}

export const commands = [
  {
    id: "palette.open",
    section: "navigate",
    mainWindowOnly: true,
    defaultKeys: "mod+p",
    title: m.command_palette_open,
    run: () => usePalette.getState().show(""),
    when: "!terminalFocus",
  },
  {
    id: "palette.commands",
    section: "navigate",
    mainWindowOnly: true,
    defaultKeys: "mod+shift+p",
    title: m.command_palette_commands,
    run: () => usePalette.getState().show(COMMAND_PREFIX),
  },
  {
    id: "settings.open",
    section: "settings",
    mainWindowOnly: true,
    defaultKeys: "mod+,",
    title: m.command_settings_open,
    run: (ctx) => void ctx.navigate({ to: "/settings" }),
  },
  {
    id: "pullRequests.open",
    section: "navigate",
    mainWindowOnly: true,
    defaultKeys: "",
    title: m.pr_page_command_open,
    run: (ctx) => void ctx.navigate({ to: "/pull-requests" }),
  },
  {
    id: "projects.open",
    section: "navigate",
    mainWindowOnly: true,
    defaultKeys: "",
    title: m.projects_page_command_open,
    run: (ctx) => void ctx.navigate({ to: "/projects" }),
  },
  {
    id: "resources.show",
    section: "settings",
    mainWindowOnly: true,
    defaultKeys: "",
    title: m.command_resources_show,
    run: () => useUi.getState().setResourcesOpen(true),
  },
  {
    id: "usage.show",
    section: "settings",
    mainWindowOnly: true,
    defaultKeys: "",
    title: m.command_usage_show,
    run: () => useUi.getState().setUsageOpen(true),
  },
  {
    id: "shortcuts.show",
    section: "settings",
    mainWindowOnly: true,
    defaultKeys: "mod+/",
    title: m.command_shortcuts_show,
    run: () => useUi.getState().setShortcutsOpen(!useUi.getState().shortcutsOpen),
  },
  {
    id: "thread.new",
    section: "thread",
    mainWindowOnly: true,
    defaultKeys: "mod+n",
    title: m.command_thread_new,
    run: openNewThreadOrProject,
    when: "!terminalFocus",
  },
  {
    id: "session.import",
    section: "thread",
    mainWindowOnly: true,
    defaultKeys: "",
    title: m.command_session_import,
    run: () => usePalette.getState().show(IMPORT_SESSION_PREFIX),
  },
  {
    id: "files.send",
    section: "navigate",
    desktopOnly: true,
    defaultKeys: "",
    title: m.command_files_send,
    run: () =>
      void chooseFilesToSend()
        .then((sources) => sources.length > 0 && useFileTransfers.getState().compose({ sources, from: null }))
        .catch(toastError),
  },
  {
    id: "project.add",
    section: "thread",
    mainWindowOnly: true,
    defaultKeys: "mod+shift+n",
    title: m.command_project_add,
    run: () => useUi.getState().setAddProjectOpen(true),
  },
  {
    id: "sidebar.toggle",
    section: "view",
    mainWindowOnly: true,
    defaultKeys: "mod+b",
    title: m.command_sidebar_toggle,
    run: () => useUi.getState().toggleSidebar(),
    when: "!terminalFocus",
  },
  {
    id: "sidePanel.toggle",
    section: "view",
    defaultKeys: "mod+.",
    title: m.command_side_panel_toggle,
    run: () => useUi.getState().toggleSidePanel(),
  },
  {
    id: "composer.focus",
    section: "thread",
    defaultKeys: "mod+l",
    title: m.command_composer_focus,
    run: (ctx) => {
      const { floating } = useProjectPanels.getState()
      if (floating !== null || (ctx.threadId !== null && !showsComposer(shownPanelView(ctx.threadId))))
        showFocusedConversation()
      useUi.getState().requestComposerFocus()
    },
    when: "!terminalFocus",
  },
  {
    id: "composer.model",
    section: "thread",
    defaultKeys: detectPlatform() === "mac" ? "mod+ctrl+m" : "mod+alt+m",
    title: m.command_composer_model,
    run: () => {
      showFloatingConversation()
      useUi.getState().requestPicker("model")
    },
  },
  {
    id: "composer.effort",
    section: "thread",
    defaultKeys: "mod+alt+,",
    title: m.command_composer_effort,
    run: () => {
      showFloatingConversation()
      useUi.getState().requestPicker("effort")
    },
  },
  // FIXME: Electron's default menu takes mod+shift+r and mod+shift+i before the page sees them
  {
    id: "view.details",
    section: "view",
    defaultKeys: "mod+shift+o",
    title: m.command_view_details,
    run: (ctx) => showView(ctx, "details"),
  },
  {
    id: "view.files",
    section: "view",
    defaultKeys: "mod+shift+e",
    title: m.command_view_files,
    run: (ctx) => showView(ctx, "files"),
  },
  {
    id: "view.changes",
    section: "view",
    defaultKeys: "mod+shift+d",
    title: m.command_view_changes,
    run: (ctx) => showView(ctx, "changes"),
  },
  {
    id: "view.git",
    section: "view",
    defaultKeys: "mod+shift+g",
    title: m.command_view_git,
    run: (ctx) => showView(ctx, "git"),
  },
  {
    id: "view.pullRequests",
    section: "view",
    defaultKeys: "mod+shift+m",
    title: m.command_view_pull_requests,
    run: (ctx) => showView(ctx, "pullRequests"),
  },
  {
    id: "view.agents",
    section: "view",
    defaultKeys: "mod+shift+a",
    title: m.command_view_agents,
    run: (ctx) => showView(ctx, "agents"),
    when: "!terminalFocus",
  },
  {
    id: "view.sidechat",
    section: "view",
    defaultKeys: "",
    title: m.command_view_sidechat,
    run: (ctx) => showView(ctx, "sidechat"),
  },
  {
    id: "view.browser",
    section: "view",
    defaultKeys: "mod+shift+b",
    title: m.command_view_browser,
    run: (ctx) => showView(ctx, "browser"),
  },
  {
    id: "view.artifacts",
    section: "view",
    defaultKeys: "",
    title: m.command_view_artifacts,
    run: (ctx) => showView(ctx, "artifacts"),
  },
  {
    id: "view.bot",
    section: "view",
    defaultKeys: "",
    title: m.command_view_bot,
    run: (ctx) => showView(ctx, "bot"),
  },
  {
    id: "view.context",
    section: "view",
    defaultKeys: "",
    title: m.command_view_context,
    run: (ctx) => showView(ctx, "context"),
  },
  {
    id: "browser.newTab",
    section: "view",
    defaultKeys: "",
    title: m.command_browser_new_tab,
    run: (ctx) => {
      if (!ctx.threadId) return
      const ui = useUi.getState()
      const browserShown = selectSidePanelShown(ui) && shownPanelView(ctx.threadId) === "browser"
      ui.showView(ctx.threadId, "browser")
      useBrowserTabs.getState().openTab(ctx.threadId, { reusePlaceholder: !browserShown })
    },
    when: "!terminalFocus",
  },
  {
    id: "workspaceTab.new",
    section: "tabs",
    defaultKeys: "mod+t",
    title: m.command_workspace_tab_new,
    run: (ctx) => {
      const panel = document.activeElement?.closest<HTMLElement>("[data-side-panel]")
      if (!ctx.fromPalette && panel && ctx.threadId !== null) {
        const ui = useUi.getState()
        if (selectSidePanelShown(ui) && shownPanelView(ctx.threadId) === "browser") {
          useBrowserTabs.getState().openTab(ctx.threadId, { reusePlaceholder: false })
          return
        }
      }
      openNewThreadOrProject()
    },
    when: "!terminalFocus",
  },
  {
    id: "workspaceTab.close",
    section: "tabs",
    defaultKeys: "",
    title: m.command_workspace_tab_close,
    run: (ctx) => {
      closeActiveWorkspaceTab(ctx, true)
    },
  },
  {
    id: "workspaceTab.reopen",
    section: "tabs",
    defaultKeys: "",
    title: m.command_workspace_tab_reopen,
    run: (ctx) => {
      const reopened = useWorkspaceTabs.getState().reopen()
      if (reopened) navigateToTab(ctx.navigate, reopened)
    },
  },
  {
    id: "workspaceTab.next",
    section: "tabs",
    defaultKeys: "mod+alt+arrowright",
    title: m.command_workspace_tab_next,
    run: (ctx) => selectAdjacentWorkspaceTab(ctx, 1),
  },
  {
    id: "workspaceTab.previous",
    section: "tabs",
    defaultKeys: "mod+alt+arrowleft",
    title: m.command_workspace_tab_previous,
    run: (ctx) => selectAdjacentWorkspaceTab(ctx, -1),
  },
  {
    id: "workspaceTab.split",
    section: "tabs",
    defaultKeys: "mod+\\",
    title: m.command_workspace_tab_split,
    run: toggleWorkspaceSplit,
    when: "!terminalFocus",
  },
  {
    id: "workspaceTab.jump1",
    section: "tabs",
    defaultKeys: "mod+1",
    title: () => m.command_workspace_tab_jump({ index: "1" }),
    run: (ctx) => jumpToWorkspaceTab(ctx, 0),
    when: "!terminalFocus",
  },
  {
    id: "workspaceTab.jump2",
    section: "tabs",
    defaultKeys: "mod+2",
    title: () => m.command_workspace_tab_jump({ index: "2" }),
    run: (ctx) => jumpToWorkspaceTab(ctx, 1),
    when: "!terminalFocus",
  },
  {
    id: "workspaceTab.jump3",
    section: "tabs",
    defaultKeys: "mod+3",
    title: () => m.command_workspace_tab_jump({ index: "3" }),
    run: (ctx) => jumpToWorkspaceTab(ctx, 2),
    when: "!terminalFocus",
  },
  {
    id: "workspaceTab.jump4",
    section: "tabs",
    defaultKeys: "mod+4",
    title: () => m.command_workspace_tab_jump({ index: "4" }),
    run: (ctx) => jumpToWorkspaceTab(ctx, 3),
    when: "!terminalFocus",
  },
  {
    id: "workspaceTab.jump5",
    section: "tabs",
    defaultKeys: "mod+5",
    title: () => m.command_workspace_tab_jump({ index: "5" }),
    run: (ctx) => jumpToWorkspaceTab(ctx, 4),
    when: "!terminalFocus",
  },
  {
    id: "workspaceTab.jump6",
    section: "tabs",
    defaultKeys: "mod+6",
    title: () => m.command_workspace_tab_jump({ index: "6" }),
    run: (ctx) => jumpToWorkspaceTab(ctx, 5),
    when: "!terminalFocus",
  },
  {
    id: "workspaceTab.jump7",
    section: "tabs",
    defaultKeys: "mod+7",
    title: () => m.command_workspace_tab_jump({ index: "7" }),
    run: (ctx) => jumpToWorkspaceTab(ctx, 6),
    when: "!terminalFocus",
  },
  {
    id: "workspaceTab.jump8",
    section: "tabs",
    defaultKeys: "mod+8",
    title: () => m.command_workspace_tab_jump({ index: "8" }),
    run: (ctx) => jumpToWorkspaceTab(ctx, 7),
    when: "!terminalFocus",
  },
  {
    id: "workspaceTab.jump9",
    section: "tabs",
    defaultKeys: "mod+9",
    title: () => m.command_workspace_tab_jump({ index: "9" }),
    run: (ctx) => jumpToWorkspaceTab(ctx, 8),
    when: "!terminalFocus",
  },
  {
    id: "panelTab.close",
    section: "tabs",
    defaultKeys: "mod+w",
    title: m.command_panel_tab_close,
    run: closePanelTabOrWindow,
    when: "!terminalFocus",
  },
  {
    id: "panelTab.reopen",
    section: "tabs",
    defaultKeys: "mod+shift+t",
    title: m.command_panel_tab_reopen,
    run: reopenTabOrPanel,
  },
  {
    id: "panelTab.next",
    section: "tabs",
    defaultKeys: "Control+PageDown",
    title: m.command_panel_tab_next,
    run: (ctx) => selectAdjacentTab(ctx, 1),
    when: "!terminalFocus",
  },
  {
    id: "panelTab.previous",
    section: "tabs",
    defaultKeys: "Control+PageUp",
    title: m.command_panel_tab_previous,
    run: (ctx) => selectAdjacentTab(ctx, -1),
    when: "!terminalFocus",
  },
  {
    id: "panelTab.keep",
    section: "tabs",
    defaultKeys: "",
    title: m.command_panel_tab_keep,
    run: (ctx) => {
      const shown = ctx.threadId === null ? undefined : panelTabs(ctx.threadId).shown
      if (ctx.threadId !== null && shown) usePanelTabs.getState().keep(ctx.threadId, shown.id)
    },
  },
  {
    id: "view.tinyVm",
    section: "view",
    defaultKeys: "",
    title: m.command_view_tiny_vm,
    run: (ctx) => showView(ctx, "tinyVm"),
    experiment: "tinyVm",
  },
  {
    id: "view.devices",
    section: "view",
    defaultKeys: "",
    title: m.command_view_devices,
    run: (ctx) => showView(ctx, "devices"),
    experiment: "devices",
  },
  {
    id: "turn.interrupt",
    section: "thread",
    defaultKeys: "mod+shift+c",
    title: m.command_turn_interrupt,
    run: ({ routeThreadId }) => {
      for (const threadId of threadsToStop(routeThreadId)) void stopThread(threadId).catch(toastError)
    },
    applies: ({ routeThreadId }) => threadsToStop(routeThreadId).length > 0,
    when: "!terminalFocus",
  },
  {
    id: "thread.next",
    section: "navigate",
    mainWindowOnly: true,
    defaultKeys: "mod+shift+]",
    title: m.command_thread_next,
    run: (ctx) => goToSiblingThread(ctx, 1),
  },
  {
    id: "thread.previous",
    section: "navigate",
    mainWindowOnly: true,
    defaultKeys: "mod+shift+[",
    title: m.command_thread_previous,
    run: (ctx) => goToSiblingThread(ctx, -1),
  },
  {
    id: "thread.openWindow",
    section: "thread",
    mainWindowOnly: true,
    desktopOnly: true,
    defaultKeys: "mod+alt+o",
    title: m.command_thread_open_window,
    run: (ctx) => {
      if (ctx.threadId) void openThreadWindow(ctx.threadId)
    },
  },
  {
    id: "thread.snooze",
    section: "thread",
    defaultKeys: "mod+shift+s",
    title: m.command_thread_snooze,
    run: (ctx) => {
      if (ctx.threadId) useUi.getState().setSnoozeThreadId(ctx.threadId)
    },
  },
  {
    id: "thread.switchRecent",
    section: "navigate",
    mainWindowOnly: true,
    defaultKeys: "Control+Tab",
    title: m.command_thread_switch_recent,
    run: (ctx) => cycleRecentThreads(ctx, 1),
  },
  {
    id: "thread.switchRecentBack",
    section: "navigate",
    mainWindowOnly: true,
    defaultKeys: "Control+Shift+Tab",
    title: m.command_thread_switch_recent_back,
    run: (ctx) => cycleRecentThreads(ctx, -1),
  },
  {
    id: "navigation.back",
    section: "navigate",
    mainWindowOnly: true,
    defaultKeys: "mod+[",
    title: m.command_navigation_back,
    run: (ctx) => ctx.history.back(),
    when: "!terminalFocus",
  },
  {
    id: "navigation.forward",
    section: "navigate",
    mainWindowOnly: true,
    defaultKeys: "mod+]",
    title: m.command_navigation_forward,
    run: (ctx) => ctx.history.forward(),
    when: "!terminalFocus",
  },
  {
    id: "search.find",
    section: "thread",
    defaultKeys: "mod+f",
    title: m.command_search_find,
    run: (ctx) => {
      const { floating } = useProjectPanels.getState()
      if (floating !== null && floating.threadId !== ctx.threadId) return
      showFocusedConversation()
      if (ctx.threadId) useUi.getState().openFind(ctx.threadId)
    },
    when: "!terminalFocus",
  },
  {
    id: "search.global",
    section: "navigate",
    mainWindowOnly: true,
    defaultKeys: "mod+shift+f",
    title: m.command_search_global,
    run: () => usePalette.getState().show(SEARCH_PREFIX),
  },
  {
    id: "terminal.toggle",
    section: "terminal",
    defaultKeys: "mod+j",
    title: m.command_terminal_toggle,
    run: (ctx) => {
      if (!ctx.threadId) return
      const wasCovered = useProjectPanels.getState().floating !== null
      leaveFloating(ctx.threadId)
      const { open = false, activeId = null } = useTerminals.getState().byThreadId[ctx.threadId] ?? {}
      if (wasCovered && open && activeId !== null) return useTerminals.getState().show(ctx.threadId, activeId)
      void useTerminals.getState().toggle(ctx.threadId)
      if (open) useUi.getState().requestComposerFocus()
    },
  },
  {
    id: "terminal.new",
    section: "terminal",
    defaultKeys: "mod+shift+`",
    title: m.command_terminal_new,
    run: (ctx) => {
      if (!ctx.threadId) return
      leaveFloating(ctx.threadId)
      void useTerminals.getState().openSession(ctx.threadId)
    },
  },

  {
    id: "notifications.mute1h",
    section: "settings",
    defaultKeys: "",
    title: m.command_notifications_mute_1h,
    run: (ctx) => {
      const mutedUntil = new Date(Date.now() + ONE_HOUR_MS).toISOString()
      void ctx.updateClientSettings({ notifications: { mutedUntil } })
    },
  },
  {
    id: "notifications.unmute",
    section: "settings",
    defaultKeys: "",
    title: m.command_notifications_unmute,
    run: (ctx) => {
      void ctx.updateClientSettings({ notifications: { mutedUntil: null } })
    },
  },
  {
    id: "language.switch",
    section: "settings",
    mainWindowOnly: true,
    defaultKeys: "",
    title: m.command_language_switch,
    run: (ctx) => {
      const locales = Locale.literals
      const next = locales[(locales.indexOf(useLocale.getState().locale) + 1) % locales.length]
      void ctx.updateClientSettings({ locale: next }).then((saved) => useLocale.getState().apply(saved.locale))
    },
  },
  {
    id: "updates.check",
    section: "settings",
    defaultKeys: "",
    title: m.update_check,
    run: openAppUpdate,
  },
] as const satisfies ReadonlyArray<Command>

export type CommandId = (typeof commands)[number]["id"]

export type Keymap = Readonly<Record<string, Hotkey | "">>

const toHotkey = (chord: string): Hotkey | "" => (validateHotkey(chord).valid ? normalizeHotkey(chord) : "")

export const resolveKeymap = (overrides: Readonly<Record<string, string>>): Keymap =>
  Object.fromEntries(commands.map((command) => [command.id, toHotkey(overrides[command.id] ?? command.defaultKeys)]))

export const sameChord = (a: string, b: string) => formatForDisplay(a) === formatForDisplay(b)

export const conflictsOf = (keymap: Keymap, id: string): Array<Command> => {
  const chord = keymap[id]
  if (!chord) return []
  return commands.filter((command) => {
    const other = keymap[command.id]
    return command.id !== id && !!other && sameChord(chord, other)
  })
}

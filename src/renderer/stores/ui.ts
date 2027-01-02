import { create, type StateCreator } from "zustand"
import { createJSONStorage, persist as persistStore, type StateStorage } from "zustand/middleware"
import type { ChangesScope } from "../../shared/domain.ts"
import { type EnvironmentFilter, parseEnvironmentFilter } from "../../shared/environmentFilter.ts"
import type { FindMatch, FindRevealRequest } from "../lib/find.ts"
import { getPanelLayout, threadFitsBeside, usePanelLayout } from "../lib/panelLayout.ts"
import type { EnvironmentId } from "../lib/rpc.ts"
import { storedThreadEntry, threadPartitionedStorage } from "../lib/threadStorage.ts"
import { cycleSwitcher, type ThreadSwitcher, visitRecent } from "../lib/threadSwitcher.ts"
import { windowRole } from "../lib/windowEntry.ts"
import {
  clampSize,
  FILE_TREE_HEIGHT_BOUNDS,
  GIT_GRAPH_SPLIT_BOUNDS,
  loadSize,
  saveSize,
  SIDE_PANEL_BOUNDS,
  SIDEBAR_BOUNDS,
  SIDEBAR_DEFAULT_WIDTH,
  type SizeBounds,
} from "../lib/panelSize.ts"
import { hostOf, keepView, selectProjectPanel, showThreadView, useProjectPanels } from "./projectPanels.ts"
import { isSidePanelViewId, type SidePanelViewId } from "./sidePanelViewIds.ts"
import { ownsThread } from "./threadWindows.ts"

export type { SidePanelViewId }

const sidebarTabs = ["inbox", "threads"] as const
export type SidebarTab = (typeof sidebarTabs)[number]

type VmPlacement = "panel" | "floating"
export interface VmSoundState {
  readonly sandboxId: string
  readonly unavailable: string | null
}
type DevicePlacement = "panel" | "floating"
export type ComposerPicker = "model" | "effort"
export type ThreadAction = "rename" | "regenerateTitle" | "fork" | "pin" | "settle" | "reopen" | "archive"

const pullRequestSections = ["links", "checks", "description", "comments"] as const
export type PullRequestSection = (typeof pullRequestSections)[number]

let findRevealRequests = 0

const SIDEBAR_WIDTH_KEY = "hinacode.sidebarWidth"
const SIDEBAR_PROJECTS_KEY = "hinacode.sidebarProjects"
const SIDEBAR_ENVIRONMENTS_KEY = "hinacode.sidebarEnvironments"
const SIDEBAR_TAB_KEY = "hinacode.sidebarTab"
const SPLIT_RATIO_KEY = "hinacode.splitRatio"
const DEVICE_COMPARE_KEY = "hinacode.deviceCompare"
const RECENT_THREADS_KEY = "hinacode.recentThreads"
const COLLAPSED_PULL_REQUEST_SECTIONS_KEY = "hinacode.collapsedPullRequestSections"
const VM_FLOATING_WIDTH_KEY = "hinacode.vmFloatingWidth"
const DEVICE_FLOATING_WIDTH_KEY = "hinacode.deviceFloatingWidth"
const FILE_TREE_HEIGHT_KEY = "hinacode.fileTreeHeight"
const GIT_GRAPH_SPLIT_KEY = "hinacode.gitGraphSplit"
export const VM_FLOATING_BOUNDS: SizeBounds = { min: 240, max: 960 }
const VM_FLOATING_DEFAULT_WIDTH = 320
export const DEVICE_FLOATING_BOUNDS: SizeBounds = { min: 220, max: 540 }
const DEVICE_FLOATING_DEFAULT_WIDTH = 280

function loadStrings(key: string): ReadonlyArray<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]")
    return Array.isArray(stored) ? stored.filter((value) => typeof value === "string") : []
  } catch {
    return []
  }
}

const INBOX_ACTIVITY_KEY = "hinacode.inboxActivityShown"

const loadSidebarTab = (): SidebarTab =>
  sidebarTabs.find((tab) => tab === localStorage.getItem(SIDEBAR_TAB_KEY)) ?? "threads"

const loadSplitRatio = (): number => {
  const raw = Number(localStorage.getItem(SPLIT_RATIO_KEY))
  return Number.isFinite(raw) ? Math.min(70, Math.max(30, raw)) : 50
}

const isPullRequestSection = (value: string): value is PullRequestSection =>
  pullRequestSections.some((section) => section === value)

const SIDE_PANEL_WIDTH_KEY = "hinacode.sidePanelWidth"
const SIDE_PANEL_VIEWS_KEY = "hinacode.sidePanelViews"

const storedSidePanelViews = (value: unknown): Record<string, SidePanelViewId> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(
        Object.entries(value).filter((entry): entry is [string, SidePanelViewId] => isSidePanelViewId(entry[1])),
      )
    : {}

const notStored: StateStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }

export interface UiState {
  readonly sidebarOpen: boolean
  readonly sidebarWidth: number
  readonly sidePanelOpen: boolean
  readonly sidebarOverlayOpen: boolean
  readonly sidePanelOverlayOpen: boolean
  readonly sidebarTab: SidebarTab
  readonly splitRatio: number
  readonly deviceCompare: boolean
  readonly inboxActivityShown: boolean
  readonly linkedPullRequestsOpen: boolean
  readonly sidebarQuery: string
  readonly sidebarProjectIds: ReadonlyArray<string>
  readonly sidebarEnvironmentFilter: EnvironmentFilter
  readonly collapsedPullRequestSections: ReadonlyArray<PullRequestSection>
  readonly sidePanelViews: Readonly<Record<string, SidePanelViewId>>
  readonly lastSidePanelView: SidePanelViewId
  readonly sidePanelWidth: number | null
  readonly sidePanelExpanded: boolean
  readonly viewFocusRequest: SidePanelViewId | null
  readonly changesScopes: Readonly<Record<string, ChangesScope>>
  readonly setChangesScope: (threadId: string, scope: ChangesScope) => void
  readonly vmPlacements: Readonly<Record<string, VmPlacement>>
  readonly vmFloatingWidth: number
  readonly vmSounds: Readonly<Record<string, VmSoundState>>
  readonly setVmPlacement: (threadId: string, placement: VmPlacement) => void
  readonly setVmFloatingWidth: (width: number | null) => void
  readonly setVmSound: (threadId: string, sound: VmSoundState | null) => void
  readonly devicePlacements: Readonly<Record<string, DevicePlacement>>
  readonly deviceFloatingWidth: number
  readonly setDevicePlacement: (threadId: string, placement: DevicePlacement) => void
  readonly setDeviceFloatingWidth: (width: number | null) => void
  readonly fileTreeHeight: number
  readonly setFileTreeHeight: (height: number, persist?: boolean) => void
  readonly gitGraphSplit: number
  readonly setGitGraphSplit: (split: number, persist?: boolean) => void
  readonly composerFocusRequest: number
  readonly threadFocusRequest: { readonly threadId: string } | null
  readonly threadActionRequest: { readonly threadId: string; readonly action: ThreadAction } | null
  readonly pickerRequest: { readonly picker: ComposerPicker; readonly inSidechat: boolean } | null
  readonly addProjectOpen: boolean
  readonly resourcesOpen: boolean
  readonly updateOpen: boolean
  readonly usageOpen: boolean
  readonly shortcutsOpen: boolean
  readonly shortcutsOpenCount: number
  readonly snoozeThreadId: string | null
  readonly importSessionProjectId: string | null
  readonly projectSettingsId: string | null
  readonly addProjectEnvironment: EnvironmentId
  readonly findThreadId: string | null
  readonly findQuery: string
  readonly findMessageId: string | null
  readonly findFocusRequest: number
  readonly findReveal: FindRevealRequest | null
  readonly toggleSidebar: () => void
  readonly toggleSidePanel: () => void
  readonly toggleSidePanelExpanded: () => void
  readonly setSidebarOverlayOpen: (open: boolean) => void
  readonly setSidePanelOverlayOpen: (open: boolean) => void
  readonly setSidebarTab: (tab: SidebarTab) => void
  readonly setSplitRatio: (ratio: number, persist?: boolean) => void
  readonly setDeviceCompare: (compare: boolean) => void
  readonly setInboxActivityShown: (shown: boolean) => void
  readonly setLinkedPullRequestsOpen: (open: boolean) => void
  readonly setSidebarQuery: (query: string) => void
  readonly setSidebarProjectIds: (ids: ReadonlyArray<string>) => void
  readonly setSidebarEnvironmentFilter: (filter: EnvironmentFilter) => void
  readonly setPullRequestSectionOpen: (section: PullRequestSection, open: boolean) => void
  readonly showView: (threadId: string, view: SidePanelViewId, options?: { readonly focus?: boolean }) => void
  readonly toggleView: (threadId: string, view: SidePanelViewId, options?: { readonly focus?: boolean }) => void
  readonly clearViewFocusRequest: () => void
  readonly requestViewFocus: (view: SidePanelViewId) => void
  readonly requestComposerFocus: () => void
  readonly focusThread: (threadId: string) => void
  readonly requestThreadAction: (threadId: string, action: ThreadAction) => void
  readonly requestPicker: (picker: ComposerPicker) => void
  readonly setAddProjectOpen: (open: boolean, environment?: EnvironmentId) => void
  readonly setResourcesOpen: (open: boolean) => void
  readonly setUpdateOpen: (open: boolean) => void
  readonly setUsageOpen: (open: boolean) => void
  readonly setShortcutsOpen: (open: boolean) => void
  readonly setSnoozeThreadId: (threadId: string | null) => void
  readonly setImportSessionProjectId: (projectId: string | null) => void
  readonly setProjectSettingsId: (projectId: string | null) => void
  readonly openFind: (threadId: string, query?: string, messageId?: string) => void
  readonly closeFind: () => void
  readonly setFindQuery: (query: string) => void
  readonly revealFindMatch: (match: FindMatch | null) => void
  readonly setSidebarWidth: (width: number) => void
  readonly setSidePanelWidth: (width: number | null) => void
  readonly recentThreadIds: ReadonlyArray<string>
  readonly visitThread: (threadId: string) => void
  readonly threadSwitcher: ThreadSwitcher | null
  readonly cycleThreadSwitcher: (openThreadId: string | null, step: 1 | -1, existing: (id: string) => boolean) => void
  readonly closeThreadSwitcher: () => void
}

export const selectSidePanelShown = (state: Pick<UiState, "sidePanelOpen" | "sidePanelOverlayOpen">) =>
  getPanelLayout() === "wide" ? state.sidePanelOpen : state.sidePanelOverlayOpen

export const selectSidePanelView =
  (threadId: string) => (state: Pick<UiState, "sidePanelViews" | "lastSidePanelView">) =>
    state.sidePanelViews[threadId] ?? state.lastSidePanelView

const showPanel = () =>
  getPanelLayout() === "wide" ? { sidePanelOpen: true } : { sidePanelOverlayOpen: true, sidebarOverlayOpen: false }

const revealSidebar = () =>
  getPanelLayout() === "compact" ? { sidebarOverlayOpen: true, sidePanelOverlayOpen: false } : { sidebarOpen: true }

const hidePanel = () =>
  getPanelLayout() === "wide" ? { sidePanelOpen: false, sidePanelExpanded: false } : { sidePanelOverlayOpen: false }

export const useSidePanelExpanded = () => {
  const docked = usePanelLayout() === "wide"
  return useUi((state) => docked && state.sidePanelOpen && state.sidePanelExpanded)
}

let opener: Element | null = null

export const rememberOpener = () => {
  opener = document.activeElement
}

// FIXME: Base UI's own fallback, when the page itself had focus, is whatever an earlier popup was opened from
export const returnFocus = () => {
  if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) return opener
  useUi.getState().requestComposerFocus()
  return false
}

const uiState: StateCreator<UiState, [["zustand/persist", unknown]]> = (set, get) => ({
  sidebarOpen: true,
  sidebarWidth: loadSize(SIDEBAR_WIDTH_KEY, SIDEBAR_BOUNDS) ?? SIDEBAR_DEFAULT_WIDTH,
  sidePanelOpen: true,
  sidebarOverlayOpen: false,
  sidePanelOverlayOpen: false,
  sidebarTab: loadSidebarTab(),
  splitRatio: loadSplitRatio(),
  deviceCompare: localStorage.getItem(DEVICE_COMPARE_KEY) === "true",
  inboxActivityShown: localStorage.getItem(INBOX_ACTIVITY_KEY) === "true",
  linkedPullRequestsOpen: false,
  sidebarQuery: "",
  sidebarProjectIds: loadStrings(SIDEBAR_PROJECTS_KEY),
  sidebarEnvironmentFilter: parseEnvironmentFilter(localStorage.getItem(SIDEBAR_ENVIRONMENTS_KEY)),
  collapsedPullRequestSections: loadStrings(COLLAPSED_PULL_REQUEST_SECTIONS_KEY).filter(isPullRequestSection),
  sidePanelViews: {},
  lastSidePanelView: "details",
  sidePanelWidth: loadSize(SIDE_PANEL_WIDTH_KEY, SIDE_PANEL_BOUNDS),
  sidePanelExpanded: false,
  viewFocusRequest: null,
  changesScopes: {},
  setChangesScope: (threadId, scope) =>
    set((state) => ({ changesScopes: { ...state.changesScopes, [threadId]: scope } })),
  vmPlacements: {},
  vmFloatingWidth: loadSize(VM_FLOATING_WIDTH_KEY, VM_FLOATING_BOUNDS) ?? VM_FLOATING_DEFAULT_WIDTH,
  vmSounds: {},
  setVmPlacement: (threadId, placement) =>
    set((state) => ({ vmPlacements: { ...state.vmPlacements, [threadId]: placement } })),
  setVmFloatingWidth: (width) => {
    const clamped = width === null ? null : clampSize(VM_FLOATING_BOUNDS, width)
    saveSize(VM_FLOATING_WIDTH_KEY, clamped)
    set({ vmFloatingWidth: clamped ?? VM_FLOATING_DEFAULT_WIDTH })
  },
  setVmSound: (threadId, sound) =>
    set((state) => {
      if (sound === null) {
        if (!(threadId in state.vmSounds)) return state
        const { [threadId]: _removed, ...rest } = state.vmSounds
        return { vmSounds: rest }
      }
      return { vmSounds: { ...state.vmSounds, [threadId]: sound } }
    }),
  devicePlacements: {},
  deviceFloatingWidth: loadSize(DEVICE_FLOATING_WIDTH_KEY, DEVICE_FLOATING_BOUNDS) ?? DEVICE_FLOATING_DEFAULT_WIDTH,
  setDevicePlacement: (threadId, placement) =>
    set((state) => ({ devicePlacements: { ...state.devicePlacements, [threadId]: placement } })),
  setDeviceFloatingWidth: (width) => {
    const clamped = width === null ? null : clampSize(DEVICE_FLOATING_BOUNDS, width)
    saveSize(DEVICE_FLOATING_WIDTH_KEY, clamped)
    set({ deviceFloatingWidth: clamped ?? DEVICE_FLOATING_DEFAULT_WIDTH })
  },
  fileTreeHeight: loadSize(FILE_TREE_HEIGHT_KEY, FILE_TREE_HEIGHT_BOUNDS) ?? 240,
  setFileTreeHeight: (fileTreeHeight, persist = true) => {
    if (persist) saveSize(FILE_TREE_HEIGHT_KEY, fileTreeHeight)
    set({ fileTreeHeight })
  },
  gitGraphSplit: loadSize(GIT_GRAPH_SPLIT_KEY, GIT_GRAPH_SPLIT_BOUNDS) ?? 55,
  setGitGraphSplit: (gitGraphSplit, persist = true) => {
    if (persist) saveSize(GIT_GRAPH_SPLIT_KEY, gitGraphSplit)
    set({ gitGraphSplit })
  },
  composerFocusRequest: 0,
  threadFocusRequest: null,
  threadActionRequest: null,
  pickerRequest: null,
  addProjectOpen: false,
  resourcesOpen: false,
  updateOpen: false,
  usageOpen: false,
  shortcutsOpen: false,
  shortcutsOpenCount: 0,
  addProjectEnvironment: null,
  snoozeThreadId: null,
  importSessionProjectId: null,
  projectSettingsId: null,
  findThreadId: null,
  findQuery: "",
  findMessageId: null,
  findFocusRequest: 0,
  findReveal: null,
  toggleSidebar: () =>
    set((state) =>
      getPanelLayout() === "compact"
        ? { sidebarOverlayOpen: !state.sidebarOverlayOpen, sidePanelOverlayOpen: false }
        : { sidebarOpen: !state.sidebarOpen, sidebarOverlayOpen: false },
    ),
  toggleSidePanel: () =>
    set((state) =>
      getPanelLayout() === "wide"
        ? { sidePanelOpen: !state.sidePanelOpen, sidePanelOverlayOpen: false, sidePanelExpanded: false }
        : { sidePanelOverlayOpen: !state.sidePanelOverlayOpen, sidebarOverlayOpen: false },
    ),
  toggleSidePanelExpanded: () => set((state) => ({ sidePanelExpanded: !state.sidePanelExpanded })),
  setSidebarOverlayOpen: (open) =>
    set((state) => ({ sidebarOverlayOpen: open, sidePanelOverlayOpen: open ? false : state.sidePanelOverlayOpen })),
  setSidePanelOverlayOpen: (open) =>
    set((state) => ({ sidePanelOverlayOpen: open, sidebarOverlayOpen: open ? false : state.sidebarOverlayOpen })),
  setInboxActivityShown: (inboxActivityShown) => {
    localStorage.setItem(INBOX_ACTIVITY_KEY, String(inboxActivityShown))
    set({ inboxActivityShown })
  },
  setSidebarTab: (sidebarTab) => {
    localStorage.setItem(SIDEBAR_TAB_KEY, sidebarTab)
    set({ sidebarTab })
  },
  setSplitRatio: (ratio, persist = true) => {
    const splitRatio = Math.min(70, Math.max(30, Math.round(ratio)))
    if (persist) localStorage.setItem(SPLIT_RATIO_KEY, String(splitRatio))
    set({ splitRatio })
  },
  setDeviceCompare: (deviceCompare) => {
    localStorage.setItem(DEVICE_COMPARE_KEY, String(deviceCompare))
    set({ deviceCompare })
  },
  setLinkedPullRequestsOpen: (linkedPullRequestsOpen) => set({ linkedPullRequestsOpen }),
  setSidebarQuery: (sidebarQuery) => set({ sidebarQuery }),
  setSidebarProjectIds: (sidebarProjectIds) => {
    localStorage.setItem(SIDEBAR_PROJECTS_KEY, JSON.stringify(sidebarProjectIds))
    set({ sidebarProjectIds })
  },
  setSidebarEnvironmentFilter: (sidebarEnvironmentFilter) => {
    localStorage.setItem(SIDEBAR_ENVIRONMENTS_KEY, JSON.stringify(sidebarEnvironmentFilter))
    set({ sidebarEnvironmentFilter })
  },
  setPullRequestSectionOpen: (section, open) => {
    const others = get().collapsedPullRequestSections.filter((collapsed) => collapsed !== section)
    const collapsedPullRequestSections = open ? others : [...others, section]
    localStorage.setItem(COLLAPSED_PULL_REQUEST_SECTIONS_KEY, JSON.stringify(collapsedPullRequestSections))
    set({ collapsedPullRequestSections })
  },
  showView: (threadId, view, options) => {
    const becamePage = leaveFloating(threadId) === "page"
    const panels = useProjectPanels.getState()
    const hostId = becamePage ? null : hostOf(threadId, panels)
    if (hostId !== null) panels.change(hostId, (panel) => showThreadView(panel, view))
    else if (panels.hostId === threadId) panels.change(threadId, (panel) => keepView(panel, view))
    set((state) => ({
      sidePanelViews: { ...state.sidePanelViews, [hostId ?? threadId]: hostId === null ? view : "bot" },
      lastSidePanelView:
        hostId !== null || view === "browser" || view === "bot" || view === "context" ? state.lastSidePanelView : view,
      viewFocusRequest: options?.focus ? view : null,
      ...showPanel(),
    }))
  },
  toggleView: (threadId, view, options) => {
    const state = get()
    const panels = useProjectPanels.getState()
    const hostId = hostOf(threadId, panels)
    if (panels.floating !== null || !selectSidePanelShown(state) || shownPanelView(threadId) !== view)
      state.showView(threadId, view, options)
    else if (hostId !== null) panels.change(hostId, (panel) => showThreadView(panel, null))
    else set(hidePanel())
  },
  clearViewFocusRequest: () => set({ viewFocusRequest: null }),
  requestViewFocus: (view) => set({ viewFocusRequest: view }),
  requestComposerFocus: () => set((state) => ({ composerFocusRequest: state.composerFocusRequest + 1 })),
  focusThread: (threadId) => set({ threadFocusRequest: { threadId } }),
  requestThreadAction: (threadId, action) => set({ threadActionRequest: { threadId, action } }),
  requestPicker: (picker) => {
    rememberOpener()
    set({ pickerRequest: { picker, inSidechat: document.activeElement?.closest("[data-sidechat]") != null } })
  },
  setAddProjectOpen: (addProjectOpen, environment = null) => {
    if (addProjectOpen) rememberOpener()
    set({ addProjectOpen, addProjectEnvironment: environment })
  },
  setResourcesOpen: (resourcesOpen) => set({ resourcesOpen, ...(resourcesOpen && revealSidebar()) }),
  setUpdateOpen: (updateOpen) => set({ updateOpen, ...(updateOpen && revealSidebar()) }),
  setUsageOpen: (usageOpen) => set({ usageOpen, ...(usageOpen && revealSidebar()) }),
  setShortcutsOpen: (shortcutsOpen) => {
    if (shortcutsOpen) rememberOpener()
    set((state) => ({
      shortcutsOpen,
      shortcutsOpenCount: shortcutsOpen ? state.shortcutsOpenCount + 1 : state.shortcutsOpenCount,
    }))
  },
  setSnoozeThreadId: (snoozeThreadId) => {
    if (snoozeThreadId !== null) rememberOpener()
    set({ snoozeThreadId })
  },
  setImportSessionProjectId: (importSessionProjectId) => set({ importSessionProjectId }),
  setProjectSettingsId: (projectSettingsId) => {
    if (projectSettingsId !== null) rememberOpener()
    set({ projectSettingsId })
  },
  openFind: (threadId, query, messageId) =>
    set((state) => ({
      findThreadId: threadId,
      findQuery: query ?? state.findQuery,
      findMessageId: messageId ?? null,
      findFocusRequest: state.findFocusRequest + 1,
    })),
  closeFind: () => set({ findThreadId: null, findReveal: null }),
  setFindQuery: (findQuery) => set({ findQuery, findMessageId: null }),
  revealFindMatch: (match) => set({ findReveal: match && { id: ++findRevealRequests, match } }),
  setSidebarWidth: (width) => {
    const sidebarWidth = clampSize(SIDEBAR_BOUNDS, width)
    saveSize(SIDEBAR_WIDTH_KEY, sidebarWidth)
    set({ sidebarWidth })
  },
  setSidePanelWidth: (width) => {
    const clamped = width === null ? null : clampSize(SIDE_PANEL_BOUNDS, width)
    saveSize(SIDE_PANEL_WIDTH_KEY, clamped)
    set({ sidePanelWidth: clamped })
  },
  recentThreadIds: loadStrings(RECENT_THREADS_KEY),
  visitThread: (threadId) => {
    const recentThreadIds = visitRecent(get().recentThreadIds, threadId)
    localStorage.setItem(RECENT_THREADS_KEY, JSON.stringify(recentThreadIds))
    set({ recentThreadIds })
  },
  threadSwitcher: null,
  cycleThreadSwitcher: (openThreadId, step, existing) =>
    set((state) => ({
      threadSwitcher: cycleSwitcher(state.threadSwitcher, state.recentThreadIds.filter(existing), openThreadId, step),
    })),
  closeThreadSwitcher: () => set({ threadSwitcher: null }),
})

export const useUi = create<UiState>()(
  persistStore(uiState, {
    name: SIDE_PANEL_VIEWS_KEY,
    storage: createJSONStorage(() =>
      windowRole.kind === "pullRequest"
        ? notStored
        : threadPartitionedStorage(localStorage, "sidePanelViews", ownsThread),
    ),
    partialize: (state) => ({ sidePanelViews: state.sidePanelViews }),
    merge: (persisted, current) => ({
      ...current,
      sidePanelViews: storedSidePanelViews((persisted as { sidePanelViews?: unknown } | undefined)?.sidePanelViews),
    }),
  }),
)

export const leaveFloating = (threadId: string): "beside" | "page" | null => {
  const { hostId, floating, openThread, closeFloating, openPage } = useProjectPanels.getState()
  if (floating === null) return null
  const floats = floating.threadId === threadId && hostId !== null && hostId !== threadId
  if (floats && windowRole.kind === "main" && threadFitsBeside()) {
    openThread(hostId, threadId)
    useUi.getState().showView(hostId, "bot")
    return "beside"
  }
  closeFloating({ returnFocus: false })
  if (!floats) return null
  openPage?.(threadId)
  return "page"
}

export const reloadThreadSidePanelView = (threadId: string) => {
  const stored = storedThreadEntry(localStorage, SIDE_PANEL_VIEWS_KEY, "sidePanelViews", threadId)
  useUi.setState((state) => {
    const { [threadId]: _previous, ...others } = state.sidePanelViews
    return { sidePanelViews: isSidePanelViewId(stored) ? { ...others, [threadId]: stored } : others }
  })
}

export const shownPanelView = (threadId: string): SidePanelViewId | null => {
  const ui = useUi.getState()
  const panels = useProjectPanels.getState()
  const hostId = hostOf(threadId, panels)
  if (hostId === null) return selectSidePanelView(threadId)(ui)
  return (ui.sidePanelViews[hostId] ?? "bot") === "bot" ? selectProjectPanel(hostId)(panels).threadView : null
}

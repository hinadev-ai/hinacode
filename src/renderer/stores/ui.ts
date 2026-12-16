import { create } from "zustand"
import type { ChangesScope } from "../../shared/domain.ts"
import { type EnvironmentFilter, parseEnvironmentFilter } from "../../shared/environmentFilter.ts"
import type { FindMatch, FindRevealRequest } from "../lib/find.ts"
import { getPanelLayout, usePanelLayout } from "../lib/panelLayout.ts"
import type { EnvironmentId } from "../lib/rpc.ts"
import { cycleSwitcher, type ThreadSwitcher, visitRecent } from "../lib/threadSwitcher.ts"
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

export type SidePanelViewId =
  | "details"
  | "files"
  | "changes"
  | "git"
  | "pullRequests"
  | "agents"
  | "browser"
  | "tinyVm"
  | "devices"
  | "sidechat"
  | "artifacts"
  | "bot"
const sidebarTabs = ["inbox", "threads"] as const
export type SidebarTab = (typeof sidebarTabs)[number]

const inboxGroupModes = ["status", "day", "project", "none"] as const
export type InboxGroupMode = (typeof inboxGroupModes)[number]

const inboxSortModes = ["priority", "activity", "created"] as const
export type InboxSortMode = (typeof inboxSortModes)[number]

const inboxFilters = ["all", "attention", "working", "prs"] as const
export type InboxFilter = (typeof inboxFilters)[number]

type VmPlacement = "panel" | "floating"
type DevicePlacement = "panel" | "floating"
export type ComposerPicker = "model" | "effort"

const pullRequestSections = ["links", "checks", "description", "comments"] as const
export type PullRequestSection = (typeof pullRequestSections)[number]

let findRevealRequests = 0

const SIDEBAR_WIDTH_KEY = "hinacode.sidebarWidth"
const SIDEBAR_PROJECTS_KEY = "hinacode.sidebarProjects"
const SIDEBAR_ENVIRONMENTS_KEY = "hinacode.sidebarEnvironments"
const SIDEBAR_TAB_KEY = "hinacode.sidebarTab"
const INBOX_GROUP_MODE_KEY = "hinacode.inboxGroupMode"
const INBOX_SORT_MODE_KEY = "hinacode.inboxSortMode"
const INBOX_FILTER_KEY = "hinacode.inboxFilter"
const SPLIT_RATIO_KEY = "hinacode.splitRatio"
const DEVICE_COMPARE_KEY = "hinacode.deviceCompare"
const COLLAPSED_INBOX_SECTIONS_KEY = "hinacode.collapsedInboxSections"
const COLLAPSED_PROJECTS_KEY = "hinacode.collapsedProjects"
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

const loadInboxGroupMode = (): InboxGroupMode =>
  inboxGroupModes.find((mode) => mode === localStorage.getItem(INBOX_GROUP_MODE_KEY)) ?? "status"

const loadInboxSortMode = (): InboxSortMode =>
  inboxSortModes.find((mode) => mode === localStorage.getItem(INBOX_SORT_MODE_KEY)) ?? "priority"

const loadInboxFilter = (): InboxFilter =>
  inboxFilters.find((filter) => filter === localStorage.getItem(INBOX_FILTER_KEY)) ?? "all"

const loadSplitRatio = (): number => {
  const raw = Number(localStorage.getItem(SPLIT_RATIO_KEY))
  return Number.isFinite(raw) ? Math.min(70, Math.max(30, raw)) : 50
}

const isPullRequestSection = (value: string): value is PullRequestSection =>
  pullRequestSections.some((section) => section === value)

const SIDE_PANEL_WIDTH_KEY = "hinacode.sidePanelWidth"

export interface UiState {
  readonly sidebarOpen: boolean
  readonly sidebarWidth: number
  readonly sidePanelOpen: boolean
  readonly sidebarOverlayOpen: boolean
  readonly sidePanelOverlayOpen: boolean
  readonly sidebarTab: SidebarTab
  readonly inboxGroupMode: InboxGroupMode
  readonly inboxSortMode: InboxSortMode
  readonly inboxFilter: InboxFilter
  readonly splitRatio: number
  readonly deviceCompare: boolean
  readonly collapsedInboxSections: ReadonlyArray<string>
  readonly collapsedProjects: ReadonlyArray<string>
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
  readonly changesPath: string | null
  readonly changesScopes: Readonly<Record<string, ChangesScope>>
  readonly setChangesScope: (threadId: string, scope: ChangesScope) => void
  readonly vmPlacements: Readonly<Record<string, VmPlacement>>
  readonly vmFloatingWidth: number
  readonly setVmPlacement: (threadId: string, placement: VmPlacement) => void
  readonly setVmFloatingWidth: (width: number | null) => void
  readonly devicePlacements: Readonly<Record<string, DevicePlacement>>
  readonly deviceFloatingWidth: number
  readonly setDevicePlacement: (threadId: string, placement: DevicePlacement) => void
  readonly setDeviceFloatingWidth: (width: number | null) => void
  readonly fileTreeHeight: number
  readonly setFileTreeHeight: (height: number, persist?: boolean) => void
  readonly gitGraphSplit: number
  readonly setGitGraphSplit: (split: number, persist?: boolean) => void
  readonly composerFocusRequest: number
  readonly interruptRequest: number
  readonly pickerRequest: { readonly picker: ComposerPicker; readonly inSidechat: boolean } | null
  readonly addProjectOpen: boolean
  readonly resourcesOpen: boolean
  readonly shortcutsOpen: boolean
  readonly shortcutsOpenCount: number
  readonly snoozeThreadId: string | null
  readonly importSessionProjectId: string | null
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
  readonly setInboxGroupMode: (mode: InboxGroupMode) => void
  readonly setInboxSortMode: (mode: InboxSortMode) => void
  readonly setInboxFilter: (filter: InboxFilter) => void
  readonly setSplitRatio: (ratio: number, persist?: boolean) => void
  readonly setDeviceCompare: (compare: boolean) => void
  readonly setInboxSectionOpen: (section: string, open: boolean) => void
  readonly setProjectOpen: (projectKey: string, open: boolean) => void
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
  readonly setChangesPath: (path: string | null) => void
  readonly requestComposerFocus: () => void
  readonly requestInterrupt: () => void
  readonly requestPicker: (picker: ComposerPicker) => void
  readonly setAddProjectOpen: (open: boolean, environment?: EnvironmentId) => void
  readonly setResourcesOpen: (open: boolean) => void
  readonly setShortcutsOpen: (open: boolean) => void
  readonly setSnoozeThreadId: (threadId: string | null) => void
  readonly setImportSessionProjectId: (projectId: string | null) => void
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

export const useUi = create<UiState>()((set, get) => ({
  sidebarOpen: true,
  sidebarWidth: loadSize(SIDEBAR_WIDTH_KEY, SIDEBAR_BOUNDS) ?? SIDEBAR_DEFAULT_WIDTH,
  sidePanelOpen: true,
  sidebarOverlayOpen: false,
  sidePanelOverlayOpen: false,
  sidebarTab: loadSidebarTab(),
  inboxGroupMode: loadInboxGroupMode(),
  inboxSortMode: loadInboxSortMode(),
  inboxFilter: loadInboxFilter(),
  splitRatio: loadSplitRatio(),
  deviceCompare: localStorage.getItem(DEVICE_COMPARE_KEY) === "true",
  collapsedInboxSections: loadStrings(COLLAPSED_INBOX_SECTIONS_KEY),
  collapsedProjects: loadStrings(COLLAPSED_PROJECTS_KEY),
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
  changesPath: null,
  changesScopes: {},
  setChangesScope: (threadId, scope) =>
    set((state) => ({ changesScopes: { ...state.changesScopes, [threadId]: scope } })),
  vmPlacements: {},
  vmFloatingWidth: loadSize(VM_FLOATING_WIDTH_KEY, VM_FLOATING_BOUNDS) ?? VM_FLOATING_DEFAULT_WIDTH,
  setVmPlacement: (threadId, placement) =>
    set((state) => ({ vmPlacements: { ...state.vmPlacements, [threadId]: placement } })),
  setVmFloatingWidth: (width) => {
    const clamped = width === null ? null : clampSize(VM_FLOATING_BOUNDS, width)
    saveSize(VM_FLOATING_WIDTH_KEY, clamped)
    set({ vmFloatingWidth: clamped ?? VM_FLOATING_DEFAULT_WIDTH })
  },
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
  interruptRequest: 0,
  pickerRequest: null,
  addProjectOpen: false,
  resourcesOpen: false,
  shortcutsOpen: false,
  shortcutsOpenCount: 0,
  addProjectEnvironment: null,
  snoozeThreadId: null,
  importSessionProjectId: null,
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
  setInboxGroupMode: (inboxGroupMode) => {
    localStorage.setItem(INBOX_GROUP_MODE_KEY, inboxGroupMode)
    set({ inboxGroupMode })
  },
  setInboxSortMode: (inboxSortMode) => {
    localStorage.setItem(INBOX_SORT_MODE_KEY, inboxSortMode)
    set({ inboxSortMode })
  },
  setInboxFilter: (inboxFilter) => {
    localStorage.setItem(INBOX_FILTER_KEY, inboxFilter)
    set({ inboxFilter })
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
  setInboxSectionOpen: (section, open) => {
    const others = get().collapsedInboxSections.filter((collapsed) => collapsed !== section)
    const collapsedInboxSections = open ? others : [...others, section]
    localStorage.setItem(COLLAPSED_INBOX_SECTIONS_KEY, JSON.stringify(collapsedInboxSections))
    set({ collapsedInboxSections })
  },
  setProjectOpen: (projectKey, open) => {
    const others = get().collapsedProjects.filter((collapsed) => collapsed !== projectKey)
    const collapsedProjects = open ? others : [...others, projectKey]
    localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify(collapsedProjects))
    set({ collapsedProjects })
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
  showView: (threadId, view, options) =>
    set((state) => ({
      sidePanelViews: { ...state.sidePanelViews, [threadId]: view },
      lastSidePanelView: view === "browser" ? state.lastSidePanelView : view,
      viewFocusRequest: options?.focus ? view : null,
      ...showPanel(),
    })),
  toggleView: (threadId, view, options) => {
    const state = get()
    if (selectSidePanelShown(state) && selectSidePanelView(threadId)(state) === view) set(hidePanel())
    else state.showView(threadId, view, options)
  },
  clearViewFocusRequest: () => set({ viewFocusRequest: null }),
  requestViewFocus: (view) => set({ viewFocusRequest: view }),
  setChangesPath: (changesPath) => set({ changesPath }),
  requestComposerFocus: () => set((state) => ({ composerFocusRequest: state.composerFocusRequest + 1 })),
  requestInterrupt: () => set((state) => ({ interruptRequest: state.interruptRequest + 1 })),
  requestPicker: (picker) => {
    rememberOpener()
    set({ pickerRequest: { picker, inSidechat: document.activeElement?.closest("[data-sidechat]") != null } })
  },
  setAddProjectOpen: (addProjectOpen, environment = null) => {
    if (addProjectOpen) rememberOpener()
    set({ addProjectOpen, addProjectEnvironment: environment })
  },
  setResourcesOpen: (resourcesOpen) => set({ resourcesOpen }),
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
}))

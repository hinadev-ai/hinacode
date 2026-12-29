import type { useNavigate } from "@tanstack/react-router"
import { Option, Schema } from "effect"
import { create } from "zustand"
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware"
import { debouncedStateStorage } from "../lib/threadStorage.ts"
import { windowEntry } from "../lib/windowEntry.ts"

export const ThreadWorkspaceTab = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literal("thread"),
  threadId: Schema.String,
  pinned: Schema.Boolean,
})
export type ThreadWorkspaceTab = typeof ThreadWorkspaceTab.Type

export const PullRequestsWorkspaceTab = Schema.Struct({
  id: Schema.Literal("pull-requests"),
  kind: Schema.Literal("pull-requests"),
  pinned: Schema.Boolean,
})
export type PullRequestsWorkspaceTab = typeof PullRequestsWorkspaceTab.Type

export const ProjectsWorkspaceTab = Schema.Struct({
  id: Schema.Literal("projects"),
  kind: Schema.Literal("projects"),
  pinned: Schema.Boolean,
})
export type ProjectsWorkspaceTab = typeof ProjectsWorkspaceTab.Type

export const HomeWorkspaceTab = Schema.Struct({
  id: Schema.Literal("home"),
  kind: Schema.Literal("home"),
  pinned: Schema.Boolean,
})
export type HomeWorkspaceTab = typeof HomeWorkspaceTab.Type

export const WorkspaceTab = Schema.Union([
  ThreadWorkspaceTab,
  PullRequestsWorkspaceTab,
  ProjectsWorkspaceTab,
  HomeWorkspaceTab,
])
export type WorkspaceTab = typeof WorkspaceTab.Type

export type WorkspaceTabIntent = "navigate" | "foreground" | "background"

export interface WorkspaceTabsData {
  readonly tabs: ReadonlyArray<WorkspaceTab>
  readonly activeId: string | null
  readonly closed: ReadonlyArray<WorkspaceTab>
  readonly splitThreadId: string | null
}

export const EMPTY_WORKSPACE_TABS: WorkspaceTabsData = {
  tabs: [],
  activeId: null,
  closed: [],
  splitThreadId: null,
}

export const CLOSED_KEPT = 20

export const threadTabId = (threadId: string) => `thread:${threadId}`

export const threadTab = (threadId: string, pinned = false): ThreadWorkspaceTab => ({
  id: threadTabId(threadId),
  kind: "thread",
  threadId,
  pinned,
})

export const pullRequestsTab = (pinned = false): PullRequestsWorkspaceTab => ({
  id: "pull-requests",
  kind: "pull-requests",
  pinned,
})

export const projectsTab = (pinned = false): ProjectsWorkspaceTab => ({
  id: "projects",
  kind: "projects",
  pinned,
})

export const homeTab = (pinned = false): HomeWorkspaceTab => ({
  id: "home",
  kind: "home",
  pinned,
})

const partitionByPinned = (tabs: ReadonlyArray<WorkspaceTab>): ReadonlyArray<WorkspaceTab> => [
  ...tabs.filter((tab) => tab.pinned),
  ...tabs.filter((tab) => !tab.pinned),
]

export const activeTabOf = (state: WorkspaceTabsData): WorkspaceTab | null =>
  state.activeId === null ? null : (state.tabs.find((tab) => tab.id === state.activeId) ?? null)

const appendClosed = (
  closed: ReadonlyArray<WorkspaceTab>,
  leaving: ReadonlyArray<WorkspaceTab>,
): ReadonlyArray<WorkspaceTab> => {
  if (leaving.length === 0) return closed
  const leavingIds = new Set(leaving.map((tab) => tab.id))
  return [...closed.filter((tab) => !leavingIds.has(tab.id)), ...leaving].slice(-CLOSED_KEPT)
}

const retainSplit = (tabs: ReadonlyArray<WorkspaceTab>, splitThreadId: string | null): string | null =>
  splitThreadId !== null && tabs.some((tab) => tab.kind === "thread" && tab.threadId === splitThreadId)
    ? splitThreadId
    : null

const addTab = (state: WorkspaceTabsData, tab: WorkspaceTab, activate: boolean): WorkspaceTabsData => {
  const closed = state.closed.filter((candidate) => candidate.id !== tab.id)
  const tabs = tab.pinned
    ? [
        ...state.tabs.filter((candidate) => candidate.pinned),
        tab,
        ...state.tabs.filter((candidate) => !candidate.pinned),
      ]
    : [...state.tabs, tab]
  return { tabs, activeId: activate ? tab.id : state.activeId, closed, splitThreadId: state.splitThreadId }
}

const replaceActiveTab = (state: WorkspaceTabsData, tab: WorkspaceTab): WorkspaceTabsData => {
  const active = activeTabOf(state)
  if (tab.kind !== "thread" || active?.kind !== "thread" || active.pinned) return addTab(state, tab, true)
  const tabs = state.tabs.map((candidate) => (candidate.id === active.id ? tab : candidate))
  return {
    tabs,
    activeId: tab.id,
    closed: state.closed.filter((candidate) => candidate.id !== tab.id),
    splitThreadId: retainSplit(tabs, state.splitThreadId),
  }
}

export const openTab = (
  state: WorkspaceTabsData,
  tab: WorkspaceTab,
  intent: WorkspaceTabIntent = "foreground",
): WorkspaceTabsData => {
  const existing = state.tabs.find((candidate) => candidate.id === tab.id)
  if (existing !== undefined) {
    if (intent === "background" || state.activeId === existing.id) return state
    return { ...state, activeId: existing.id }
  }
  if (intent === "navigate") return replaceActiveTab(state, tab)
  return addTab(state, tab, intent === "foreground")
}

export const activateTab = (state: WorkspaceTabsData, id: string): WorkspaceTabsData => {
  if (state.activeId === id || !state.tabs.some((tab) => tab.id === id)) return state
  return { ...state, activeId: id }
}

export const closeTab = (
  state: WorkspaceTabsData,
  id: string,
): { readonly state: WorkspaceTabsData; readonly next: WorkspaceTab | null } => {
  const index = state.tabs.findIndex((tab) => tab.id === id)
  if (index === -1) return { state, next: activeTabOf(state) }
  const leaving = state.tabs[index]!
  const tabs = state.tabs.filter((tab) => tab.id !== id)
  const closed = appendClosed(state.closed, [leaving])
  const splitThreadId = retainSplit(tabs, state.splitThreadId)
  if (state.activeId !== id) {
    const nextState: WorkspaceTabsData = { tabs, activeId: state.activeId, closed, splitThreadId }
    return { state: nextState, next: activeTabOf(nextState) }
  }
  const next = tabs[index] ?? tabs[index - 1] ?? null
  return { state: { tabs, activeId: next?.id ?? null, closed, splitThreadId }, next }
}

export const closeOtherTabs = (
  state: WorkspaceTabsData,
  id: string,
): { readonly state: WorkspaceTabsData; readonly next: WorkspaceTab | null } => {
  const target = state.tabs.find((tab) => tab.id === id)
  if (target === undefined) return { state, next: activeTabOf(state) }
  const leaving = state.tabs.filter((tab) => tab.id !== id && !tab.pinned)
  const tabs = state.tabs.filter((tab) => tab.id === id || tab.pinned)
  const closed = appendClosed(state.closed, leaving)
  const splitThreadId = retainSplit(tabs, state.splitThreadId)
  return { state: { tabs, activeId: id, closed, splitThreadId }, next: target }
}

export const closeTabsToRight = (
  state: WorkspaceTabsData,
  id: string,
): { readonly state: WorkspaceTabsData; readonly next: WorkspaceTab | null } => {
  const index = state.tabs.findIndex((tab) => tab.id === id)
  if (index === -1) return { state, next: activeTabOf(state) }
  const leaving = state.tabs.filter((tab, candidateIndex) => candidateIndex > index && !tab.pinned)
  const tabs = state.tabs.filter((tab, candidateIndex) => candidateIndex <= index || tab.pinned)
  const closed = appendClosed(state.closed, leaving)
  const splitThreadId = retainSplit(tabs, state.splitThreadId)
  const active =
    state.activeId !== null && tabs.some((tab) => tab.id === state.activeId)
      ? (tabs.find((tab) => tab.id === state.activeId) ?? null)
      : (tabs.find((tab) => tab.id === id) ?? tabs.at(-1) ?? null)
  return { state: { tabs, activeId: active?.id ?? null, closed, splitThreadId }, next: active }
}

export const closeAllTabs = (
  state: WorkspaceTabsData,
): { readonly state: WorkspaceTabsData; readonly next: WorkspaceTab | null } => {
  const leaving = state.tabs.filter((tab) => !tab.pinned)
  const tabs = state.tabs.filter((tab) => tab.pinned)
  const closed = appendClosed(state.closed, leaving)
  const splitThreadId = retainSplit(tabs, state.splitThreadId)
  const active =
    state.activeId !== null && tabs.some((tab) => tab.id === state.activeId)
      ? (tabs.find((tab) => tab.id === state.activeId) ?? null)
      : (tabs.at(-1) ?? null)
  return { state: { tabs, activeId: active?.id ?? null, closed, splitThreadId }, next: active }
}

export const reopenTab = (
  state: WorkspaceTabsData,
): { readonly state: WorkspaceTabsData; readonly reopened: WorkspaceTab | null } => {
  const last = state.closed.at(-1)
  if (last === undefined) return { state, reopened: null }
  const nextState = openTab({ ...state, closed: state.closed.slice(0, -1) }, last)
  return { state: nextState, reopened: last }
}

export const togglePinTab = (state: WorkspaceTabsData, id: string): WorkspaceTabsData => {
  const target = state.tabs.find((tab) => tab.id === id)
  if (target === undefined) return state
  const rest = state.tabs.filter((tab) => tab.id !== id)
  const pinned = rest.filter((tab) => tab.pinned)
  const unpinned = rest.filter((tab) => !tab.pinned)
  const updated: WorkspaceTab = { ...target, pinned: !target.pinned }
  const tabs = updated.pinned ? [...pinned, updated, ...unpinned] : [...pinned, updated, ...unpinned]
  return { ...state, tabs }
}

export const reorderTabs = (state: WorkspaceTabsData, fromId: string, toId: string): WorkspaceTabsData => {
  if (fromId === toId) return state
  const fromIndex = state.tabs.findIndex((tab) => tab.id === fromId)
  const toIndex = state.tabs.findIndex((tab) => tab.id === toId)
  if (fromIndex === -1 || toIndex === -1) return state
  if (state.tabs[fromIndex]!.pinned !== state.tabs[toIndex]!.pinned) return state
  const next = [...state.tabs]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved!)
  return { ...state, tabs: next }
}

export const removeThreadTab = (
  state: WorkspaceTabsData,
  threadId: string,
): { readonly state: WorkspaceTabsData; readonly next: WorkspaceTab | null; readonly wasActive: boolean } => {
  const id = threadTabId(threadId)
  const closed = state.closed.filter((tab) => tab.id !== id)
  const splitThreadId = state.splitThreadId === threadId ? null : state.splitThreadId
  const index = state.tabs.findIndex((tab) => tab.id === id)
  if (index === -1) {
    return {
      state:
        closed.length === state.closed.length && splitThreadId === state.splitThreadId
          ? state
          : { ...state, closed, splitThreadId },
      next: null,
      wasActive: false,
    }
  }
  const tabs = state.tabs.filter((tab) => tab.id !== id)
  const wasActive = state.activeId === id
  if (!wasActive)
    return { state: { tabs, activeId: state.activeId, closed, splitThreadId }, next: null, wasActive: false }
  const next = tabs[index] ?? tabs[index - 1] ?? null
  return { state: { tabs, activeId: next?.id ?? null, closed, splitThreadId }, next, wasActive: true }
}

export const replaceThreadTab = (state: WorkspaceTabsData, from: string, to: string): WorkspaceTabsData => {
  const fromId = threadTabId(from)
  const leaving = state.tabs.find((tab) => tab.id === fromId)
  if (leaving === undefined) return state
  const toId = threadTabId(to)
  const tabs = state.tabs
    .filter((tab) => tab.id !== toId)
    .map((tab) => (tab.id === fromId ? threadTab(to, leaving.pinned) : tab))
  const activeId = state.activeId === fromId ? toId : state.activeId
  const splitThreadId = state.splitThreadId === from ? to : retainSplit(tabs, state.splitThreadId)
  return { ...state, tabs, activeId, splitThreadId }
}

export const openSplitTab = (state: WorkspaceTabsData, threadId: string): WorkspaceTabsData => {
  if (threadId === "") return state
  const withTab = openTab(state, threadTab(threadId), state.activeId === null ? "foreground" : "background")
  if (withTab.splitThreadId === threadId) return withTab
  return { ...withTab, splitThreadId: threadId }
}

export const closeSplitTab = (state: WorkspaceTabsData): WorkspaceTabsData =>
  state.splitThreadId === null ? state : { ...state, splitThreadId: null }

export const swapSplitTab = (
  state: WorkspaceTabsData,
  activeThreadId: string,
): { readonly state: WorkspaceTabsData; readonly nextThreadId: string | null } => {
  if (state.splitThreadId === null || state.splitThreadId === activeThreadId) {
    return { state, nextThreadId: null }
  }
  const nextThreadId = state.splitThreadId
  const withPrimary = openTab(state, threadTab(activeThreadId), "background")
  const withSwapped = openTab(withPrimary, threadTab(nextThreadId))
  return { state: { ...withSwapped, splitThreadId: activeThreadId }, nextThreadId }
}

export const adjacentTab = (state: WorkspaceTabsData, step: 1 | -1): WorkspaceTab | null => {
  if (state.tabs.length === 0) return null
  const index = state.tabs.findIndex((tab) => tab.id === state.activeId)
  if (index === -1) return state.tabs.at(step === 1 ? 0 : -1) ?? null
  return state.tabs.at((index + step) % state.tabs.length) ?? null
}

export const tabAtIndex = (state: WorkspaceTabsData, index: number): WorkspaceTab | null => {
  if (state.tabs.length === 0 || index < 0) return null
  if (index === 8 && state.tabs.length >= 9) return state.tabs.at(-1) ?? null
  return state.tabs[index] ?? null
}

export const tabForLocation = (pathname: string): WorkspaceTab | null => {
  if (pathname === "/" || pathname === "") return homeTab()
  if (pathname === "/pull-requests") return pullRequestsTab()
  if (pathname === "/projects") return projectsTab()
  if (pathname.startsWith("/thread/")) {
    const raw = pathname.slice("/thread/".length).split("/")[0] ?? ""
    if (raw === "") return null
    try {
      return threadTab(decodeURIComponent(raw))
    } catch {
      return threadTab(raw)
    }
  }
  return null
}

export const navigateToTab = (navigate: ReturnType<typeof useNavigate>, tab: WorkspaceTab | null) => {
  if (tab === null || tab.kind === "home") {
    void navigate({ to: "/" })
    return
  }
  if (tab.kind === "pull-requests") {
    void navigate({ to: "/pull-requests" })
    return
  }
  if (tab.kind === "projects") {
    void navigate({ to: "/projects" })
    return
  }
  void navigate({ to: "/thread/$threadId", params: { threadId: tab.threadId } })
}

const decodeTab = Schema.decodeUnknownOption(WorkspaceTab)

const normalizeTab = (value: unknown): WorkspaceTab | undefined => {
  const parsed = Option.getOrUndefined(decodeTab(value))
  if (parsed === undefined) return undefined
  if (parsed.kind === "thread") {
    if (parsed.threadId === "") return undefined
    return { ...parsed, id: threadTabId(parsed.threadId) }
  }
  return parsed
}

const decodeTabs = (value: unknown): Array<WorkspaceTab> => {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.flatMap((candidate) => {
    const tab = normalizeTab(candidate)
    if (tab === undefined || seen.has(tab.id)) return []
    seen.add(tab.id)
    return [tab]
  })
}

export const normalizeWorkspaceTabs = (value: unknown): WorkspaceTabsData => {
  if (typeof value !== "object" || value === null) return EMPTY_WORKSPACE_TABS
  const stored = value as Record<string, unknown>
  const tabs = partitionByPinned(decodeTabs(stored["tabs"]))
  const openIds = new Set(tabs.map((tab) => tab.id))
  const closed = decodeTabs(stored["closed"])
    .filter((tab) => !openIds.has(tab.id))
    .slice(-CLOSED_KEPT)
  const storedActive = typeof stored["activeId"] === "string" ? stored["activeId"] : null
  const activeId = storedActive !== null && openIds.has(storedActive) ? storedActive : (tabs[0]?.id ?? null)
  const storedSplit =
    typeof stored["splitThreadId"] === "string" && stored["splitThreadId"] !== "" ? stored["splitThreadId"] : null
  const splitThreadId = storedSplit !== null && openIds.has(threadTabId(storedSplit)) ? storedSplit : null
  return { tabs, activeId, closed, splitThreadId }
}

interface WorkspaceTabsState extends WorkspaceTabsData {
  readonly open: (tab: WorkspaceTab, intent?: WorkspaceTabIntent) => void
  readonly activate: (id: string) => void
  readonly close: (id: string) => WorkspaceTab | null
  readonly closeOthers: (id: string) => WorkspaceTab | null
  readonly closeToRight: (id: string) => WorkspaceTab | null
  readonly closeAll: () => WorkspaceTab | null
  readonly reopen: () => WorkspaceTab | null
  readonly togglePin: (id: string) => void
  readonly reorder: (fromId: string, toId: string) => void
  readonly removeThread: (threadId: string) => WorkspaceTab | null
  readonly replaceThread: (from: string, to: string) => void
  readonly openSplit: (threadId: string) => void
  readonly closeSplit: () => void
  readonly swapSplit: (activeThreadId: string) => string | null
  readonly adjacent: (step: 1 | -1) => WorkspaceTab | null
  readonly atIndex: (index: number) => WorkspaceTab | null
}

const notStored: StateStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
const workspaceTabsStorage: StateStorage =
  windowEntry === null && typeof localStorage !== "undefined" ? debouncedStateStorage(localStorage) : notStored

const STORAGE_KEY = "hinacode.workspaceTabs"

const dataOf = (state: WorkspaceTabsData): WorkspaceTabsData => ({
  tabs: state.tabs,
  activeId: state.activeId,
  closed: state.closed,
  splitThreadId: state.splitThreadId,
})

export const useWorkspaceTabs = create<WorkspaceTabsState>()(
  persist(
    (set, get) => ({
      ...EMPTY_WORKSPACE_TABS,
      open: (tab, intent) => set((state) => openTab(state, tab, intent)),
      activate: (id) => set((state) => activateTab(dataOf(state), id)),
      close: (id) => {
        const result = closeTab(dataOf(get()), id)
        set(result.state)
        return result.next
      },
      closeOthers: (id) => {
        const result = closeOtherTabs(dataOf(get()), id)
        set(result.state)
        return result.next
      },
      closeToRight: (id) => {
        const result = closeTabsToRight(dataOf(get()), id)
        set(result.state)
        return result.next
      },
      closeAll: () => {
        const result = closeAllTabs(dataOf(get()))
        set(result.state)
        return result.next
      },
      reopen: () => {
        const result = reopenTab(dataOf(get()))
        set(result.state)
        return result.reopened
      },
      togglePin: (id) => set((state) => togglePinTab(dataOf(state), id)),
      reorder: (fromId, toId) => set((state) => reorderTabs(dataOf(state), fromId, toId)),
      removeThread: (threadId) => {
        const result = removeThreadTab(dataOf(get()), threadId)
        set(result.state)
        return result.wasActive ? result.next : null
      },
      replaceThread: (from, to) => set((state) => replaceThreadTab(dataOf(state), from, to)),
      openSplit: (threadId) => set((state) => openSplitTab(dataOf(state), threadId)),
      closeSplit: () => set((state) => closeSplitTab(dataOf(state))),
      swapSplit: (activeThreadId) => {
        const result = swapSplitTab(dataOf(get()), activeThreadId)
        set(result.state)
        return result.nextThreadId
      },
      adjacent: (step) => adjacentTab(dataOf(get()), step),
      atIndex: (index) => tabAtIndex(dataOf(get()), index),
    }),
    {
      name: STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => workspaceTabsStorage),
      partialize: (state) => dataOf(state),
      migrate: () => EMPTY_WORKSPACE_TABS,
      merge: (persisted, current) => ({
        ...current,
        ...normalizeWorkspaceTabs(persisted),
      }),
    },
  ),
)

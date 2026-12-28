import { Option, Schema } from "effect"
import { create } from "zustand"
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware"
import { storedThreadEntry, threadPartitionedStorage } from "../lib/threadStorage.ts"
import { windowRole } from "../lib/windowEntry.ts"
import { SidePanelViewId } from "./sidePanelViewIds.ts"
import { ownsThread } from "./threadWindows.ts"

export const ProjectPanel = Schema.Struct({
  threadId: Schema.NullOr(Schema.String),
  threadView: Schema.NullOr(SidePanelViewId),
  threadViews: Schema.Array(SidePanelViewId),
  views: Schema.Array(SidePanelViewId),
})
export type ProjectPanel = typeof ProjectPanel.Type

export const EMPTY_PROJECT_PANEL: ProjectPanel = { threadId: null, threadView: null, threadViews: [], views: [] }

export const projectOnlyViews: ReadonlyArray<SidePanelViewId> = ["bot", "context"]
export const fixedProjectViews: ReadonlyArray<SidePanelViewId> = [...projectOnlyViews, "agents"]

export const showsComposer = (threadView: SidePanelViewId | null) => threadView === null || threadView === "changes"

const withView = (views: ReadonlyArray<SidePanelViewId>, view: SidePanelViewId) =>
  views.includes(view) ? views : [...views, view]

export const openThread = (panel: ProjectPanel, threadId: string): ProjectPanel =>
  panel.threadId === threadId
    ? { ...panel, threadView: null }
    : { ...panel, threadId, threadView: null, threadViews: [] }

export const closeThread = (panel: ProjectPanel): ProjectPanel => ({
  ...panel,
  threadId: null,
  threadView: null,
  threadViews: [],
})

export const showThreadView = (panel: ProjectPanel, view: SidePanelViewId | null): ProjectPanel =>
  panel.threadId === null
    ? panel
    : { ...panel, threadView: view, threadViews: view === null ? panel.threadViews : withView(panel.threadViews, view) }

export const closeThreadView = (panel: ProjectPanel, view: SidePanelViewId): ProjectPanel => ({
  ...panel,
  threadView: panel.threadView === view ? null : panel.threadView,
  threadViews: panel.threadViews.filter((each) => each !== view),
})

export const keepView = (panel: ProjectPanel, view: SidePanelViewId): ProjectPanel =>
  fixedProjectViews.includes(view) ? panel : { ...panel, views: withView(panel.views, view) }

export const closeView = (panel: ProjectPanel, view: SidePanelViewId): ProjectPanel => ({
  ...panel,
  views: panel.views.filter((each) => each !== view),
})

interface ProjectPanelsState {
  readonly panels: Readonly<Record<string, ProjectPanel>>
  readonly hostId: string | null
  readonly focusedThreadId: string | null
  readonly visibleThreadId: string | null
  readonly composerThreadId: string | null
  readonly agent: string | null
  readonly visit: (hostId: string) => () => void
  readonly change: (hostId: string, next: (panel: ProjectPanel) => ProjectPanel) => void
  readonly openThread: (hostId: string, threadId: string) => void
  readonly closeThread: (hostId: string) => void
  readonly replaceThread: (from: string, to: string) => void
  readonly focusPane: (threadId: string | null) => void
  readonly leavePane: (threadId: string) => void
  readonly showTranscript: (threadId: string) => () => void
  readonly showComposer: (threadId: string) => () => void
  readonly showAgent: (agent: string | null) => void
  readonly forget: (threadId: string) => void
}

export const selectProjectPanel = (hostId: string) => (state: Pick<ProjectPanelsState, "panels">) =>
  state.panels[hostId] ?? EMPTY_PROJECT_PANEL

export const hostOf = (threadId: string, state: Pick<ProjectPanelsState, "panels" | "hostId">) =>
  state.hostId !== null && state.hostId !== threadId && selectProjectPanel(state.hostId)(state).threadId === threadId
    ? state.hostId
    : null

export const takesPaneRequests = (
  threadId: string,
  state: Pick<ProjectPanelsState, "panels" | "hostId" | "focusedThreadId">,
) => {
  if (hostOf(threadId, state) !== null) return state.focusedThreadId === threadId
  return state.hostId !== threadId || state.focusedThreadId === null
}

const decodePanel = Schema.decodeUnknownOption(ProjectPanel)

export const normalizePanels = (value: unknown): Readonly<Record<string, ProjectPanel>> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(
        Object.entries(value).flatMap(([hostId, stored]) =>
          Option.match(decodePanel(stored), { onNone: () => [], onSome: (panel) => [[hostId, panel]] }),
        ),
      )
    : {}

const notStored: StateStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }

const STORAGE_KEY = "hinacode.projectPanels"

export const useProjectPanels = create<ProjectPanelsState>()(
  persist(
    (set, get) => ({
      panels: {},
      hostId: null,
      focusedThreadId: null,
      visibleThreadId: null,
      composerThreadId: null,
      agent: null,
      visit: (hostId) => {
        set({ hostId })
        return () => {
          if (get().hostId === hostId) set({ hostId: null, focusedThreadId: null, agent: null })
        }
      },
      change: (hostId, next) =>
        set((state) => ({ panels: { ...state.panels, [hostId]: next(selectProjectPanel(hostId)(state)) } })),
      openThread: (hostId, threadId) => {
        get().change(hostId, (panel) => openThread(panel, threadId))
        set({ focusedThreadId: threadId, agent: null })
      },
      closeThread: (hostId) => {
        get().change(hostId, closeThread)
        set({ focusedThreadId: null, agent: null })
      },
      replaceThread: (from, to) =>
        set(({ panels, focusedThreadId }) => ({
          panels: Object.fromEntries(
            Object.entries(panels).map(([hostId, panel]) => [
              hostId,
              panel.threadId === from ? { ...panel, threadId: to } : panel,
            ]),
          ),
          focusedThreadId: focusedThreadId === from ? to : focusedThreadId,
        })),
      focusPane: (focusedThreadId) => set({ focusedThreadId }),
      leavePane: (threadId) => {
        if (get().focusedThreadId === threadId) set({ focusedThreadId: null })
      },
      showTranscript: (visibleThreadId) => {
        set({ visibleThreadId })
        return () => {
          if (get().visibleThreadId === visibleThreadId) set({ visibleThreadId: null })
        }
      },
      showComposer: (composerThreadId) => {
        set({ composerThreadId })
        return () => {
          if (get().composerThreadId === composerThreadId) set({ composerThreadId: null })
        }
      },
      showAgent: (agent) => set({ agent }),
      forget: (threadId) =>
        set((state) => ({
          panels: Object.fromEntries(
            Object.entries(state.panels)
              .filter(([hostId]) => hostId !== threadId)
              .map(([hostId, panel]) => [hostId, panel.threadId === threadId ? closeThread(panel) : panel]),
          ),
        })),
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() =>
        windowRole.kind === "pullRequest" ? notStored : threadPartitionedStorage(localStorage, "panels", ownsThread),
      ),
      partialize: (state) => ({ panels: state.panels }),
      merge: (persisted, current) => ({
        ...current,
        panels: normalizePanels((persisted as { panels?: unknown } | undefined)?.panels),
      }),
    },
  ),
)

export const reloadProjectPanel = (hostId: string) => {
  const stored = normalizePanels({ [hostId]: storedThreadEntry(localStorage, STORAGE_KEY, "panels", hostId) })
  useProjectPanels.getState().change(hostId, () => stored[hostId] ?? EMPTY_PROJECT_PANEL)
}

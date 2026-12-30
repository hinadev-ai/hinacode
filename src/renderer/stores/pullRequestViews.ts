import { create } from "zustand"
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware"
import type { ChecksStatus, PullRequestStatus } from "../../shared/domain.ts"
import { type PullRequestDetailTab, pullRequestDetailTabs } from "../lib/pullRequestSurface.ts"
import { debouncedStateStorage } from "../lib/threadStorage.ts"
import { type WindowRole, windowRole } from "../lib/windowEntry.ts"

export interface PullRequestView {
  readonly detailTab: PullRequestDetailTab
  readonly comment: string
  readonly scrollTop: number
  readonly openThreads: ReadonlyArray<string>
  readonly loadedHead: string | null
  readonly checksExpanded: boolean | null
}

export interface PullRequestTabMeta {
  readonly status: PullRequestStatus
  readonly title: string
  readonly checks: ChecksStatus | null
}

const emptyView: PullRequestView = {
  detailTab: "summary",
  comment: "",
  scrollTop: 0,
  openThreads: [],
  loadedHead: null,
  checksExpanded: null,
}

const REMEMBERED_URLS = 50

const notStored: StateStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }

const storageFor: Record<WindowRole["kind"], () => StateStorage> = {
  main: () => (typeof window !== "undefined" ? debouncedStateStorage(window.localStorage) : notStored),
  thread: () =>
    typeof window !== "undefined"
      ? { getItem: (name) => window.localStorage.getItem(name), setItem: () => {}, removeItem: () => {} }
      : notStored,
  pullRequest: () => notStored,
}

interface PullRequestViewsState {
  readonly byUrl: Readonly<Record<string, PullRequestView>>
  readonly metaByUrl: Readonly<Record<string, PullRequestTabMeta>>
  readonly update: (url: string, change: (view: PullRequestView) => Partial<PullRequestView>) => void
  readonly recordMeta: (entries: ReadonlyArray<readonly [string, PullRequestTabMeta]>) => void
}

type StoredView = Pick<PullRequestView, "detailTab" | "comment">

const isDetailTab = (value: unknown): value is PullRequestDetailTab =>
  pullRequestDetailTabs.some((tab) => tab === value)

const restoredViews = (persisted: unknown): Record<string, PullRequestView> => {
  const stored: unknown = (persisted as { byUrl?: unknown } | null)?.byUrl
  if (typeof stored !== "object" || stored === null) return {}
  return Object.fromEntries(
    Object.entries(stored).flatMap(([url, view]: [string, unknown]) => {
      if (typeof view !== "object" || view === null) return []
      const { detailTab, comment } = view as Partial<Record<keyof StoredView, unknown>>
      return [
        [
          url,
          {
            ...emptyView,
            detailTab: isDetailTab(detailTab) ? detailTab : emptyView.detailTab,
            comment: typeof comment === "string" ? comment : "",
          },
        ],
      ]
    }),
  )
}

const storedViews = (byUrl: Readonly<Record<string, PullRequestView>>): Record<string, StoredView> =>
  Object.fromEntries(
    Object.entries(byUrl)
      .filter(([, view]) => view.detailTab !== emptyView.detailTab || view.comment !== "")
      .slice(-REMEMBERED_URLS)
      .map(([url, { detailTab, comment }]) => [url, { detailTab, comment }]),
  )

const sameMeta = (a: PullRequestTabMeta | undefined, b: PullRequestTabMeta) =>
  a !== undefined && a.status === b.status && a.title === b.title && a.checks === b.checks

export const usePullRequestViews = create<PullRequestViewsState>()(
  persist(
    (set) => ({
      byUrl: {},
      metaByUrl: {},
      update: (url, change) =>
        set((state) => {
          const { [url]: previous = emptyView, ...rest } = state.byUrl
          return { byUrl: { ...rest, [url]: { ...previous, ...change(previous) } } }
        }),
      recordMeta: (entries) =>
        set((state) => {
          const changed = entries.filter(([url, meta]) => !sameMeta(state.metaByUrl[url], meta))
          if (changed.length === 0) return state
          const next = { ...state.metaByUrl }
          for (const [url, meta] of changed) next[url] = meta
          return { metaByUrl: next }
        }),
    }),
    {
      name: "hinacode.pullRequestPanels",
      storage: createJSONStorage(() => storageFor[windowRole.kind]()),
      partialize: (state) => ({ byUrl: storedViews(state.byUrl) }),
      merge: (persisted, current) => ({ ...current, byUrl: { ...restoredViews(persisted), ...current.byUrl } }),
    },
  ),
)

export const usePullRequestView = <K extends keyof PullRequestView>(url: string, key: K): PullRequestView[K] =>
  usePullRequestViews((state) => (state.byUrl[url] ?? emptyView)[key])

export const usePullRequestMeta = (url: string): PullRequestTabMeta | undefined =>
  usePullRequestViews((state) => state.metaByUrl[url])

export const recordPullRequestMeta = (entries: ReadonlyArray<readonly [string, PullRequestTabMeta]>) =>
  usePullRequestViews.getState().recordMeta(entries)

export const updatePullRequestView = (url: string, change: Partial<PullRequestView>) =>
  usePullRequestViews.getState().update(url, () => change)

export const toggleOpenThread = (url: string, threadId: string) =>
  usePullRequestViews.getState().update(url, ({ openThreads }) => ({
    openThreads: openThreads.includes(threadId)
      ? openThreads.filter((open) => open !== threadId)
      : [...openThreads, threadId],
  }))

export const setDetailTab = (url: string, detailTab: PullRequestDetailTab) => updatePullRequestView(url, { detailTab })

export const useDetailTab = (url: string) =>
  [usePullRequestView(url, "detailTab"), (tab: PullRequestDetailTab) => setDetailTab(url, tab)] as const

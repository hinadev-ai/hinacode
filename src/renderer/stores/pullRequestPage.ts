import { Option, Schema } from "effect"
import { create } from "zustand"
import { clampSize, loadSize, PULL_REQUEST_LIST_BOUNDS, saveSize } from "../lib/panelSize.ts"
import {
  defaultPullRequestFilters,
  PullRequestFilters,
  PullRequestGroupMode,
  type PullRequestLens,
  SavedPullRequestView,
} from "../lib/pullRequestFilters.ts"

const FILTERS_KEY = "hinacode.pullRequestFilters"
const VIEWS_KEY = "hinacode.pullRequestViews"
const GROUP_KEY = "hinacode.pullRequestGroupBy"
const LIST_WIDTH_KEY = "hinacode.pullRequestListWidth"

const load = <A>(key: string, schema: Schema.Codec<A, unknown>, fallback: A): A => {
  const stored = localStorage.getItem(key)
  if (stored === null) return fallback
  return Option.getOrElse(Schema.decodeUnknownOption(Schema.fromJsonString(schema))(stored), () => fallback)
}

const save = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value))

const SavedViews = Schema.Array(SavedPullRequestView)

interface PullRequestPageState {
  readonly filters: PullRequestFilters
  readonly views: ReadonlyArray<SavedPullRequestView>
  readonly groupBy: PullRequestGroupMode
  readonly lens: PullRequestLens
  readonly listWidth: number | null
  readonly setFilters: (patch: Partial<PullRequestFilters>) => void
  readonly setGroupBy: (groupBy: PullRequestGroupMode) => void
  readonly setListWidth: (width: number | null) => void
  readonly toggleLens: (lens: Exclude<PullRequestLens, "none">) => void
  readonly clearLens: () => void
  readonly saveView: (name: string) => void
  readonly applyView: (id: string) => void
  readonly deleteView: (id: string) => void
}

export const usePullRequestPage = create<PullRequestPageState>()((set, get) => ({
  filters: load(FILTERS_KEY, PullRequestFilters, defaultPullRequestFilters),
  views: load(VIEWS_KEY, SavedViews, []),
  groupBy: load(GROUP_KEY, PullRequestGroupMode, "repository"),
  lens: "none",
  listWidth: loadSize(LIST_WIDTH_KEY, PULL_REQUEST_LIST_BOUNDS),
  setFilters: (patch) => {
    const filters = { ...get().filters, ...patch }
    save(FILTERS_KEY, filters)
    set({ filters })
  },
  setGroupBy: (groupBy) => {
    save(GROUP_KEY, groupBy)
    set({ groupBy })
  },
  setListWidth: (width) => {
    const listWidth = width === null ? null : clampSize(PULL_REQUEST_LIST_BOUNDS, width)
    saveSize(LIST_WIDTH_KEY, listWidth)
    set({ listWidth })
  },
  toggleLens: (target) => set((state) => ({ lens: state.lens === target ? "none" : target })),
  clearLens: () => set({ lens: "none" }),
  saveView: (name) => {
    const views = [...get().views, { id: crypto.randomUUID(), name, filters: get().filters }]
    save(VIEWS_KEY, views)
    set({ views })
  },
  applyView: (id) => {
    const view = get().views.find((candidate) => candidate.id === id)
    if (view) get().setFilters(view.filters)
  },
  deleteView: (id) => {
    const views = get().views.filter((view) => view.id !== id)
    save(VIEWS_KEY, views)
    set({ views })
  },
}))

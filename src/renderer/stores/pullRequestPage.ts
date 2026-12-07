import { Option, Schema } from "effect"
import { create } from "zustand"
import { defaultPullRequestFilters, PullRequestFilters, SavedPullRequestView } from "../lib/pullRequestFilters.ts"

const FILTERS_KEY = "hinacode.pullRequestFilters"
const VIEWS_KEY = "hinacode.pullRequestViews"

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
  readonly setFilters: (patch: Partial<PullRequestFilters>) => void
  readonly saveView: (name: string) => void
  readonly applyView: (id: string) => void
  readonly deleteView: (id: string) => void
}

export const usePullRequestPage = create<PullRequestPageState>()((set, get) => ({
  filters: load(FILTERS_KEY, PullRequestFilters, defaultPullRequestFilters),
  views: load(VIEWS_KEY, SavedViews, []),
  setFilters: (patch) => {
    const filters = { ...get().filters, ...patch }
    save(FILTERS_KEY, filters)
    set({ filters })
  },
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

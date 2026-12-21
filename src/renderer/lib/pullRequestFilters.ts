import { Effect, Schema } from "effect"
import { ChecksStatus, type PullRequestListItem, ReviewStatus } from "../../shared/domain.ts"

export const PullRequestInvolvement = Schema.Literals(["all", "reviewing", "authored"])
export type PullRequestInvolvement = typeof PullRequestInvolvement.Type

export const PullRequestGroupMode = Schema.Literals(["repository", "triage"])
export type PullRequestGroupMode = typeof PullRequestGroupMode.Type

export const PullRequestLens = Schema.Literals(["none", "attention", "ready", "threads"])
export type PullRequestLens = typeof PullRequestLens.Type

export type PullRequestTriageBucket = "attention" | "ready" | "active" | "drafts"

export interface PullRequestRepositoryOption {
  readonly key: string
  readonly label: string
  readonly count: number
}

export const PullRequestFilters = Schema.Struct({
  involvement: PullRequestInvolvement,
  drafts: Schema.Literals(["all", "only", "hide"]),
  review: Schema.Union([Schema.Literals(["any", "none"]), ReviewStatus]),
  checks: Schema.Union([Schema.Literals(["any", "none"]), ChecksStatus]),
  repositories: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  query: Schema.String,
})
export type PullRequestFilters = typeof PullRequestFilters.Type

export const SavedPullRequestView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  filters: PullRequestFilters,
})
export type SavedPullRequestView = typeof SavedPullRequestView.Type

export const defaultPullRequestFilters: PullRequestFilters = {
  involvement: "all",
  drafts: "all",
  review: "any",
  checks: "any",
  repositories: [],
  query: "",
}

export const repositoryFilterKey = (projectId: string, folder: string | null): string =>
  folder === null ? projectId : `${projectId}:${folder}`

export const matchesProjectRepositories = (projectId: string, repositories: ReadonlyArray<string>): boolean =>
  repositories.length === 0 || repositories.some((key) => key === projectId || key.startsWith(`${projectId}:`))

export const matchesRepository = (
  projectId: string,
  folder: string | null,
  repositories: ReadonlyArray<string>,
): boolean => repositories.length === 0 || repositories.includes(repositoryFilterKey(projectId, folder))

export const toggleRepositoryFilter = (
  repositories: ReadonlyArray<string>,
  key: string,
  selected: boolean,
): ReadonlyArray<string> => {
  const without = repositories.filter((entry) => entry !== key)
  return selected ? [...without, key] : without
}

export const samePullRequestFilters = (left: PullRequestFilters, right: PullRequestFilters): boolean =>
  left.involvement === right.involvement &&
  left.drafts === right.drafts &&
  left.review === right.review &&
  left.checks === right.checks &&
  left.query === right.query &&
  left.repositories.length === right.repositories.length &&
  left.repositories.every((key) => right.repositories.includes(key))

export const needsAttention = (item: PullRequestListItem): boolean =>
  item.checks === "failing" || item.review === "changesRequested" || item.viewerReviewRequested

export const isReadyToMerge = (item: PullRequestListItem): boolean =>
  item.status === "open" &&
  item.checks !== "failing" &&
  item.checks !== "pending" &&
  item.review !== "changesRequested" &&
  item.review !== "reviewRequired" &&
  (item.checks === "passing" || item.review === "approved")

export const triageBucketOf = (item: PullRequestListItem): PullRequestTriageBucket => {
  if (needsAttention(item)) return "attention"
  if (item.status === "draft") return "drafts"
  if (isReadyToMerge(item)) return "ready"
  return "active"
}

export const matchesLens = (
  item: PullRequestListItem,
  lens: PullRequestLens,
  linkedThreads?: ReadonlyMap<string, string>,
): boolean => {
  if (lens === "none") return true
  if (lens === "attention") return needsAttention(item)
  if (lens === "ready") return isReadyToMerge(item)
  return linkedThreads?.has(item.url) ?? false
}

const matchesInvolvement = (item: PullRequestListItem, involvement: PullRequestInvolvement) =>
  involvement === "all" || (involvement === "authored" ? item.viewerIsAuthor : item.viewerReviewRequested)

const matchesDrafts = (item: PullRequestListItem, drafts: PullRequestFilters["drafts"]) =>
  drafts === "all" || (item.status === "draft") === (drafts === "only")

const matchesState = <S extends string>(state: S | null, wanted: S | "any" | "none") =>
  wanted === "any" || state === (wanted === "none" ? null : wanted)

const matchesQuery = (item: PullRequestListItem, query: string) => {
  const needle = query.trim().toLocaleLowerCase()
  if (needle === "") return true
  const number = /^[#!]?(\d+)$/.exec(needle)?.[1]
  return (
    String(item.number) === number ||
    [item.title, item.author, item.headRefName, item.baseRefName].some((text) =>
      text.toLocaleLowerCase().includes(needle),
    )
  )
}

export const filterPullRequests = (
  items: ReadonlyArray<PullRequestListItem>,
  filters: PullRequestFilters,
  options?: { readonly lens?: PullRequestLens; readonly linkedThreads?: ReadonlyMap<string, string> },
): ReadonlyArray<PullRequestListItem> => {
  const lens = options?.lens ?? "none"
  return items.filter(
    (item) =>
      matchesInvolvement(item, filters.involvement) &&
      matchesDrafts(item, filters.drafts) &&
      matchesState(item.review, filters.review) &&
      matchesState(item.checks, filters.checks) &&
      matchesQuery(item, filters.query) &&
      matchesLens(item, lens, options?.linkedThreads),
  )
}

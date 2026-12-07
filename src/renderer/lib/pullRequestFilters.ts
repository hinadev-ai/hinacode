import { Schema } from "effect"
import { ChecksStatus, type PullRequestListItem, ReviewStatus } from "../../shared/domain.ts"

export const PullRequestInvolvement = Schema.Literals(["all", "reviewing", "authored"])
export type PullRequestInvolvement = typeof PullRequestInvolvement.Type

export const PullRequestFilters = Schema.Struct({
  involvement: PullRequestInvolvement,
  drafts: Schema.Literals(["all", "only", "hide"]),
  review: Schema.Union([Schema.Literals(["any", "none"]), ReviewStatus]),
  checks: Schema.Union([Schema.Literals(["any", "none"]), ChecksStatus]),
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
  query: "",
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
    [item.title, item.author, item.headRefName].some((text) => text.toLocaleLowerCase().includes(needle))
  )
}

export const filterPullRequests = (
  items: ReadonlyArray<PullRequestListItem>,
  filters: PullRequestFilters,
): ReadonlyArray<PullRequestListItem> =>
  items.filter(
    (item) =>
      matchesInvolvement(item, filters.involvement) &&
      matchesDrafts(item, filters.drafts) &&
      matchesState(item.review, filters.review) &&
      matchesState(item.checks, filters.checks) &&
      matchesQuery(item, filters.query),
  )

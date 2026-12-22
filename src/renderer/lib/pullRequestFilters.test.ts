import { describe, expect, test } from "@effect/vitest"
import { Option, Schema } from "effect"
import type { PullRequestListItem } from "../../shared/domain.ts"
import {
  defaultPullRequestFilters,
  filterPullRequests,
  isReadyToMerge,
  matchesProjectRepositories,
  matchesRepository,
  needsAttention,
  PullRequestFilters,
  repositoryFilterKey,
  samePullRequestFilters,
  toggleRepositoryFilter,
  triageBucketOf,
} from "./pullRequestFilters.ts"

const item = (number: number, fields: Partial<PullRequestListItem> = {}): PullRequestListItem => ({
  url: `https://github.com/acme/app/pull/${number}`,
  number,
  title: `Pull request ${number}`,
  status: "open",
  checks: null,
  review: null,
  author: "someone",
  headRefName: `branch-${number}`,
  baseRefName: "main",
  additions: 1,
  deletions: 1,
  updatedAt: "2026-12-01T00:00:00.000Z",
  viewerIsAuthor: false,
  viewerReviewRequested: false,
  ...fields,
})

const items = [
  item(1, { viewerIsAuthor: true, status: "draft", checks: "passing", review: "approved" }),
  item(2, { viewerReviewRequested: true, checks: "failing", review: "changesRequested", author: "Kalan" }),
  item(3, { checks: "pending", review: "reviewRequired", title: "Fix #12 login redirect" }),
  item(12, { headRefName: "feat/Search-Box", checks: "passing" }),
]

const numbersFor = (filters: Partial<PullRequestFilters>) =>
  filterPullRequests(items, { ...defaultPullRequestFilters, ...filters }).map((pullRequest) => pullRequest.number)

describe("filterPullRequests", () => {
  test("the default filters keep every pull request", () => {
    expect(numbersFor({})).toStrictEqual([1, 2, 3, 12])
  })

  test("involvement keeps the ones I authored or am asked to review", () => {
    expect(numbersFor({ involvement: "authored" })).toStrictEqual([1])
    expect(numbersFor({ involvement: "reviewing" })).toStrictEqual([2])
  })

  test("drafts can be kept alone or hidden", () => {
    expect(numbersFor({ drafts: "only" })).toStrictEqual([1])
    expect(numbersFor({ drafts: "hide" })).toStrictEqual([2, 3, 12])
  })

  test("review matches a state, or no review at all", () => {
    expect(numbersFor({ review: "approved" })).toStrictEqual([1])
    expect(numbersFor({ review: "changesRequested" })).toStrictEqual([2])
    expect(numbersFor({ review: "reviewRequired" })).toStrictEqual([3])
    expect(numbersFor({ review: "none" })).toStrictEqual([12])
  })

  test("checks match a state, or no checks at all", () => {
    const withUnchecked = [...items.slice(0, 3), item(12, { headRefName: "feat/Search-Box" })]
    const queryChecks = (checks: PullRequestFilters["checks"]) =>
      filterPullRequests(withUnchecked, { ...defaultPullRequestFilters, checks }).map((pr) => pr.number)
    expect(queryChecks("passing")).toStrictEqual([1])
    expect(queryChecks("failing")).toStrictEqual([2])
    expect(queryChecks("pending")).toStrictEqual([3])
    expect(queryChecks("none")).toStrictEqual([12])
  })

  test("search matches the number with or without its prefix", () => {
    expect(numbersFor({ query: "12" })).toStrictEqual([3, 12])
    expect(numbersFor({ query: "#12" })).toStrictEqual([3, 12])
    expect(numbersFor({ query: "!2" })).toStrictEqual([2])
  })

  test("search matches title, author and branch without regard to case", () => {
    expect(numbersFor({ query: "LOGIN" })).toStrictEqual([3])
    expect(numbersFor({ query: "kalan" })).toStrictEqual([2])
    expect(numbersFor({ query: " search-box " })).toStrictEqual([12])
  })

  test("filters combine", () => {
    expect(numbersFor({ drafts: "hide", checks: "failing", query: "kalan" })).toStrictEqual([2])
    expect(numbersFor({ involvement: "authored", drafts: "hide" })).toStrictEqual([])
  })

  test("triage buckets classify attention, ready, active and draft items", () => {
    expect(triageBucketOf(items[0]!)).toBe("drafts")
    expect(triageBucketOf(items[1]!)).toBe("attention")
    expect(triageBucketOf(items[2]!)).toBe("active")
    expect(triageBucketOf(items[3]!)).toBe("ready")
    expect(needsAttention(items[1]!)).toBe(true)
    expect(isReadyToMerge(items[3]!)).toBe(true)
  })

  test("lenses narrow by attention, readiness and linked threads", () => {
    const linked = new Map([[items[2]!.url, "thread-3"]])
    expect(
      filterPullRequests(items, defaultPullRequestFilters, { lens: "attention" }).map((p) => p.number),
    ).toStrictEqual([2])
    expect(filterPullRequests(items, defaultPullRequestFilters, { lens: "ready" }).map((p) => p.number)).toStrictEqual([
      12,
    ])
    expect(
      filterPullRequests(items, defaultPullRequestFilters, { lens: "threads", linkedThreads: linked }).map(
        (p) => p.number,
      ),
    ).toStrictEqual([3])
  })

  test("repository filters match single-repo and multi-repo entries and decode legacy saved filters", () => {
    expect(repositoryFilterKey("web", null)).toBe("web")
    expect(repositoryFilterKey("mono", "app")).toBe("mono:app")

    expect(matchesProjectRepositories("web", [])).toBe(true)
    expect(matchesProjectRepositories("mono", ["mono:app"])).toBe(true)
    expect(matchesProjectRepositories("web", ["mono:app"])).toBe(false)

    expect(matchesRepository("mono", "app", ["mono:app"])).toBe(true)
    expect(matchesRepository("mono", "docs", ["mono:app"])).toBe(false)
    expect(matchesRepository("mono", "app", ["mono"])).toBe(false)

    expect(toggleRepositoryFilter(["web"], "mono:app", true)).toStrictEqual(["web", "mono:app"])
    expect(toggleRepositoryFilter(["web", "mono:app"], "web", false)).toStrictEqual(["mono:app"])

    expect(
      samePullRequestFilters(
        { ...defaultPullRequestFilters, repositories: ["web", "mono:app"] },
        { ...defaultPullRequestFilters, repositories: ["mono:app", "web"] },
      ),
    ).toBe(true)
    expect(
      samePullRequestFilters(
        { ...defaultPullRequestFilters, repositories: ["web"] },
        { ...defaultPullRequestFilters, repositories: [] },
      ),
    ).toBe(false)

    const legacy = JSON.stringify({
      involvement: "reviewing",
      drafts: "all",
      review: "any",
      checks: "any",
      query: "",
    })
    const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(PullRequestFilters))(legacy)
    expect(Option.getOrUndefined(decoded)).toStrictEqual({
      ...defaultPullRequestFilters,
      involvement: "reviewing",
    })
  })
})

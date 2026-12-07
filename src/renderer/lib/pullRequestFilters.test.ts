import { describe, expect, test } from "@effect/vitest"
import type { PullRequestListItem } from "../../shared/domain.ts"
import { defaultPullRequestFilters, filterPullRequests, type PullRequestFilters } from "./pullRequestFilters.ts"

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
  item(12, { headRefName: "feat/Search-Box" }),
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
    expect(numbersFor({ checks: "passing" })).toStrictEqual([1])
    expect(numbersFor({ checks: "failing" })).toStrictEqual([2])
    expect(numbersFor({ checks: "pending" })).toStrictEqual([3])
    expect(numbersFor({ checks: "none" })).toStrictEqual([12])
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
})

import { describe, expect, test } from "@effect/vitest"
import type { PullRequestComment, PullRequestDetail, PullRequestWatchSnapshot } from "../../shared/domain.ts"
import { allWatchEventKinds } from "../../shared/domain.ts"
import { snapshotFromDetail, watchEvents, watchMessage, watchStoppedMessage } from "./pullRequestWatch.ts"

const detail = (overrides: Partial<PullRequestDetail> = {}): PullRequestDetail => ({
  url: "https://github.com/o/r/pull/7",
  number: 7,
  title: "Fix the thing",
  viewerReview: null,
  status: "open",
  checks: "pending",
  review: null,
  author: "octocat",
  headRefName: "feat/fix",
  baseRefName: "main",
  additions: 1,
  deletions: 0,
  body: "",
  baseRef: "main",
  headRef: "feat/fix",
  head: "abc1234",
  mergeable: "mergeable",
  changedFiles: 1,
  labels: [],
  assignees: [],
  reviewers: [],
  comments: [],
  reviewThreads: [],
  checkRuns: [],
  ...overrides,
})

const failingDetail = (names: ReadonlyArray<string>, overrides: Partial<PullRequestDetail> = {}) =>
  detail({
    checks: "failing",
    checkRuns: names.map((name) => ({ name, status: "failing" as const, url: `https://ci.example/${name}` })),
    ...overrides,
  })

const snapshot = (overrides: Partial<PullRequestWatchSnapshot> = {}): PullRequestWatchSnapshot => ({
  status: "open",
  checks: "pending",
  review: null,
  mergeable: "mergeable",
  head: "abc1234",
  failingChecks: [],
  comments: [],
  ...overrides,
})

const comment = (id: string, overrides: Partial<PullRequestComment> = {}): PullRequestComment => ({
  id,
  author: "reviewer",
  authorKind: "human",
  body: `Comment ${id}`,
  createdAt: "2026-10-28T00:00:00Z",
  url: `https://github.com/o/r/pull/7#issuecomment-${id}`,
  location: null,
  pending: false,
  ...overrides,
})

const commented = (...comments: ReadonlyArray<PullRequestComment>) => detail({ comments: [...comments] })

describe("watchEvents", () => {
  test("a fresh watch reports checks that already failed", () => {
    expect(watchEvents(null, snapshotFromDetail(failingDetail(["CI / test"])), allWatchEventKinds)).toStrictEqual([
      "checksFailed",
    ])
  })

  test("a fresh watch stays quiet while checks run and review is only required", () => {
    const quiet = snapshotFromDetail(detail({ review: "reviewRequired", mergeable: "unknown" }))
    expect(watchEvents(null, quiet, allWatchEventKinds)).toStrictEqual([])
  })

  test("a fresh watch reports a pull request that is already green", () => {
    expect(watchEvents(null, snapshot({ checks: "passing" }), allWatchEventKinds)).toStrictEqual(["checksPassed"])
  })

  test("the same snapshot twice is not news", () => {
    const told = snapshotFromDetail(failingDetail(["CI / test"]))
    expect(watchEvents(told, told, allWatchEventKinds)).toStrictEqual([])
  })

  test("a second check failing is news even though checks were already failing", () => {
    const told = snapshotFromDetail(failingDetail(["CI / test"]))
    const now = snapshotFromDetail(failingDetail(["CI / test", "CI / lint"]))
    expect(watchEvents(told, now, allWatchEventKinds)).toStrictEqual(["checksFailed"])
  })

  test("a push makes the same check failing news again", () => {
    const told = snapshotFromDetail(failingDetail(["CI / test"]))
    const pushed = snapshotFromDetail(failingDetail(["CI / test"], { head: "def5678" }))
    expect(watchEvents(told, pushed, allWatchEventKinds)).toStrictEqual(["checksFailed"])
  })

  test("passing after failing fires once, then stays quiet on the same head", () => {
    const failing = snapshotFromDetail(failingDetail(["CI / test"]))
    const passing = snapshot({ checks: "passing" })
    expect(watchEvents(failing, passing, allWatchEventKinds)).toStrictEqual(["checksPassed"])
    expect(watchEvents(passing, passing, allWatchEventKinds)).toStrictEqual([])
  })

  test("a review decision only fires when it becomes approved or changes requested", () => {
    const told = snapshot({ review: "reviewRequired" })
    expect(watchEvents(told, snapshot({ review: "changesRequested" }), allWatchEventKinds)).toStrictEqual([
      "reviewChanged",
    ])
    expect(watchEvents(told, snapshot({ review: "approved" }), allWatchEventKinds)).toStrictEqual(["reviewChanged"])
    expect(watchEvents(told, snapshot({ review: null }), allWatchEventKinds)).toStrictEqual([])
  })

  test("conflicting fires on the edge into conflict, not while it stays conflicted", () => {
    expect(watchEvents(snapshot(), snapshot({ mergeable: "conflicting" }), allWatchEventKinds)).toStrictEqual([
      "conflicting",
    ])
    const conflicted = snapshot({ mergeable: "conflicting" })
    expect(watchEvents(conflicted, conflicted, allWatchEventKinds)).toStrictEqual([])
  })

  test("a merge is not news and suppresses every other event of the same poll", () => {
    const merged = snapshot({ status: "merged", checks: "passing", review: "approved" })
    expect(watchEvents(snapshot(), merged, allWatchEventKinds)).toStrictEqual([])
  })

  test("closing suppresses every other event of the same poll", () => {
    const closed = snapshot({ status: "closed", checks: "passing", review: "approved" })
    expect(watchEvents(snapshot(), closed, allWatchEventKinds)).toStrictEqual(["mergedOrClosed"])
  })

  test("a new comment from a human or a bot is news, the same comments again are not", () => {
    const told = snapshotFromDetail(commented(comment("1")))
    const next = snapshotFromDetail(commented(comment("1"), comment("2", { authorKind: "bot" })))
    expect(watchEvents(told, next, allWatchEventKinds)).toStrictEqual(["commented"])
    expect(watchEvents(next, next, allWatchEventKinds)).toStrictEqual([])
  })

  test("the thread's own comments never wake it, since the agent posts as the gh account", () => {
    const next = snapshotFromDetail(commented(comment("1", { authorKind: "you" })))
    expect(watchEvents(snapshot(), next, allWatchEventKinds)).toStrictEqual([])
  })

  test("a fresh watch, or one from before comments were watched, starts from the comments already there", () => {
    const next = snapshotFromDetail(commented(comment("1")))
    expect(watchEvents(null, next, allWatchEventKinds)).toStrictEqual([])
    expect(watchEvents(snapshot({ comments: null }), next, allWatchEventKinds)).toStrictEqual([])
  })

  test("the interest set filters what fires", () => {
    const now = snapshotFromDetail(failingDetail(["CI / test"], { review: "changesRequested" }))
    expect(watchEvents(null, now, ["reviewChanged"])).toStrictEqual(["reviewChanged"])
    expect(watchEvents(null, now, [])).toStrictEqual([])
  })
})

describe("watchMessage", () => {
  test("names the newly failing checks with their log links", () => {
    const found = failingDetail(["CI / test"])
    const message = watchMessage(found, null, ["checksFailed"])
    expect(message).toContain("https://github.com/o/r/pull/7")
    expect(message).toContain("CI / test")
    expect(message).toContain("https://ci.example/CI / test")
    expect(message).not.toContain("merge the pull request")
  })

  test("only lists failures the thread has not been told about", () => {
    const told = snapshotFromDetail(failingDetail(["CI / test"]))
    const found = failingDetail(["CI / test", "CI / lint"])
    const message = watchMessage(found, told, ["checksFailed"])
    expect(message).toContain("CI / lint")
    expect(message).not.toContain("CI / test")
  })

  test("quotes only the new comments, marking bots and inline locations", () => {
    const told = snapshotFromDetail(commented(comment("1")))
    const found = commented(
      comment("1"),
      comment("2", {
        author: "cursor",
        authorKind: "bot",
        body: "Possible leak.\nClose the handle.",
        location: { path: "src/a.ts", line: 12 },
      }),
    )
    const message = watchMessage(found, told, ["commented"])
    expect(message).toContain("@cursor (bot) on src/a.ts:12, https://github.com/o/r/pull/7#issuecomment-2")
    expect(message).toContain("  > Possible leak.\n  > Close the handle.")
    expect(message).not.toContain("Comment 1")
  })

  test("a closed pull request says watching has ended", () => {
    const message = watchMessage(detail({ status: "closed" }), snapshot(), ["mergedOrClosed"])
    expect(message).toContain("closed")
    expect(message).toContain("watching has ended")
    expect(message).not.toContain("The watch stays on")
  })

  test("news that ends the watch still asks for action without promising more reports", () => {
    const message = watchMessage(failingDetail(["CI / test"]), null, ["checksFailed"], { ended: true })
    expect(message).toContain("Act on this in this thread.")
    expect(message).not.toContain("The watch stays on")
  })

  test("news on a watch that continues says more reports will follow", () => {
    expect(watchMessage(failingDetail(["CI / test"]), null, ["checksFailed"])).toContain("The watch stays on")
  })
})

describe("watchStoppedMessage", () => {
  test("carries the reason so the thread never looks silently unwatched", () => {
    const message = watchStoppedMessage("https://github.com/o/r/pull/7", "GitHub could not be read")
    expect(message).toContain("https://github.com/o/r/pull/7")
    expect(message).toContain("GitHub could not be read")
    expect(message).toContain("watch_pull_request")
  })
})

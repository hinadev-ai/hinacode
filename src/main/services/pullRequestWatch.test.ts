import { describe, expect, test } from "@effect/vitest"
import type { PullRequestComment, PullRequestDetail, PullRequestWatchSnapshot } from "../../shared/domain.ts"
import { allWatchEventKinds } from "../../shared/domain.ts"
import { readCi, snapshotFromDetail, watchEvents, watchMessage, watchNews } from "./pullRequestWatch.ts"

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
  autoMerge: false,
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

const newsOf = (told: PullRequestWatchSnapshot | null, found: PullRequestDetail) =>
  watchNews({ snapshot: told, events: allWatchEventKinds }, found)

describe("readCi", () => {
  type Job = readonly [name: string, job: number, outcome?: "cancelled" | "pending"]
  const run = (head: string, ...jobs: ReadonlyArray<Job>) =>
    detail({
      head,
      checks: jobs.some(([, , outcome]) => outcome !== "pending") ? "failing" : "pending",
      checkRuns: jobs.map(([name, job, outcome]) => ({
        name,
        url: `https://ci.example/${name}/${job}`,
        status: outcome === "pending" ? "pending" : "failing",
        ...(outcome === "cancelled" && { cancelled: true }),
      })),
    })
  const green = (head: string) => detail({ head, checks: "passing" })

  const follow = (...runs: ReadonlyArray<PullRequestDetail>) => {
    let watch: Parameters<typeof readCi>[0] = { snapshot: null }
    return runs.map((found) => {
      const { ci, failing, cancelled, forUser } = readCi(watch, found)
      watch = { snapshot: null, ci }
      if (forUser !== null) return `user ${ci.failed}`
      if (failing.length > 0) return `thread ${ci.failed}`
      return cancelled.length > 0 ? "rerun" : `quiet ${ci.failed}`
    })
  }

  test.each<readonly [name: string, runs: ReadonlyArray<PullRequestDetail>, told: ReadonlyArray<string>]>([
    [
      "Limit: the third failure in a row goes to the user, and later ones to nobody",
      [run("a", ["t", 1]), run("b", ["t", 1]), run("c", ["t", 1]), run("d", ["t", 1])],
      ["thread 1", "thread 2", "user 3", "quiet 3"],
    ],
    [
      "Green: a passing run gives the tries back",
      [run("a", ["t", 1]), run("b", ["t", 1]), green("c"), run("d", ["t", 1])],
      ["thread 1", "thread 2", "quiet 0", "thread 1"],
    ],
    [
      "Cancelled: a job without a runner never counts, and is asked about once per commit",
      [run("a", ["t", 1, "cancelled"]), run("a", ["t", 2, "cancelled"]), run("b", ["t", 1, "cancelled"])],
      ["rerun", "quiet 0", "rerun"],
    ],
    [
      "Cancelled: nothing is asked while another job runs",
      [run("a", ["t", 1, "cancelled"], ["u", 1, "pending"]), run("a", ["t", 1, "cancelled"], ["u", 1])],
      ["quiet 0", "thread 1"],
    ],
    [
      "Rerun: one that fails again counts, also when no poll saw it running",
      [run("a", ["t", 1]), run("a", ["t", 1]), run("a", ["t", 2]), run("a", ["t", 3, "pending"]), run("a", ["t", 3])],
      ["thread 1", "quiet 1", "thread 2", "quiet 2", "user 3"],
    ],
    [
      "One round: a second check on the same commit is told and not counted",
      [run("a", ["t", 1]), run("a", ["t", 1], ["u", 1]), run("a", ["t", 1], ["u", 1], ["t", 2])],
      ["thread 1", "thread 1", "thread 1"],
    ],
  ])("%s", (_, runs, told) => {
    expect(follow(...runs)).toStrictEqual(told)
  })

  test("a crash between storing the round and waking the thread tells it again without counting twice", () => {
    const { opened } = readCi({ snapshot: null }, run("a", ["t", 1]))
    const retried = readCi({ snapshot: null, ci: opened! }, run("a", ["t", 1]))
    expect(retried.failing).toHaveLength(1)
    expect(retried.ci.failed).toBe(1)
    expect(retried.opened).toBeNull()
  })

  test("checks that fail without naming a job are told once", () => {
    expect(follow(detail({ checks: "failing" }), detail({ checks: "failing" }))).toStrictEqual(["thread 1", "quiet 1"])
  })
})

describe("watchEvents", () => {
  test("a fresh watch stays quiet while checks run and review is only required", () => {
    const quiet = snapshotFromDetail(detail({ review: "reviewRequired", mergeable: "unknown" }))
    expect(watchEvents(null, quiet, allWatchEventKinds)).toStrictEqual([])
  })

  test("a fresh watch reports a pull request that is already green", () => {
    expect(watchEvents(null, snapshot({ checks: "passing" }), allWatchEventKinds)).toStrictEqual(["checksPassed"])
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
    expect(watchNews({ snapshot: null, events: ["reviewChanged"] }, failingDetail(["CI / test"])).events).toStrictEqual(
      [],
    )
  })
})

describe("watchMessage", () => {
  test("names the newly failing checks with their log links", () => {
    const found = failingDetail(["CI / test"])
    const message = watchMessage(found, null, newsOf(null, found))
    expect(message).toContain("https://github.com/o/r/pull/7")
    expect(message).toContain("CI / test")
    expect(message).toContain("https://ci.example/CI / test")
    expect(message).not.toContain("merge the pull request")
  })

  test("only lists failures the thread has not been told about", () => {
    const told = snapshotFromDetail(failingDetail(["CI / test"]))
    const found = failingDetail(["CI / test", "CI / lint"])
    const message = watchMessage(found, told, newsOf(told, found))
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
    const message = watchMessage(found, told, newsOf(told, found))
    expect(message).toContain("@cursor (bot) on src/a.ts:12, https://github.com/o/r/pull/7#issuecomment-2")
    expect(message).toContain("  > Possible leak.\n  > Close the handle.")
    expect(message).not.toContain("Comment 1")
  })
})

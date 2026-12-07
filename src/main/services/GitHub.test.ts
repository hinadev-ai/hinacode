import { describe, expect, it, test } from "@effect/vitest"
import { Effect, Fiber, Layer, Sink, Stream } from "effect"
import { TestClock } from "effect/testing"
import { ChildProcessSpawner } from "effect/process"
import {
  GitHub,
  layer,
  parseAuthStatus,
  parseCloneProgress,
  pullRequestFiles,
  summarizeChecks,
  toPullRequest,
  toPullRequestDetail,
} from "./GitHub.ts"
import type { PushEvent } from "../../shared/contract.ts"
import { parseGitHubIssueUrl, parseGitHubPullRequestUrl } from "../../shared/github.ts"
import { Events } from "./Events.ts"

const account = (overrides: Partial<{ state: string; active: boolean; login: string }>) => ({
  state: "success",
  active: true,
  host: "github.com",
  login: "octocat",
  ...overrides,
})

describe("parseCloneProgress", () => {
  test("reads the newest phase and percent from git's carriage-return updates", () => {
    const chunk = "Receiving objects:  44% (440/1000), 1.2 MiB | 2 MiB/s\rReceiving objects:  45% (450/1000), 1.3 MiB"
    expect(parseCloneProgress(chunk)).toStrictEqual({ phase: "Receiving objects", percent: 45 })
  })

  test("reads the server's phases and skips lines without a percent", () => {
    expect(parseCloneProgress("remote: Counting objects:   7% (87/1229)        \r")).toStrictEqual({
      phase: "Counting objects",
      percent: 7,
    })
    expect(parseCloneProgress("Cloning into 'git'...\nremote: Enumerating objects: 423134, done.\n")).toBeUndefined()
  })
})

describe("parseAuthStatus", () => {
  test("no hosts means signed out", () => {
    expect(parseAuthStatus({ hosts: {} })).toStrictEqual({ type: "signedOut" })
  })

  test("prefers the active account over another verified one", () => {
    const hosts = { "github.com": [account({ active: false, login: "other" }), account({ login: "me" })] }
    expect(parseAuthStatus({ hosts })).toStrictEqual({ type: "signedIn", host: "github.com", login: "me" })
  })

  test("a login whose token failed to verify does not count", () => {
    expect(parseAuthStatus({ hosts: { "github.com": [account({ state: "error" })] } })).toStrictEqual({
      type: "signedOut",
    })
  })
})

const run = (status: string, conclusion = "") => ({ status, conclusion })
const commitStatus = (state: string) => ({ state })

describe("summarizeChecks", () => {
  test("no checks is null, not passing", () => {
    expect(summarizeChecks([])).toBe(null)
  })

  test("only skipped or neutral checks is null", () => {
    expect(summarizeChecks([run("COMPLETED", "SKIPPED"), run("COMPLETED", "NEUTRAL")])).toBe(null)
  })

  test("a failure wins over a running check", () => {
    expect(summarizeChecks([run("IN_PROGRESS"), run("COMPLETED", "FAILURE")])).toBe("failing")
  })

  test("a running check wins over successes", () => {
    expect(summarizeChecks([run("COMPLETED", "SUCCESS"), run("QUEUED")])).toBe("pending")
  })

  test("commit statuses count like check runs", () => {
    expect(summarizeChecks([commitStatus("SUCCESS"), run("COMPLETED", "SKIPPED")])).toBe("passing")
    expect(summarizeChecks([commitStatus("PENDING")])).toBe("pending")
    expect(summarizeChecks([commitStatus("ERROR")])).toBe("failing")
  })
})

const json = {
  url: "https://github.com/a/b/pull/1",
  number: 1,
  title: "Fix",
  state: "OPEN" as const,
  isDraft: false,
  reviewDecision: "",
  statusCheckRollup: [],
  mergeable: "UNKNOWN",
  author: { login: "octocat" },
  headRefName: "kk/fix",
  baseRefName: "main",
  additions: 3,
  deletions: 1,
}

describe("toPullRequest", () => {
  test("an open draft is a draft, a closed draft is closed", () => {
    expect(toPullRequest({ ...json, isDraft: true }).status).toBe("draft")
    expect(toPullRequest({ ...json, isDraft: true, state: "CLOSED" }).status).toBe("closed")
  })

  test("carries the author's login, branches and size", () => {
    expect(toPullRequest(json)).toMatchObject({
      author: "octocat",
      headRefName: "kk/fix",
      baseRefName: "main",
      additions: 3,
      deletions: 1,
    })
  })

  test("maps the review decision and leaves an empty one null", () => {
    expect(toPullRequest({ ...json, reviewDecision: "CHANGES_REQUESTED" }).review).toBe("changesRequested")
    expect(toPullRequest(json).review).toBe(null)
  })

  test("maps mergeability and leaves one GitHub is still computing unknown", () => {
    expect(toPullRequest({ ...json, mergeable: "CONFLICTING" }).mergeable).toBe("conflicting")
    expect(toPullRequest({ ...json, mergeable: "MERGEABLE" }).mergeable).toBe("mergeable")
    expect(toPullRequest(json).mergeable).toBe("unknown")
  })
})

describe("toPullRequestDetail", () => {
  const detailJson = {
    ...json,
    url: "https://github.com/hinadev-ai/hinacode/pull/60",
    number: 60,
    title: "feat(github): pull request tab",
    reviewDecision: "REVIEW_REQUIRED",
    body: "Adds a PR tab.",
    baseRefName: "main",
    headRefName: "feat/pr-tab",
    headRefOid: "abc1234",
    createdAt: "2026-10-12T03:00:00Z",
    changedFiles: 4,
    id: "PR_60",
    pendingReviewId: null,
    reviewThreads: [],
    comments: [],
    labels: [],
    assignees: [],
    reviewers: [],
    autoMerge: false,
    mergeable: "CONFLICTING",
    statusCheckRollup: [
      {
        __typename: "CheckRun",
        name: "lint",
        workflowName: "CI",
        status: "COMPLETED",
        conclusion: "SUCCESS",
        detailsUrl: "https://github.com/hinadev-ai/hinacode/actions/runs/1/job/1",
      },
      { __typename: "CheckRun", name: "docs", workflowName: "", status: "COMPLETED", conclusion: "SKIPPED" },
      {
        __typename: "CheckRun",
        name: "test",
        workflowName: "CI",
        status: "COMPLETED",
        conclusion: "FAILURE",
        detailsUrl: "https://github.com/hinadev-ai/hinacode/actions/runs/1/job/2",
      },
      {
        __typename: "StatusContext",
        context: "vercel",
        state: "PENDING",
        targetUrl: "https://vercel.com/hinadev-ai/hinacode/abc",
      },
      { __typename: "CheckRun", name: "Build", workflowName: "Build", status: "COMPLETED", conclusion: "NEUTRAL" },
    ],
  }

  test("orders failing, pending, passing, then skipped checks", () => {
    expect(toPullRequestDetail(detailJson)).toStrictEqual({
      ...toPullRequest(detailJson),
      body: "Adds a PR tab.",
      baseRef: "main",
      headRef: "feat/pr-tab",
      head: "abc1234",
      changedFiles: 4,
      comments: [],
      reviewThreads: [],
      labels: [],
      assignees: [],
      reviewers: [],
      autoMerge: false,
      checkRuns: [
        { name: "CI / test", status: "failing", url: "https://github.com/hinadev-ai/hinacode/actions/runs/1/job/2" },
        { name: "vercel", status: "pending", url: "https://vercel.com/hinadev-ai/hinacode/abc" },
        { name: "CI / lint", status: "passing", url: "https://github.com/hinadev-ai/hinacode/actions/runs/1/job/1" },
        { name: "docs", status: "skipped", url: null },
        { name: "Build", status: "skipped", url: null },
      ],
    })
  })
})

describe("parseGitHubPullRequestUrl", () => {
  test("canonicalizes pull request URLs, dropping sub-pages, queries and hashes", () => {
    const canonical = "https://github.com/hinadev-ai/hinacode/pull/12"
    expect(parseGitHubPullRequestUrl(canonical)).toBe(canonical)
    expect(parseGitHubPullRequestUrl("https://github.com/hinadev-ai/hinacode/pull/12/files?diff=split#r1")).toBe(
      canonical,
    )
    expect(parseGitHubPullRequestUrl("https://www.github.com/hinadev-ai/hinacode/pull/12/")).toBe(canonical)
  })

  test("rejects anything that is not a GitHub pull request", () => {
    expect(parseGitHubPullRequestUrl("https://github.com/hinadev-ai/hinacode/issues/12")).toBeUndefined()
    expect(parseGitHubPullRequestUrl("http://github.com/hinadev-ai/hinacode/pull/12")).toBeUndefined()
    expect(parseGitHubPullRequestUrl("https://gitlab.com/hinadev-ai/hinacode/pull/12")).toBeUndefined()
    expect(parseGitHubPullRequestUrl("https://github.com/hinadev-ai/hinacode/pull/abc")).toBeUndefined()
    expect(parseGitHubPullRequestUrl("not a url")).toBeUndefined()
  })
})

describe("parseGitHubIssueUrl", () => {
  test("canonicalizes issue URLs and rejects pull requests", () => {
    const canonical = "https://github.com/hinadev-ai/hinacode/issues/756"
    expect(parseGitHubIssueUrl("https://www.github.com/hinadev-ai/hinacode/issues/756#issuecomment-1")).toBe(canonical)
    expect(parseGitHubIssueUrl("https://github.com/hinadev-ai/hinacode/pull/756")).toBeUndefined()
  })
})

interface GhReply {
  readonly stdout?: string
  readonly stderr?: string
  readonly exitCode?: number
  readonly neverExits?: boolean
}

const fakeGh = (reply: (args: ReadonlyArray<string>) => GhReply) => {
  const runs: Array<ReadonlyArray<string>> = []
  const pushed: Array<PushEvent> = []
  const events = Layer.succeed(Events, Events.of({ publish: (event) => Effect.sync(() => void pushed.push(event)) }))
  const spawner = ChildProcessSpawner.make((command) => {
    const args = command._tag === "StandardCommand" ? command.args : []
    runs.push(args)
    const { stdout = "", stderr = "", exitCode = 0, neverExits = false } = reply(args)
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: neverExits ? Effect.never : Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(stdout)),
        stderr: Stream.make(new TextEncoder().encode(stderr)),
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      }),
    )
  })
  return {
    runs,
    pushed,
    layer: layer.pipe(
      Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
      Layer.provide(events),
    ),
  }
}

const ghFails = (stderr: string) => fakeGh(() => ({ stderr, exitCode: 1 })).layer

const neverExits = () => fakeGh(() => ({ neverExits: true })).layer

describe("a gh that never exits", () => {
  it.effect("fails a read after a minute", () =>
    Effect.gen(function* () {
      const github = yield* GitHub
      const auth = yield* Effect.forkChild(Effect.flip(github.auth))
      yield* TestClock.adjust("59 seconds")
      expect(auth.pollUnsafe()).toBeUndefined()

      yield* TestClock.adjust("1 second")
      const error = yield* Fiber.join(auth)
      expect(error).toMatchObject({ _tag: "CommandError", exitCode: 124 })
      expect(error.message).toContain("timed out after 1m")
    }).pipe(Effect.provide(neverExits())),
  )

  it.effect("gives a clone an hour", () =>
    Effect.gen(function* () {
      const github = yield* GitHub
      const clone = yield* Effect.forkChild(
        Effect.flip(github.clone({ owner: "o", name: "r" }, "/tmp/r", () => Effect.void)),
      )
      yield* TestClock.adjust("59 minutes")
      expect(clone.pollUnsafe()).toBeUndefined()

      yield* TestClock.adjust("1 minute")
      expect(yield* Fiber.join(clone)).toMatchObject({ _tag: "CommandError", exitCode: 124 })
    }).pipe(Effect.provide(neverExits())),
  )
})

describe("pull request actions", () => {
  const ghMustNotRun = Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() => Effect.die("gh must not run")),
  )
  const github = layer.pipe(
    Layer.provide(ghMustNotRun),
    Layer.provide(Layer.succeed(Events, Events.of({ publish: () => Effect.void }))),
  )

  it.effect("reject a URL that is not a pull request before running gh", () =>
    Effect.gen(function* () {
      const gh = yield* GitHub
      const actions: ReadonlyArray<Effect.Effect<unknown, { readonly _tag: string }>> = [
        gh.pullRequest("--admin"),
        gh.pullRequestDetail("--admin"),
        gh.merge("--admin", "squash"),
        gh.close("--admin"),
      ]
      for (const action of actions) {
        const error = yield* Effect.flip(action)
        expect(error._tag).toBe("PullRequestUrlInvalidError")
      }
    }).pipe(Effect.provide(github)),
  )

  it.effect("a diff GitHub refuses to serve fails as too large, not as a gh command", () =>
    Effect.gen(function* () {
      const gh = yield* GitHub
      const error = yield* Effect.flip(gh.pullRequestDiff("https://github.com/o/r/pull/24"))
      expect(error._tag).toBe("PullRequestDiffTooLargeError")
    }).pipe(
      Effect.provide(
        ghFails(
          "could not find pull request diff: HTTP 406: Sorry, the diff exceeded the maximum number of lines (20000) (https://api.github.com/repos/o/r/pulls/24)\nPullRequest.diff too_large\n",
        ),
      ),
    ),
  )
})

const DIFF = `diff --git a/a.txt b/a.txt
index 4cb29ea..ea14db2 100644
--- a/a.txt
+++ b/a.txt
@@ -1,3 +1,4 @@
 one
-two
+2
 three
+four
diff --git a/added.md b/added.md
new file mode 100644
index 0000000..fa49b07
--- /dev/null
+++ b/added.md
@@ -0,0 +1 @@
+new file
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 2fa992c..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-keep
diff --git a/logo.png b/logo.png
index f584f40..6bf43ff 100644
Binary files a/logo.png and b/logo.png differ
diff --git a/old-name.ts b/src-new-name.ts
similarity index 73%
rename from old-name.ts
rename to src-new-name.ts
index 7a28df3..adc7e54 100644
--- a/old-name.ts
+++ b/src-new-name.ts
@@ -1,4 +1,4 @@
 alpha
 beta
 gamma
-delta
+DELTA
`

describe("pullRequestFiles", () => {
  it.effect("reads each file's status and counts, and keeps its own section of the diff", () =>
    Effect.gen(function* () {
      const files = yield* pullRequestFiles(DIFF)
      expect(files.map((file) => ({ ...file, patch: undefined }))).toStrictEqual([
        {
          path: "a.txt",
          previousPath: null,
          status: "modified",
          additions: 2,
          deletions: 1,
          binary: false,
          patch: undefined,
        },
        {
          path: "added.md",
          previousPath: null,
          status: "added",
          additions: 1,
          deletions: 0,
          binary: false,
          patch: undefined,
        },
        {
          path: "gone.txt",
          previousPath: null,
          status: "removed",
          additions: 0,
          deletions: 1,
          binary: false,
          patch: undefined,
        },
        {
          path: "logo.png",
          previousPath: null,
          status: "modified",
          additions: 0,
          deletions: 0,
          binary: true,
          patch: undefined,
        },
        {
          path: "src-new-name.ts",
          previousPath: "old-name.ts",
          status: "renamed",
          additions: 1,
          deletions: 1,
          binary: false,
          patch: undefined,
        },
      ])
      expect(files[0]?.patch).toBe(DIFF.slice(0, DIFF.indexOf("diff --git a/added.md")))
      expect(files.map((file) => file.patch).join("")).toBe(DIFF)
    }),
  )

  it.effect("an empty diff has no files", () =>
    Effect.gen(function* () {
      expect(yield* pullRequestFiles("")).toStrictEqual([])
    }),
  )
})

const PR_URL = "https://github.com/o/r/pull/7"
const urlOf = (number: number) => `https://github.com/o/r/pull/${number}`

const pendingThread = {
  id: "PRRT_3",
  isResolved: false,
  diffSide: "RIGHT",
  path: "src/a.ts",
  line: 20,
  viewerCanReply: true,
  viewerCanResolve: false,
  viewerCanUnresolve: false,
  comments: {
    nodes: [
      {
        id: "PRRC_3",
        body: "Name this after what it holds.",
        createdAt: "2026-10-04T00:00:00Z",
        url: "https://github.com/o/r/pull/7#discussion_r3",
        viewerDidAuthor: true,
        author: { __typename: "User", login: "octocat" },
        path: "src/a.ts",
        line: 20,
        state: "PENDING",
      },
    ],
  },
}

const graphqlPullRequest = (title: string, state = "OPEN", pendingReviewId: string | null = null) => ({
  data: {
    pr0: {
      pullRequest: {
        id: "PR_7",
        url: PR_URL,
        number: 7,
        title,
        state,
        isDraft: false,
        reviewDecision: null,
        mergeable: "MERGEABLE",
        viewerLatestReviewRequest: null as { asCodeOwner: boolean } | null,
        author: { login: "octocat" },
        headRefName: "feat/x",
        baseRefName: "main",
        headRefOid: "abc",
        createdAt: "2026-10-12T03:00:00Z",
        additions: 1,
        deletions: 0,
        changedFiles: 1,
        body: "",
        autoMergeRequest: null as { enabledAt: string | null } | null,
        comments: {
          nodes: [
            {
              id: "IC_2",
              body: "Ready for another look.",
              createdAt: "2026-10-02T00:00:00Z",
              url: "https://github.com/o/r/pull/7#issuecomment-2",
              viewerDidAuthor: true,
              author: { __typename: "User", login: "octocat" },
            },
          ],
        },
        reviews: {
          nodes: [
            {
              id: "PRR_1",
              body: "Two things before this lands.",
              createdAt: "2026-10-01T00:00:00Z",
              url: "https://github.com/o/r/pull/7#pullrequestreview-1",
              viewerDidAuthor: false,
              author: { __typename: "Bot", login: "copilot-pull-request-reviewer" },
            },
            {
              id: "PRR_3",
              body: "",
              createdAt: "2026-10-03T00:00:00Z",
              url: "https://github.com/o/r/pull/7#pullrequestreview-3",
              viewerDidAuthor: false,
              author: { __typename: "User", login: "reviewer" },
            },
          ],
        },
        pendingReviews: { nodes: pendingReviewId === null ? [] : [{ id: pendingReviewId }] },
        reviewThreads: {
          nodes: [
            {
              id: "PRRT_1",
              isResolved: false,
              diffSide: "LEFT",
              path: "src/a.ts",
              line: 12,
              viewerCanReply: true,
              viewerCanResolve: true,
              viewerCanUnresolve: false,
              comments: {
                nodes: [
                  {
                    id: "PRRC_1",
                    body: "This leaks the handle.",
                    createdAt: "2026-10-01T00:00:01Z",
                    url: "https://github.com/o/r/pull/7#discussion_r1",
                    viewerDidAuthor: false,
                    author: null,
                    path: "src/a.ts",
                    line: 12,
                    state: "SUBMITTED",
                  },
                ],
              },
            },
            {
              id: "PRRT_2",
              isResolved: true,
              diffSide: "RIGHT",
              path: "src/b.ts",
              line: 3,
              viewerCanReply: true,
              viewerCanResolve: false,
              viewerCanUnresolve: true,
              comments: {
                nodes: [
                  {
                    id: "PRRC_2",
                    body: "Typo.",
                    createdAt: "2026-10-01T00:00:02Z",
                    url: "https://github.com/o/r/pull/7#discussion_r2",
                    viewerDidAuthor: false,
                    author: { __typename: "User", login: "reviewer" },
                    path: "src/b.ts",
                    line: 3,
                    state: "SUBMITTED",
                  },
                ],
              },
            },
            ...(pendingReviewId === null ? [] : [pendingThread]),
          ],
        },
        labels: { nodes: [{ name: "bug", color: "d73a4a" }] },
        assignees: { nodes: [{ login: "octocat" }] },
        reviewRequests: {
          nodes: [
            { requestedReviewer: { login: "rerequested" } },
            { requestedReviewer: { combinedSlug: "o/core" } },
            { requestedReviewer: null },
          ],
        },
        latestOpinionatedReviews: {
          nodes: [{ state: "APPROVED", author: { login: "approver" }, viewerDidAuthor: false }],
        },
        latestReviews: {
          nodes: [
            { state: "COMMENTED", author: { login: "approver" } },
            { state: "APPROVED", author: { login: "reviewer" } },
            { state: "COMMENTED", author: { login: "rerequested" } },
            { state: "COMMENTED", author: { login: "octocat" } },
            { state: "DISMISSED", author: { login: "dismissed" } },
          ],
        },
        commits: {
          nodes: [
            {
              commit: {
                statusCheckRollup: {
                  contexts: {
                    nodes: [
                      {
                        __typename: "CheckRun",
                        name: "e2e (macos)",
                        status: "COMPLETED",
                        conclusion: "FAILURE",
                        detailsUrl: "https://github.com/o/r/actions/runs/1/job/2",
                        checkSuite: { workflowRun: { workflow: { name: "CI" } } },
                      },
                      {
                        __typename: "CheckRun",
                        name: "Workers Builds: site",
                        status: "IN_PROGRESS",
                        conclusion: null,
                        detailsUrl: "https://dash.cloudflare.com/builds/3",
                        checkSuite: { workflowRun: null },
                      },
                      {
                        __typename: "StatusContext",
                        context: "React Doctor",
                        state: "SUCCESS",
                        targetUrl: "https://github.com/o/r/actions/runs/4",
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    },
  },
})

interface Budget {
  readonly remaining?: number
  readonly limit?: number
  readonly reset?: number
  readonly status?: string
  readonly retryAfter?: number
}

const apiReply = (
  body: unknown,
  { remaining = 4000, limit = 5000, reset = 3600, status = "200 OK", retryAfter }: Budget = {},
): GhReply => {
  const json = JSON.stringify(body)
  const headers = [
    `X-Ratelimit-Limit: ${limit}`,
    `X-Ratelimit-Remaining: ${remaining}`,
    `X-Ratelimit-Reset: ${reset}`,
    "X-Ratelimit-Resource: graphql",
    `X-Ratelimit-Used: ${limit - remaining}`,
    ...(retryAfter === undefined ? [] : [`Retry-After: ${retryAfter}`]),
  ]
  const failed = !status.startsWith("200") || json.includes('"errors"')
  return { stdout: `HTTP/2.0 ${status}\n${headers.join("\r\n")}\r\n\r\n${json}`, exitCode: failed ? 1 : 0 }
}

const primaryLimitHit = (reset: number) =>
  apiReply(
    { errors: [{ type: "RATE_LIMITED", message: "API rate limit already exceeded for user ID 1." }] },
    { remaining: 0, reset },
  )

const secondaryLimitHit = (retryAfter?: number) =>
  apiReply(
    { message: "You have exceeded a secondary rate limit. Please wait a few minutes before you try again." },
    { remaining: 3000, status: "403 Forbidden", retryAfter },
  )

const graphqlUsedUp = (reset: number) =>
  JSON.stringify({ resources: { core: { remaining: 4000, reset }, graphql: { remaining: 0, reset } } })

const isRead = (args: ReadonlyArray<string>) => args[0] === "api" && args[1] === "graphql"
const isRateLimitProbe = (args: ReadonlyArray<string>) => args[0] === "api" && args[1] === "rate_limit"

describe("pull request reads", () => {
  it.effect("reads a pull request and its checks from GitHub's GraphQL answer", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Checks")))
    return Effect.gen(function* () {
      const detail = yield* (yield* GitHub).pullRequestDetail(PR_URL)
      expect(detail).toMatchObject({
        title: "Checks",
        status: "open",
        review: null,
        checks: "failing",
        author: "octocat",
      })
      expect(detail.checkRuns).toStrictEqual([
        { name: "CI / e2e (macos)", status: "failing", url: "https://github.com/o/r/actions/runs/1/job/2" },
        { name: "Workers Builds: site", status: "pending", url: "https://dash.cloudflare.com/builds/3" },
        { name: "React Doctor", status: "passing", url: "https://github.com/o/r/actions/runs/4" },
      ])
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("reads conversation, review and unresolved inline comments, oldest first, with who wrote them", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Comments", "OPEN", "PRR_pending")))
    return Effect.gen(function* () {
      const { comments } = yield* (yield* GitHub).pullRequestDetail(PR_URL)
      expect(
        comments.map(({ id, author, authorKind, location }) => ({ id, author, authorKind, location })),
      ).toStrictEqual([
        { id: "PRR_1", author: "copilot-pull-request-reviewer", authorKind: "bot", location: null },
        { id: "PRRC_1", author: "ghost", authorKind: "human", location: { path: "src/a.ts", line: 12, side: "LEFT" } },
        { id: "IC_2", author: "octocat", authorKind: "you", location: null },
        { id: "PRRC_3", author: "octocat", authorKind: "you", location: { path: "src/a.ts", line: 20, side: "RIGHT" } },
      ])
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("reads review threads with who may reply or resolve them, and the viewer's pending drafts", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Threads", "OPEN", "PRR_pending")))
    return Effect.gen(function* () {
      const { reviewThreads } = yield* (yield* GitHub).pullRequestDetail(PR_URL)
      expect(
        reviewThreads.map(({ id, path, line, side, resolved, canReply, canToggleResolved, comments }) => ({
          id,
          at: `${side} ${path}:${line}`,
          resolved,
          canReply,
          canToggleResolved,
          pending: comments.map((comment) => comment.pending),
        })),
      ).toStrictEqual([
        {
          id: "PRRT_1",
          at: "LEFT src/a.ts:12",
          resolved: false,
          canReply: true,
          canToggleResolved: true,
          pending: [false],
        },
        {
          id: "PRRT_2",
          at: "RIGHT src/b.ts:3",
          resolved: true,
          canReply: true,
          canToggleResolved: true,
          pending: [false],
        },
        {
          id: "PRRT_3",
          at: "RIGHT src/a.ts:20",
          resolved: false,
          canReply: true,
          canToggleResolved: false,
          pending: [true],
        },
      ])
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("tells whether auto-merge is armed", () => {
    const reply = graphqlPullRequest("Auto-merge")
    reply.data.pr0.pullRequest.autoMergeRequest = { enabledAt: "2026-12-07T00:00:00Z" }
    const gh = fakeGh(() => apiReply(reply))
    return GitHub.use((github) => github.pullRequestDetail(PR_URL)).pipe(
      Effect.map((detail) => expect(detail.autoMerge).toBe(true)),
      Effect.provide(gh.layer),
    )
  })

  it.effect("tells whether the viewer is asked to review, approved or requested changes", () => {
    const viewerReviewOf = (review: { state: string } | null, request: { asCodeOwner: boolean } | null) => {
      const reply = graphqlPullRequest("Viewer")
      reply.data.pr0.pullRequest.latestOpinionatedReviews = {
        nodes: review === null ? [] : [{ ...review, author: { login: "octocat" }, viewerDidAuthor: true }],
      }
      reply.data.pr0.pullRequest.viewerLatestReviewRequest = request
      const gh = fakeGh(() => apiReply(reply))
      return GitHub.use((github) => github.pullRequest(PR_URL)).pipe(
        Effect.map((pullRequest) => pullRequest.viewerReview),
        Effect.provide(gh.layer),
      )
    }
    return Effect.gen(function* () {
      expect(yield* viewerReviewOf(null, null)).toBeNull()
      expect(yield* viewerReviewOf(null, { asCodeOwner: false })).toBe("requested")
      expect(yield* viewerReviewOf({ state: "APPROVED" }, null)).toBe("approved")
      expect(yield* viewerReviewOf({ state: "CHANGES_REQUESTED" }, null)).toBe("changesRequested")
      expect(yield* viewerReviewOf({ state: "APPROVED" }, { asCodeOwner: true })).toBe("requested")
      expect(yield* viewerReviewOf({ state: "DISMISSED" }, null)).toBeNull()
    })
  })

  it.effect("reads labels, assignees, and reviewers who are asked or have reviewed, but not the author", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Metadata")))
    return Effect.gen(function* () {
      const { labels, assignees, reviewers } = yield* (yield* GitHub).pullRequestDetail(PR_URL)
      expect(labels).toStrictEqual([{ name: "bug", color: "d73a4a" }])
      expect(assignees).toStrictEqual(["octocat"])
      expect(reviewers).toStrictEqual([
        { login: "rerequested", state: "requested" },
        { login: "o/core", state: "requested" },
        { login: "approver", state: "approved" },
        { login: "reviewer", state: "approved" },
      ])
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("an edit to labels, assignees or reviewers goes through gh pr edit and shows on the next read", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Editing")))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.pullRequestDetail(PR_URL)
      yield* github.editPullRequest(PR_URL, { field: "reviewers", add: ["o/core", "--hubot"], remove: ["octocat"] })
      expect(gh.runs).toContainEqual([
        "pr",
        "edit",
        PR_URL,
        '--add-reviewer="o/core"',
        '--add-reviewer="--hubot"',
        '--remove-reviewer="octocat"',
      ])
      yield* github.pullRequestDetail(PR_URL)
      expect(gh.runs.filter(isRead)).toHaveLength(2)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("label names with commas or quotes reach gh as one value each", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Labels")))
    return Effect.gen(function* () {
      yield* (yield* GitHub).editPullRequest(PR_URL, {
        field: "labels",
        add: ['needs "QA"', "a, b"],
        remove: ["bug"],
      })
      expect(gh.runs).toContainEqual([
        "pr",
        "edit",
        PR_URL,
        '--add-label="needs ""QA"""',
        '--add-label="a, b"',
        '--remove-label="bug"',
      ])
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a comment posted through HinaCode shows on the next read", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Commenting")))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.pullRequestDetail(PR_URL)
      yield* github.comment(PR_URL, "--looks good")
      expect(gh.runs).toContainEqual(["pr", "comment", PR_URL, "--body", "--looks good"])
      yield* github.pullRequestDetail(PR_URL)
      expect(gh.runs.filter(isRead)).toHaveLength(2)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("an approval with a pending review submits that review instead of starting a second one", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Pending", "OPEN", "PRR_pending")))
    return Effect.gen(function* () {
      yield* (yield* GitHub).review(PR_URL, { verdict: "approve", body: "" })
      const submit = gh.runs.find((args) => args.some((arg) => arg.includes("submitPullRequestReview")))
      expect(submit).toEqual(expect.arrayContaining(["review=PRR_pending", "event=APPROVE"]))
      expect(gh.runs.some((args) => args[0] === "pr" && args[1] === "review")).toBe(false)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("without a pending review, a verdict starts and submits one review on the pull request", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Reviewing")))
    return Effect.gen(function* () {
      yield* (yield* GitHub).review(PR_URL, { verdict: "requestChanges", body: "--needs a test" })
      const add = gh.runs.find((args) => args.some((arg) => arg.includes("addPullRequestReview(")))
      expect(add).toEqual(expect.arrayContaining(["pullRequest=PR_7", "event=REQUEST_CHANGES", "body=--needs a test"]))
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a new review given the head the developer read is pinned to that commit", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Reviewing")))
    return Effect.gen(function* () {
      yield* (yield* GitHub).review(PR_URL, { verdict: "approve", body: "" }, "abc123")
      const add = gh.runs.find((args) => args.some((arg) => arg.includes("addPullRequestReview(")))
      expect(add).toEqual(expect.arrayContaining(["event=APPROVE", "commit=abc123"]))
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a line comment joins the viewer's pending review as a new thread", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("LineComment")))
    return Effect.gen(function* () {
      yield* (yield* GitHub).reviewComment(PR_URL, {
        body: "@here why?",
        path: "src/a.ts",
        side: "LEFT",
        startLine: 3,
        endLine: 5,
      })
      const add = gh.runs.find((args) => args.some((arg) => arg.includes("addPullRequestReviewThread(")))
      expect(add).toEqual(
        expect.arrayContaining(["pullRequest=PR_7", "body=@here why?", "line=5", "startLine=3", "startSide=LEFT"]),
      )
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a discard reads again until GitHub stops returning the discarded drafts", () => {
    let reads = 0
    const gh = fakeGh((args) => {
      if (!args.includes("--include")) return { stdout: "{}" }
      reads += 1
      return apiReply(graphqlPullRequest("Discard", "OPEN", reads <= 2 ? "PRR_pending" : null))
    })
    return Effect.gen(function* () {
      const github = yield* GitHub
      const discarding = yield* Effect.forkChild(github.discardReview(PR_URL))
      while (reads < 2) yield* Effect.yieldNow
      while (discarding.pollUnsafe() === undefined) yield* TestClock.adjust("1 second")
      yield* Fiber.join(discarding)
      const { reviewThreads } = yield* github.pullRequestDetail(PR_URL)
      expect(reviewThreads.flatMap((thread) => thread.comments).filter((comment) => comment.pending)).toStrictEqual([])
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("discarding when nothing is pending changes nothing on GitHub", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Discard")))
    return Effect.gen(function* () {
      yield* (yield* GitHub).discardReview(PR_URL)
      expect(gh.runs.some((args) => args.some((arg) => arg.includes("deletePullRequestReview(")))).toBe(false)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("reads a file's bytes at a ref of the pull request's repository", () => {
    const gh = fakeGh(() => ({ stdout: JSON.stringify({ encoding: "base64", content: "aGk=\nIQ==\n" }) }))
    return Effect.gen(function* () {
      const content = yield* (yield* GitHub).fileContent(PR_URL, "feat/x", "assets/my logo.png")
      expect(content).toBe("aGk=IQ==")
      expect(gh.runs).toContainEqual(["api", "repos/o/r/contents/assets/my%20logo.png?ref=feat%2Fx"])
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a file too large for the contents API has no preview", () => {
    const gh = fakeGh(() => ({ stdout: JSON.stringify({ encoding: "none", content: "" }) }))
    return Effect.gen(function* () {
      expect(yield* (yield* GitHub).fileContent(PR_URL, "abc", "big.png")).toBeNull()
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("everyone asking about the same pull request shares one gh run until the app refreshes again", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Shared")))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* Effect.all([github.pullRequest(PR_URL), github.pullRequest(PR_URL), github.pullRequestDetail(PR_URL)], {
        concurrency: "unbounded",
      })
      yield* TestClock.adjust("49 seconds")
      yield* github.pullRequest(PR_URL)
      expect(gh.runs.filter(isRead)).toHaveLength(1)

      yield* TestClock.adjust("1 second")
      yield* github.pullRequest(PR_URL)
      expect(gh.runs.filter(isRead)).toHaveLength(2)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("pull requests asked for together share one gh run, and one GitHub cannot find fails alone", () => {
    const gh = fakeGh((args) => {
      const numbers = args.flatMap((arg) => /^number\d+=(\d+)$/.exec(arg)?.slice(1) ?? [])
      const reads = numbers.map((number, index) => [
        `pr${index}`,
        number === "404"
          ? null
          : { pullRequest: { ...graphqlPullRequest(`#${number}`).data.pr0.pullRequest, url: urlOf(Number(number)) } },
      ])
      const missing = numbers.indexOf("404")
      return apiReply({
        data: Object.fromEntries(reads),
        ...(missing === -1
          ? {}
          : { errors: [{ type: "NOT_FOUND", path: [`pr${missing}`], message: "Could not resolve to a PullRequest" }] }),
      })
    })
    return Effect.gen(function* () {
      const github = yield* GitHub
      const [first, missing, second] = yield* Effect.all(
        [github.pullRequest(urlOf(1)), Effect.flip(github.pullRequest(urlOf(404))), github.pullRequest(urlOf(2))],
        { concurrency: "unbounded" },
      )
      expect(gh.runs.filter(isRead)).toHaveLength(1)
      expect([first.title, second.title]).toStrictEqual(["#1", "#2"])
      expect(missing.message).toContain("Could not resolve to a PullRequest")
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a read gh cannot send fails with gh's own error, not a JSON parse error", () => {
    const gh = fakeGh(() => ({
      stderr: "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n",
      exitCode: 1,
    }))
    return Effect.gen(function* () {
      const github = yield* GitHub
      const error = yield* Effect.flip(github.pullRequest(urlOf(1)))
      expect(error.message).toContain("error connecting to api.github.com")
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a merge through HinaCode shows on the next read", () => {
    let state = "OPEN"
    const gh = fakeGh((args) => {
      if (args[1] === "merge") state = "MERGED"
      return apiReply(graphqlPullRequest("Merging", state))
    })
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.pullRequest(PR_URL)
      yield* github.merge(PR_URL, "squash")
      expect((yield* github.pullRequest(PR_URL)).status).toBe("merged")
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("tells every view when a read comes back different, and only then", () => {
    let title = "Before"
    const gh = fakeGh(() => apiReply(graphqlPullRequest(title)))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.pullRequest(PR_URL)
      yield* TestClock.adjust("1 minute")
      yield* github.pullRequest(PR_URL)
      expect(gh.pushed.filter(isPullRequestPush)).toStrictEqual([])

      title = "After"
      yield* TestClock.adjust("1 minute")
      yield* github.pullRequest(PR_URL)
      expect(gh.pushed.filter(isPullRequestPush)).toStrictEqual([{ type: "github.pullRequest", url: PR_URL }])
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("reads again while GitHub is still working out whether the branch conflicts", () => {
    let mergeable = "UNKNOWN"
    const gh = fakeGh(() => apiReply(withMergeable(graphqlPullRequest("Conflict"), mergeable)))
    return Effect.gen(function* () {
      const github = yield* GitHub
      expect((yield* github.pullRequestDetail(PR_URL)).mergeable).toBe("unknown")

      mergeable = "CONFLICTING"
      yield* TestClock.adjust("2 seconds")
      expect((yield* github.pullRequestDetail(PR_URL)).mergeable).toBe("conflicting")
      expect(gh.pushed.filter(isPullRequestPush)).toStrictEqual([{ type: "github.pullRequest", url: PR_URL }])
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("gives up on a mergeability GitHub never works out after a few reads", () => {
    const gh = fakeGh(() => apiReply(withMergeable(graphqlPullRequest("Stuck"), "UNKNOWN")))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.pullRequestDetail(PR_URL)
      for (let tick = 0; tick < 10; tick++) {
        yield* TestClock.adjust("2 seconds")
        yield* github.pullRequestDetail(PR_URL)
      }
      expect(gh.runs.filter(isRead)).toHaveLength(6)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a merge rereads the open pull requests of the same repository in one gh run", () => {
    const merged = new Set<string>()
    const gh = fakeGh((args) => {
      if (args[1] === "merge") merged.add(String(args[2]))
      const numbers = args.flatMap((arg) => /^number\d+=(\d+)$/.exec(arg)?.slice(1) ?? [])
      const reads = numbers.map((number, index) => {
        const url = urlOf(Number(number))
        const pullRequest = graphqlPullRequest(`#${number}`, merged.has(url) ? "MERGED" : "OPEN").data.pr0.pullRequest
        return [`pr${index}`, { pullRequest: { ...pullRequest, url } }]
      })
      return apiReply({ data: Object.fromEntries(reads) })
    })
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* Effect.all([github.pullRequest(urlOf(1)), github.pullRequest(urlOf(2))], { concurrency: "unbounded" })
      yield* github.merge(urlOf(1), "squash")
      expect(gh.runs.filter(isRead)).toHaveLength(2)
      expect(gh.pushed.filter(isPullRequestPush)).toStrictEqual([{ type: "github.pullRequest", url: urlOf(1) }])
      expect((yield* github.pullRequest(urlOf(1))).status).toBe("merged")
      expect(gh.runs.filter(isRead)).toHaveLength(2)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a merge GitHub refuses rereads the pull request, so a conflict it missed shows", () => {
    let mergeable = "MERGEABLE"
    const gh = fakeGh((args) => {
      if (args[1] === "merge") {
        mergeable = "CONFLICTING"
        return { stderr: "Pull request is not mergeable: the merge commit cannot be cleanly created.", exitCode: 1 }
      }
      return apiReply(withMergeable(graphqlPullRequest("Refused"), mergeable))
    })
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.pullRequestDetail(PR_URL)
      yield* Effect.flip(github.merge(PR_URL, "squash"))
      expect(gh.pushed.filter(isPullRequestPush)).toStrictEqual([{ type: "github.pullRequest", url: PR_URL }])
      expect((yield* github.pullRequestDetail(PR_URL)).mergeable).toBe("conflicting")
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a refresh rereads a pull request merged elsewhere, even right after a fresh read", () => {
    let state = "OPEN"
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Merged by an agent", state)))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.pullRequestDetail(PR_URL, { fresh: true })
      state = "MERGED"
      yield* github.refresh(PR_URL)
      expect(gh.pushed.filter(isPullRequestPush)).toStrictEqual([{ type: "github.pullRequest", url: PR_URL }])
      expect((yield* github.pullRequest(PR_URL)).status).toBe("merged")
      expect(gh.runs.filter(isRead)).toHaveLength(2)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a refresh tells views to reload a pull request it has not read, and leaves a merged one alone", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Done", "MERGED")))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.refresh(PR_URL)
      expect(gh.runs.filter(isRead)).toHaveLength(0)
      expect(gh.pushed.filter(isPullRequestPush)).toStrictEqual([{ type: "github.pullRequest", url: PR_URL }])
      yield* github.pullRequest(PR_URL)
      yield* github.refresh(PR_URL)
      expect(gh.runs.filter(isRead)).toHaveLength(1)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a fresh read skips the cache, and fresh reads close together share one gh run", () => {
    let title = "Cached"
    const gh = fakeGh(() => apiReply(graphqlPullRequest(title)))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.pullRequestDetail(PR_URL)
      title = "Closed on GitHub"
      const [first, second] = yield* Effect.all(
        [github.pullRequestDetail(PR_URL, { fresh: true }), github.pullRequestDetail(PR_URL, { fresh: true })],
        { concurrency: "unbounded" },
      )
      expect([first.title, second.title]).toStrictEqual(["Closed on GitHub", "Closed on GitHub"])
      yield* github.pullRequestDetail(PR_URL, { fresh: true })
      expect(gh.runs.filter(isRead)).toHaveLength(2)

      yield* TestClock.adjust("10 seconds")
      yield* github.pullRequestDetail(PR_URL, { fresh: true })
      expect(gh.runs.filter(isRead)).toHaveLength(3)
    }).pipe(Effect.provide(gh.layer))
  })
})

const listItem = (number: number, overrides: Record<string, unknown> = {}) => ({
  url: urlOf(number),
  number,
  title: `#${number}`,
  isDraft: false,
  reviewDecision: "APPROVED",
  viewerDidAuthor: false,
  updatedAt: "2026-12-06T00:00:00Z",
  viewerLatestReviewRequest: null,
  author: { login: "octocat" },
  headRefName: "feat/x",
  baseRefName: "main",
  additions: 3,
  deletions: 1,
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
  ...overrides,
})

const variable = (args: ReadonlyArray<string>, name: string) =>
  args.flatMap((arg) => new RegExp(`^${name}(\\d+)=(.*)$`).exec(arg)?.slice(2) ?? [])

const listsReply =
  (lists: Record<string, ReadonlyArray<unknown>>) =>
  (args: ReadonlyArray<string>): GhReply =>
    apiReply({
      data: Object.fromEntries(
        variable(args, "name").map((name, index) => [`repo${index}`, { pullRequests: { nodes: lists[name] ?? [] } }]),
      ),
    })

const repo = (name: string) => ({ owner: "o", name })

describe("repository pull request lists", () => {
  it.effect("lists of several repositories asked for together share one GraphQL request", () => {
    const gh = fakeGh(listsReply({ r: [listItem(1)], s: [listItem(2), listItem(3)], t: [] }))
    return Effect.gen(function* () {
      const github = yield* GitHub
      const lists = yield* Effect.all(
        [repo("r"), repo("s"), repo("t")].map((repository) => github.repositoryPullRequests(repository)),
        { concurrency: "unbounded" },
      )
      expect(lists.map((list) => list.map((item) => item.number))).toStrictEqual([[1], [2, 3], []])
      expect(gh.runs.filter(isRead)).toHaveLength(1)
      expect(variable(gh.runs[0] ?? [], "owner")).toStrictEqual(["o", "o", "o"])
      expect(variable(gh.runs[0] ?? [], "name")).toStrictEqual(["r", "s", "t"])
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("decodes a list item's status, checks, review and the viewer's part in it", () => {
    const gh = fakeGh(
      listsReply({
        r: [
          listItem(4, {
            isDraft: true,
            reviewDecision: "CHANGES_REQUESTED",
            viewerDidAuthor: true,
            viewerLatestReviewRequest: { asCodeOwner: false },
            author: null,
            commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
          }),
          listItem(5, { reviewDecision: null, commits: { nodes: [{ commit: { statusCheckRollup: null } }] } }),
        ],
      }),
    )
    return Effect.gen(function* () {
      const [draft, plain] = yield* (yield* GitHub).repositoryPullRequests(repo("r"))
      expect(draft).toStrictEqual({
        url: urlOf(4),
        number: 4,
        title: "#4",
        status: "draft",
        checks: "failing",
        review: "changesRequested",
        author: "ghost",
        headRefName: "feat/x",
        baseRefName: "main",
        additions: 3,
        deletions: 1,
        updatedAt: "2026-12-06T00:00:00Z",
        viewerIsAuthor: true,
        viewerReviewRequested: true,
      })
      expect(plain).toMatchObject({
        status: "open",
        checks: null,
        review: null,
        viewerIsAuthor: false,
        viewerReviewRequested: false,
      })
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("serves a repository with open pull requests from the cache for a minute, an empty one for ten", () => {
    const gh = fakeGh(listsReply({ r: [listItem(1)], empty: [] }))
    return Effect.gen(function* () {
      const github = yield* GitHub
      const readBoth = Effect.all([
        github.repositoryPullRequests(repo("r")),
        github.repositoryPullRequests(repo("empty")),
      ])
      yield* readBoth
      yield* TestClock.adjust("59 seconds")
      yield* readBoth
      expect(gh.runs.filter(isRead)).toHaveLength(2)

      yield* TestClock.adjust("1 second")
      yield* readBoth
      expect(gh.runs.filter(isRead)).toHaveLength(3)
      expect(variable(gh.runs.at(-1) ?? [], "name")).toStrictEqual(["r"])
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a fresh read asks GitHub again", () => {
    let title = "Before"
    const gh = fakeGh((args) => listsReply({ r: [listItem(1, { title })] })(args))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.repositoryPullRequests(repo("r"))
      title = "After"
      expect((yield* github.repositoryPullRequests(repo("r")))[0]?.title).toBe("Before")
      expect((yield* github.repositoryPullRequests(repo("r"), { fresh: true }))[0]?.title).toBe("After")
      expect(gh.runs.filter(isRead)).toHaveLength(2)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("keeps answering with the last list while GitHub is rate limited", () => {
    let limited = false
    const gh = fakeGh((args) => (limited ? primaryLimitHit(3600) : listsReply({ r: [listItem(1)] })(args)))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.repositoryPullRequests(repo("r"))
      limited = true
      const list = yield* github.repositoryPullRequests(repo("r"), { fresh: true })
      expect(list.map((item) => item.number)).toStrictEqual([1])
    }).pipe(Effect.provide(gh.layer))
  })
})

const isMutation = (args: ReadonlyArray<string>) => args.some((arg) => arg.startsWith("query=mutation"))

const timelineCommit = (oid: string, author: unknown) => ({
  commit: { oid, messageHeadline: oid, committedDate: "2026-12-06T00:00:00Z", url: `${PR_URL}/commits/${oid}`, author },
})

describe("pull request actions on GitHub", () => {
  it.effect("a merge passes the head the developer saw, and can wait for checks", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Merging")))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.merge(PR_URL, "squash", { head: "abc", auto: true })
      expect(gh.runs).toContainEqual(["pr", "merge", PR_URL, "--squash", "--match-head-commit", "abc", "--auto"])
      yield* github.disableAutoMerge(PR_URL)
      expect(gh.runs).toContainEqual(["pr", "merge", PR_URL, "--disable-auto"])
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("resolving a review thread sends the mutation and rereads the pull request", () => {
    const gh = fakeGh((args) => (isMutation(args) ? apiReply({ data: {} }) : apiReply(graphqlPullRequest("Threads"))))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.resolveReviewThread(PR_URL, "PRRT_1", true)
      yield* github.resolveReviewThread(PR_URL, "PRRT_1", false)
      const mutations = gh.runs.filter(isMutation)
      expect(
        mutations.map((args) => args.find((arg) => arg.startsWith("query="))?.match(/\{ (\w+)\(/)?.[1]),
      ).toStrictEqual(["resolveReviewThread", "unresolveReviewThread"])
      expect(mutations.every((args) => args.includes("thread=PRRT_1"))).toBe(true)
      expect(gh.runs.filter((args) => isRead(args) && !isMutation(args))).toHaveLength(2)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("reads a pull request's commits newest first", () => {
    const gh = fakeGh(() =>
      apiReply({
        data: {
          repository: {
            pullRequest: {
              commits: {
                nodes: [
                  timelineCommit("first", { name: "Octo Cat", user: { login: "octocat" } }),
                  timelineCommit("second", { name: "Someone", user: null }),
                ],
              },
            },
          },
        },
      }),
    )
    return Effect.gen(function* () {
      const { commits } = yield* (yield* GitHub).pullRequestTimeline(PR_URL)
      expect(commits.map(({ oid, author }) => ({ oid, author }))).toStrictEqual([
        { oid: "second", author: "Someone" },
        { oid: "first", author: "octocat" },
      ])
    }).pipe(Effect.provide(gh.layer))
  })
})

const withMergeable = (reply: ReturnType<typeof graphqlPullRequest>, mergeable: string) => ({
  data: { pr0: { pullRequest: { ...reply.data.pr0.pullRequest, mergeable } } },
})

const isPullRequestPush = (event: PushEvent) => event.type === "github.pullRequest"

describe("issue reads", () => {
  const ISSUE_URL = "https://github.com/o/r/issues/756"
  const graphqlIssue = (state: string, stateReason: string | null) => ({
    data: {
      repository: {
        issue: { url: ISSUE_URL, number: 756, title: "Old owner table", state, stateReason, author: null },
      },
    },
  })

  it.effect("reads an issue's title, author and whether it closed as completed or not planned", () => {
    const replies = [
      graphqlIssue("OPEN", null),
      graphqlIssue("CLOSED", "COMPLETED"),
      graphqlIssue("CLOSED", "DUPLICATE"),
    ]
    const gh = fakeGh(() => apiReply(replies.shift()))
    return Effect.gen(function* () {
      const github = yield* GitHub
      expect(yield* github.issue(ISSUE_URL)).toStrictEqual({
        url: ISSUE_URL,
        number: 756,
        title: "Old owner table",
        status: "open",
        author: "ghost",
      })
      yield* TestClock.adjust("5 minutes")
      expect((yield* github.issue(ISSUE_URL)).status).toBe("completed")
      yield* TestClock.adjust("5 minutes")
      expect((yield* github.issue(ISSUE_URL)).status).toBe("notPlanned")
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a number that is a pull request fails with GitHub's own error", () => {
    const gh = fakeGh(() =>
      apiReply({
        data: { repository: { issue: null } },
        errors: [{ type: "NOT_FOUND", path: ["repository", "issue"], message: "Could not resolve to an Issue" }],
      }),
    )
    return Effect.gen(function* () {
      const error = yield* Effect.flip((yield* GitHub).issue(ISSUE_URL))
      expect(error.message).toContain("Could not resolve to an Issue")
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("rejects a URL that is not an issue before running gh", () => {
    const gh = fakeGh(() => apiReply(graphqlIssue("OPEN", null)))
    return Effect.gen(function* () {
      const error = yield* Effect.flip((yield* GitHub).issue("https://github.com/o/r/pull/756"))
      expect(error._tag).toBe("IssueUrlInvalidError")
      expect(gh.runs).toHaveLength(0)
    }).pipe(Effect.provide(gh.layer))
  })
})

describe("rate limits", () => {
  it.effect("does not run gh again until a used-up rate limit resets", () => {
    const gh = fakeGh(() => primaryLimitHit(3600))
    return Effect.gen(function* () {
      const github = yield* GitHub
      expect((yield* Effect.flip(github.pullRequest(PR_URL)))._tag).toBe("GitHubRateLimitedError")
      yield* TestClock.adjust("59 minutes")
      expect((yield* Effect.flip(github.pullRequestDetail(PR_URL)))._tag).toBe("GitHubRateLimitedError")
      expect((yield* Effect.flip(github.merge(PR_URL, "squash")))._tag).toBe("GitHubRateLimitedError")
      expect(gh.runs).toHaveLength(1)

      yield* TestClock.adjust("1 minute")
      yield* Effect.flip(github.pullRequest(PR_URL))
      expect(gh.runs).toHaveLength(2)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("stops before GitHub refuses once a response says nothing is left", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Last one"), { remaining: 0, reset: 600 }))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.pullRequest(PR_URL)
      yield* TestClock.adjust("9 minutes")
      expect((yield* github.pullRequest(PR_URL)).title).toBe("Last one")
      expect(gh.runs).toHaveLength(1)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("waits as long as retry-after asks after a secondary rate limit", () => {
    const gh = fakeGh(() => secondaryLimitHit(120))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* Effect.flip(github.pullRequest(PR_URL))
      yield* TestClock.adjust("119 seconds")
      yield* Effect.flip(github.pullRequest(PR_URL))
      expect(gh.runs.filter(isRead)).toHaveLength(1)

      yield* TestClock.adjust("1 second")
      yield* Effect.flip(github.pullRequest(PR_URL))
      expect(gh.runs.filter(isRead)).toHaveLength(2)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("waits a minute after a secondary rate limit without retry-after, then twice as long", () => {
    const gh = fakeGh(() => secondaryLimitHit())
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* Effect.flip(github.pullRequest(PR_URL))
      yield* TestClock.adjust("59 seconds")
      yield* Effect.flip(github.pullRequest(PR_URL))
      expect(gh.runs.filter(isRead)).toHaveLength(1)

      yield* TestClock.adjust("1 second")
      yield* Effect.flip(github.pullRequest(PR_URL))
      expect(gh.runs.filter(isRead)).toHaveLength(2)

      yield* TestClock.adjust("119 seconds")
      yield* Effect.flip(github.pullRequest(PR_URL))
      expect(gh.runs.filter(isRead)).toHaveLength(2)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("a rate limit another gh command hits pauses pull request reads too", () => {
    const gh = fakeGh((args) => {
      if (isRateLimitProbe(args)) return { stdout: graphqlUsedUp(3600) }
      if (args[1] === "merge")
        return { stderr: "GraphQL: API rate limit already exceeded for user ID 1.\n", exitCode: 1 }
      return apiReply(graphqlPullRequest("Unread"))
    })
    return Effect.gen(function* () {
      const github = yield* GitHub
      expect((yield* Effect.flip(github.merge(PR_URL, "squash")))._tag).toBe("GitHubRateLimitedError")
      expect((yield* Effect.flip(github.pullRequest(PR_URL)))._tag).toBe("GitHubRateLimitedError")
      expect(gh.runs.filter(isRead)).toHaveLength(0)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("still reads the sign-in state while GitHub is rate limited", () => {
    const gh = fakeGh((args) =>
      args[0] === "auth"
        ? { stdout: JSON.stringify({ hosts: { "github.com": [account({ login: "me" })] } }) }
        : primaryLimitHit(3600),
    )
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* Effect.flip(github.pullRequest(PR_URL))
      expect(yield* github.auth).toStrictEqual({ type: "signedIn", host: "github.com", login: "me" })
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("keeps answering with the last read while GitHub is rate limited", () => {
    let limited = false
    const gh = fakeGh(() => (limited ? primaryLimitHit(3600) : apiReply(graphqlPullRequest("Before the limit"))))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.pullRequest(PR_URL)
      limited = true
      yield* TestClock.adjust("5 minutes")
      expect((yield* github.pullRequest(PR_URL)).title).toBe("Before the limit")
      expect((yield* github.pullRequestDetail(PR_URL)).title).toBe("Before the limit")
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("refreshes pull requests every 5 minutes once less than a fifth of the budget is left", () => {
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Low"), { remaining: 999 }))
    return Effect.gen(function* () {
      const github = yield* GitHub
      yield* github.pullRequest(PR_URL)
      yield* TestClock.adjust("4 minutes")
      yield* github.pullRequest(PR_URL)
      expect(gh.runs.filter(isRead)).toHaveLength(1)

      yield* TestClock.adjust("1 minute")
      yield* github.pullRequest(PR_URL)
      expect(gh.runs.filter(isRead)).toHaveLength(2)
    }).pipe(Effect.provide(gh.layer))
  })

  it.effect("tells the windows once when the budget runs low and once when it runs out", () => {
    let remaining = 4000
    const gh = fakeGh(() => apiReply(graphqlPullRequest("Budget"), { remaining, reset: 3600 }))
    return Effect.gen(function* () {
      const github = yield* GitHub
      const readFresh = Effect.andThen(TestClock.adjust("5 minutes"), github.pullRequest(PR_URL))
      for (const left of [4000, 999, 600, 0]) {
        remaining = left
        yield* readFresh
      }
      expect(gh.pushed).toStrictEqual([
        {
          type: "github.rateLimit",
          level: "low",
          rateLimit: { resource: "graphql", limit: 5000, remaining: 999, used: 4001, resetsAt: 3_600_000 },
        },
        {
          type: "github.rateLimit",
          level: "exhausted",
          rateLimit: { resource: "graphql", limit: 5000, remaining: 0, used: 5000, resetsAt: 3_600_000 },
        },
      ])
    }).pipe(Effect.provide(gh.layer))
  })
})

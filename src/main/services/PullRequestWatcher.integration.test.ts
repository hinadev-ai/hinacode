import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import * as SourceControl from "./SourceControl.ts"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, layer } from "@effect/vitest"
import { NodeServices } from "@effect/platform-node"
import { Deferred, Effect, Fiber, Layer } from "effect"
import type { PushEvent } from "../../shared/contract.ts"
import type { PullRequestDetail, ThreadStatus } from "../../shared/domain.ts"
import { allWatchEventKinds } from "../../shared/domain.ts"
import * as Db from "../db/client.ts"
import { seedThread } from "../db/testing.ts"
import * as AgentAccounts from "./AgentAccounts.ts"
import { AgentRunner } from "./AgentRunner.ts"
import { Events } from "./Events.ts"
import * as Git from "./Git.ts"
import { GitHub, GitHubCliMissingError } from "./GitHub.ts"
import * as Projects from "./Projects.ts"
import { PullRequests, layer as pullRequestsLayer } from "./PullRequests.ts"
import { PullRequestWatcher, layer as watcherLayer } from "./PullRequestWatcher.ts"
import { layer as settingsLayer } from "./Settings.ts"
import * as Terminals from "./Terminals.ts"
import { Threads, layer as threadsLayer } from "./Threads.ts"
import * as Worktrees from "./Worktrees.ts"
import * as Scratch from "./Scratch.ts"
import * as Secrets from "./Secrets.ts"

const pushes: Array<PushEvent> = []
const wakes: Array<{ readonly threadId: string; readonly text: string }> = []
const details = new Map<string, PullRequestDetail>()
const unreadable = new Set<string>()
const held = new Map<string, { readonly asked: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }>()

const gitHub = Layer.mock(GitHub, {
  installed: Effect.succeed(true),
  pullRequestDetail: (url) =>
    Effect.gen(function* () {
      const hold = held.get(url)
      if (hold) {
        yield* Deferred.succeed(hold.asked, undefined)
        yield* Deferred.await(hold.release)
      }
      if (unreadable.has(url)) return yield* new GitHubCliMissingError()
      const detail = details.get(url)
      if (detail === undefined) return yield* Effect.die(new Error(`no detail seeded for ${url}`))
      return detail
    }),
})

const runner = Layer.mock(AgentRunner, {
  steerWhen: ({ threadId, text, when }) =>
    Effect.gen(function* () {
      if (!(yield* when)) return false
      wakes.push({ threadId, text })
      return true
    }),
})

const base = realpathSync(mkdtempSync(join(tmpdir(), "kk-pr-watcher-")))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const domain = threadsLayer.pipe(
  Layer.provideMerge(Scratch.layer(mkdtempSync(join(tmpdir(), "kk-scratch-")))),
  Layer.provideMerge(Secrets.layer.pipe(Layer.provide(Secrets.noKeyring))),
  Layer.provideMerge(Terminals.layer),
  Layer.provideMerge(Worktrees.layer),
  Layer.provideMerge(Projects.layer),
  Layer.provide(AgentAccounts.layer),
  Layer.provideMerge(settingsLayer(mkdtempSync(join(tmpdir(), "kk-watcher-settings-")))),
)
const testLayer = watcherLayer.pipe(
  Layer.provideMerge(pullRequestsLayer),
  Layer.provideMerge(domain),
  Layer.provideMerge(SourceControl.layer),
  Layer.provideMerge(Layer.mergeAll(Git.layer, gitHub, runner)),
  Layer.provide(Layer.succeed(Events, { publish: (event) => Effect.sync(() => void pushes.push(event)) })),
  Layer.provideMerge(Db.layer(":memory:")),
  Layer.provide(NodeServices.layer),
)

const detailFor = (url: string, overrides: Partial<PullRequestDetail> = {}): PullRequestDetail => ({
  url,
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

const failing = (url: string, overrides: Partial<PullRequestDetail> = {}) =>
  detailFor(url, {
    checks: "failing",
    checkRuns: [{ name: "CI / test", status: "failing", url: "https://ci.example/test" }],
    ...overrides,
  })

const watchedThread = (name: string, make: (url: string) => PullRequestDetail, status?: ThreadStatus) =>
  Effect.gen(function* () {
    const rootPath = join(base, name)
    mkdirSync(rootPath)
    const { threadId } = yield* seedThread({ rootPath })
    if (status) yield* Threads.use((threads) => threads.update({ id: threadId, status }))
    const url = `https://github.com/o/${name}/pull/7`
    details.set(url, make(url))
    yield* PullRequests.use((pullRequests) => pullRequests.watch(threadId, url))
    return { threadId, url }
  })

const sweep = PullRequestWatcher.use((watcher) => watcher.sweep)
const linkOf = (threadId: string) =>
  PullRequests.use((pullRequests) => pullRequests.list(threadId)).pipe(Effect.map((links) => links[0]))
const alertsFor = (threadId: string) =>
  pushes.flatMap((push) =>
    push.type === "thread.pullRequests" && push.threadId === threadId && push.alert !== undefined ? [push.alert] : [],
  )
const failsOn = (url: string, head: string, ...jobs: ReadonlyArray<readonly [name: string, job: number]>) =>
  failing(url, {
    head,
    checkRuns: jobs.map(([name, job]) => ({ name, status: "failing", url: `https://ci.example/${name}/${job}` })),
  })
const wakesFor = (threadId: string) => wakes.filter((wake) => wake.threadId === threadId)

describe("PullRequestWatcher", () => {
  layer(testLayer)((it) => {
    it.effect("keeps the news of a thread the user stopped until its next turn", () =>
      Effect.gen(function* () {
        const threads = yield* Threads
        const { threadId, url } = yield* watchedThread("stopped-by-user", (u) => detailFor(u), "running")
        yield* sweep
        yield* threads.askStop(threadId, "user")
        yield* threads.update({ id: threadId, status: "idle" })
        details.set(url, failing(url))
        yield* sweep
        expect(wakesFor(threadId)).toStrictEqual([])
        yield* threads.update({ id: threadId, status: "running" })
        yield* threads.update({ id: threadId, status: "idle" })
        yield* sweep
        expect(wakesFor(threadId)).toHaveLength(1)
      }),
    )

    it.effect("wakes the thread once when a check fails, then stays quiet", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("failing", (u) => detailFor(u))
        yield* sweep
        expect(wakesFor(threadId)).toStrictEqual([])

        details.set(url, failing(url))
        yield* sweep
        yield* sweep

        const sent = wakesFor(threadId)
        expect(sent).toHaveLength(1)
        expect(sent[0]?.text).toContain("CI / test")
        expect((yield* linkOf(threadId))?.watch).toMatchObject({ wakes: 1, failures: 0 })
        expect((yield* linkOf(threadId))?.watch?.snapshot?.failingChecks).toStrictEqual(["CI / test"])
      }),
    )

    it.effect("writes and pushes nothing when a poll finds the pull request unchanged", () =>
      Effect.gen(function* () {
        const { threadId } = yield* watchedThread("unchanged", (u) => detailFor(u))
        yield* sweep
        const before = yield* linkOf(threadId)
        const pushed = pushes.length

        yield* sweep
        yield* sweep

        expect(
          pushes.slice(pushed).filter((push) => push.type === "thread.pullRequests" && push.threadId === threadId),
        ).toStrictEqual([])
        expect(yield* linkOf(threadId)).toStrictEqual(before)
      }),
    )

    it.effect("defers the wake while the thread waits on an approval", () =>
      Effect.gen(function* () {
        const { threadId } = yield* watchedThread("deferred", (u) => failing(u), "awaiting_approval")
        yield* sweep
        expect(wakesFor(threadId)).toStrictEqual([])
        expect((yield* linkOf(threadId))?.watch?.snapshot).toBeNull()

        yield* Threads.use((threads) => threads.update({ id: threadId, status: "idle" }))
        yield* sweep
        expect(wakesFor(threadId)).toHaveLength(1)
      }),
    )

    it.effect("ends the watch on a merge without waking the thread", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("merged", (u) => detailFor(u))
        yield* sweep
        details.set(url, detailFor(url, { status: "merged", checks: "passing" }))
        yield* sweep

        expect(wakesFor(threadId)).toStrictEqual([])
        expect((yield* linkOf(threadId))?.watch).toBeNull()
      }),
    )

    it.effect("reports a close and ends the watch", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("closed", (u) => detailFor(u))
        yield* sweep
        details.set(url, detailFor(url, { status: "closed" }))
        yield* sweep

        const sent = wakesFor(threadId)
        expect(sent).toHaveLength(1)
        expect(sent[0]?.text).toContain("closed")
        expect(sent[0]?.text).not.toContain("The watch stays on")
        expect((yield* linkOf(threadId))?.watch).toBeNull()
      }),
    )

    it.effect("ends the watch at the update cap without promising more reports", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("capped", (u) => detailFor(u))
        yield* sweep
        const link = yield* linkOf(threadId)
        const watch = link?.watch
        if (!link || !watch) throw new Error("the thread should be watching")
        yield* PullRequests.use((pullRequests) =>
          pullRequests.updateWatch(link.id, watch.generation, { ...watch, wakes: 24 }),
        )
        details.set(url, failing(url))
        yield* sweep

        const sent = wakesFor(threadId)
        expect(sent).toHaveLength(1)
        expect(sent[0]?.text).toContain("Watching has ended after 25 updates")
        expect(sent[0]?.text).not.toContain("The watch stays on")
        expect((yield* linkOf(threadId))?.watch).toBeNull()
      }),
    )

    it.effect("clears the watch of an archived thread without waking it", () =>
      Effect.gen(function* () {
        const { threadId } = yield* watchedThread("archived", (u) => failing(u))
        yield* Threads.use((threads) => threads.update({ id: threadId, status: "archived" }))
        yield* sweep
        expect(wakesFor(threadId)).toStrictEqual([])
        expect((yield* linkOf(threadId))?.watch).toBeNull()
      }),
    )

    it.effect("clears the watch of a settled thread without waking it", () =>
      Effect.gen(function* () {
        const { threadId } = yield* watchedThread("settled", (u) => failing(u))
        yield* Threads.use((threads) => threads.settle(threadId))
        yield* sweep
        expect(wakesFor(threadId)).toStrictEqual([])
        expect((yield* linkOf(threadId))?.watch).toBeNull()
      }),
    )

    it.effect("drops a stopped watch's poll after a replacement watch starts", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("restarted-after-stop", (u) => failing(u))
        const hold = { asked: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
        held.set(url, hold)
        const pullRequests = yield* PullRequests
        const original = yield* linkOf(threadId)

        const running = yield* Effect.forkChild(sweep)
        yield* Deferred.await(hold.asked)
        yield* pullRequests.unwatch(threadId, url)
        const replacement = yield* pullRequests.watch(threadId, url, ["reviewChanged"])
        yield* Deferred.succeed(hold.release, undefined)
        yield* Fiber.join(running)

        expect(wakesFor(threadId)).toStrictEqual([])
        expect((yield* linkOf(threadId))?.watch).toStrictEqual(replacement.watch)
        expect(replacement.watch?.generation).not.toBe(original?.watch?.generation)
      }),
    )

    it.effect("gives up after repeated read failures and tells the thread why", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("unreadable", (u) => detailFor(u))
        unreadable.add(url)
        for (let poll = 0; poll < 15; poll++) yield* sweep

        const sent = wakesFor(threadId)
        expect(sent).toHaveLength(1)
        expect(sent[0]?.text).toContain("could not be read")
        expect((yield* linkOf(threadId))?.watch).toBeNull()
      }),
    )
  })
})

describe("PullRequestWatcher CI limit", () => {
  layer(testLayer)((it) => {
    const poll = (url: string, detail: PullRequestDetail) =>
      Effect.andThen(
        Effect.sync(() => details.set(url, detail)),
        sweep,
      )

    it.effect("gives the thread two tries, then tells the user which check failed", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("limit", (u) => detailFor(u))
        yield* poll(url, failsOn(url, "one", ["test", 1]))
        yield* poll(url, failsOn(url, "two", ["test", 2]))
        expect(wakesFor(threadId)).toHaveLength(2)
        expect(alertsFor(threadId)).toStrictEqual([])

        yield* poll(url, failsOn(url, "three", ["test", 3]))
        yield* sweep
        yield* poll(url, failsOn(url, "four", ["test", 4]))

        expect(wakesFor(threadId)).toHaveLength(2)
        expect(alertsFor(threadId)).toStrictEqual([{ url, reason: "ciLimit", check: "test" }])
        expect((yield* linkOf(threadId))?.watch?.snapshot?.checks).toBe("failing")
      }),
    )

    it.effect("counts a run once, however many of its checks fail and whenever they do", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("one-round", (u) => detailFor(u))
        yield* poll(url, failsOn(url, "one", ["lint", 1]))
        yield* poll(url, failsOn(url, "one", ["lint", 1], ["test", 2]))
        yield* poll(url, failsOn(url, "one", ["lint", 1], ["test", 2], ["e2e", 3]))

        expect(wakesFor(threadId)).toHaveLength(3)
        expect(wakesFor(threadId)[2]?.text).toContain("e2e")
        expect(wakesFor(threadId)[2]?.text).not.toContain("lint")
        expect(alertsFor(threadId)).toStrictEqual([])
        expect((yield* linkOf(threadId))?.watch?.ci?.failed).toBe(1)
      }),
    )

    it.effect("starts again after a green run", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("green", (u) => detailFor(u))
        yield* poll(url, failsOn(url, "one", ["test", 1]))
        yield* poll(url, failsOn(url, "two", ["test", 2]))
        yield* poll(url, detailFor(url, { head: "three", checks: "passing" }))
        yield* poll(url, failsOn(url, "four", ["test", 4]))
        yield* poll(url, failsOn(url, "five", ["test", 5]))

        expect(wakesFor(threadId)).toHaveLength(5)
        expect(alertsFor(threadId)).toStrictEqual([])
      }),
    )

    it.effect("tells and counts a rerun that failed again between two polls, not one still running", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("rerun", (u) => detailFor(u))
        yield* poll(url, failsOn(url, "one", ["test", 1]))
        yield* poll(url, detailFor(url, { head: "one", checkRuns: [{ name: "test", status: "pending", url: null }] }))
        expect(wakesFor(threadId)).toHaveLength(1)

        yield* poll(url, failsOn(url, "one", ["test", 2]))
        expect(wakesFor(threadId)).toHaveLength(2)
        yield* poll(url, failsOn(url, "one", ["test", 3]))
        expect(wakesFor(threadId)).toHaveLength(2)
        expect(alertsFor(threadId)).toStrictEqual([{ url, reason: "ciLimit", check: "test" }])
      }),
    )

    it.effect("asks once to rerun cancelled jobs and never counts them", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("cancelled", (u) => detailFor(u))
        const cancelled = { name: "mac", status: "failing", cancelled: true, url: "https://ci.example/mac/1" } as const
        yield* poll(url, failing(url, { checkRuns: [cancelled, { name: "test", status: "pending", url: null }] }))
        expect(wakesFor(threadId)).toStrictEqual([])

        yield* poll(url, failing(url, { checkRuns: [cancelled] }))
        yield* poll(url, failing(url, { checkRuns: [{ ...cancelled, url: "https://ci.example/mac/2" }] }))

        expect(wakesFor(threadId)).toHaveLength(1)
        expect(wakesFor(threadId)[0]?.text).toContain("Rerun")
        expect(wakesFor(threadId)[0]?.text).not.toContain("root cause")
        expect((yield* linkOf(threadId))?.watch?.ci?.failed).toBe(0)
      }),
    )

    it.effect("still wakes a thread at the limit for a review", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("limit-review", (u) => detailFor(u))
        for (const head of ["one", "two"]) yield* poll(url, failsOn(url, head, ["test", 1]))
        yield* poll(url, { ...failsOn(url, "three", ["test", 1]), review: "changesRequested" })

        expect(wakesFor(threadId)).toHaveLength(3)
        expect(wakesFor(threadId)[2]?.text).toContain("requested changes")
        expect(wakesFor(threadId)[2]?.text).not.toContain("Checks failed")
        expect(alertsFor(threadId)).toHaveLength(1)
      }),
    )

    it.effect("tells a held-back failure as the first one after the user writes", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("user-writes", (u) => detailFor(u))
        for (const head of ["one", "two", "three"]) yield* poll(url, failsOn(url, head, ["test", 1]))
        expect(wakesFor(threadId)).toHaveLength(2)

        yield* PullRequests.use((pullRequests) => pullRequests.resetCi(threadId))
        yield* sweep
        yield* sweep
        expect(wakesFor(threadId)).toHaveLength(3)
        expect((yield* linkOf(threadId))?.watch?.ci?.failed).toBe(1)
      }),
    )

    it.effect("gives both tries back when the user writes below the limit, without repeating a failure", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("user-writes-early", (u) => detailFor(u))
        for (const head of ["one", "two"]) yield* poll(url, failsOn(url, head, ["test", 1]))
        yield* PullRequests.use((pullRequests) => pullRequests.resetCi(threadId))
        yield* sweep
        expect(wakesFor(threadId)).toHaveLength(2)

        for (const head of ["three", "four"]) yield* poll(url, failsOn(url, head, ["test", 1]))
        expect(wakesFor(threadId)).toHaveLength(4)
        yield* poll(url, failsOn(url, "five", ["test", 1]))
        expect(wakesFor(threadId)).toHaveLength(4)
        expect(alertsFor(threadId)).toHaveLength(1)
      }),
    )

    it.effect("keeps the count when the thread watches the same pull request again", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("rewatch", (u) => detailFor(u))
        for (const head of ["one", "two"]) yield* poll(url, failsOn(url, head, ["test", 1]))
        yield* PullRequests.use((pullRequests) => pullRequests.watch(threadId, url))
        yield* sweep
        yield* poll(url, failsOn(url, "three", ["test", 1]))
        expect(alertsFor(threadId)).toHaveLength(1)
      }),
    )

    it.effect("counts a rerun, and repeats nothing, when the thread keeps watching the same pull request", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("rewatch-rerun", (u) => detailFor(u))
        const watchAgain = PullRequests.use((pullRequests) => pullRequests.watch(threadId, url))
        yield* poll(url, failsOn(url, "one", ["test", 1]))
        yield* watchAgain
        yield* sweep
        expect(wakesFor(threadId)).toHaveLength(1)

        yield* poll(url, failsOn(url, "two", ["test", 2]))
        yield* watchAgain
        yield* poll(url, failsOn(url, "two", ["test", 3]))
        expect(wakesFor(threadId)).toHaveLength(2)
        expect(alertsFor(threadId)).toStrictEqual([{ url, reason: "ciLimit", check: "test" }])
      }),
    )

    it.effect("does not tell the user about a thread that was settled while GitHub answered", () =>
      Effect.gen(function* () {
        const { threadId, url } = yield* watchedThread("settled-meanwhile", (u) => detailFor(u))
        for (const head of ["one", "two"]) yield* poll(url, failsOn(url, head, ["test", 1]))
        details.set(url, failsOn(url, "three", ["test", 1]))
        const hold = { asked: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
        held.set(url, hold)
        const running = yield* Effect.forkChild(sweep)
        yield* Deferred.await(hold.asked)
        yield* Threads.use((threads) => threads.settle(threadId))
        yield* Deferred.succeed(hold.release, undefined)
        yield* Fiber.join(running)
        expect(alertsFor(threadId)).toStrictEqual([])
        expect((yield* linkOf(threadId))?.watch).toBeNull()
      }),
    )

    it.effect("does not repeat a failure that an older version already told", () =>
      Effect.gen(function* () {
        const { threadId } = yield* watchedThread("upgraded", (u) => failsOn(u, "one", ["test", 1]))
        yield* sweep
        const link = (yield* linkOf(threadId))!
        const { ci: _, ...old } = link.watch!
        yield* PullRequests.use((pullRequests) => pullRequests.updateWatch(link.id, old.generation, old))
        yield* sweep
        expect(wakesFor(threadId)).toHaveLength(1)
      }),
    )

    it.effect("tells the user when watching ends at the update cap or on a pull request it cannot read", () =>
      Effect.gen(function* () {
        const capped = yield* watchedThread("alert-capped", (u) => detailFor(u))
        yield* sweep
        const link = (yield* linkOf(capped.threadId))!
        yield* PullRequests.use((pullRequests) =>
          pullRequests.updateWatch(link.id, link.watch!.generation, { ...link.watch!, wakes: 24 }),
        )
        yield* poll(capped.url, failing(capped.url))
        expect(alertsFor(capped.threadId)).toStrictEqual([{ url: capped.url, reason: "capped", check: null }])

        const lost = yield* watchedThread("alert-unreadable", (u) => detailFor(u), "awaiting_approval")
        unreadable.add(lost.url)
        for (let read = 0; read < 15; read++) yield* sweep
        expect(alertsFor(lost.threadId)).toStrictEqual([{ url: lost.url, reason: "unreadable", check: null }])
      }),
    )

    it.effect("does not tell the user about a merged, closed or unwatched pull request", () =>
      Effect.gen(function* () {
        const merged = yield* watchedThread("quiet-merged", (u) => detailFor(u, { status: "merged" }))
        const closed = yield* watchedThread("quiet-closed", (u) => detailFor(u, { status: "closed" }))
        const unwatched = yield* watchedThread("quiet-unwatched", (u) => detailFor(u))
        yield* PullRequests.use((pullRequests) => pullRequests.unwatch(unwatched.threadId, unwatched.url))
        yield* sweep
        for (const { threadId } of [merged, closed, unwatched]) expect(alertsFor(threadId)).toStrictEqual([])
      }),
    )
  })
})

describe("PullRequests watch persistence", () => {
  layer(testLayer)((it) => {
    it.effect("watching links first, restarting replaces the generation, stale generations cannot write", () =>
      Effect.gen(function* () {
        const rootPath = join(base, "persistence")
        mkdirSync(rootPath)
        const { threadId } = yield* seedThread({ rootPath })
        const url = "https://github.com/o/persistence/pull/3"
        details.set(url, detailFor(url))

        const pullRequests = yield* PullRequests
        const first = yield* pullRequests.watch(threadId, url, ["checksFailed"])
        const firstWatch = first.watch
        if (firstWatch === null) throw new Error("watch missing after start")
        expect(firstWatch).toMatchObject({ generation: expect.any(String), events: ["checksFailed"], snapshot: null })
        expect(pushes).toContainEqual(expect.objectContaining({ type: "thread.pullRequests", threadId }))

        const restarted = yield* pullRequests.watch(threadId, url)
        expect(restarted.watch?.generation).not.toBe(firstWatch.generation)
        expect(restarted.watch?.events).toStrictEqual(allWatchEventKinds)

        const current = restarted.watch
        if (current === null) throw new Error("watch missing after restart")
        expect(yield* pullRequests.updateWatch(restarted.id, firstWatch.generation, null)).toBe(false)
        expect((yield* pullRequests.find(restarted.id))?.watch?.generation).toBe(current.generation)
        expect(yield* pullRequests.updateWatch(restarted.id, current.generation, { ...current, wakes: 3 })).toBe(true)
        expect((yield* pullRequests.find(restarted.id))?.watch?.wakes).toBe(3)

        yield* pullRequests.unwatch(threadId, url)
        const after = yield* pullRequests.list(threadId)
        expect(after).toHaveLength(1)
        expect(after[0]?.watch).toBeNull()
      }),
    )
  })
})

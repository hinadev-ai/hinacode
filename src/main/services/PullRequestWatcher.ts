import { isDeepStrictEqual } from "node:util"
import { Context, Effect, Layer, Schedule, Semaphore } from "effect"
import { isStopped } from "../../shared/threadLifecycle.ts"
import type { PullRequestLink, PullRequestWatch, Thread } from "../../shared/domain.ts"
import { AgentRunner } from "./AgentRunner.ts"
import { nowIso } from "./clock.ts"
import { SourceControl } from "./SourceControl.ts"
import { watchMessage, watchNews, watchStoppedMessage } from "./pullRequestWatch.ts"
import { PullRequests } from "./PullRequests.ts"
import { Threads } from "./Threads.ts"

const POLL_INTERVAL = "1 minute"
const MAX_WAKES = 25
const MAX_FAILURES = 15

const isPutAway = (thread: Thread) => thread.status === "archived" || thread.settledAt !== null

const waitsOnUser = (thread: Thread) =>
  thread.status === "awaiting_approval" || thread.status === "interrupted" || thread.status === "limited"

export class PullRequestWatcher extends Context.Service<PullRequestWatcher, { readonly sweep: Effect.Effect<void> }>()(
  "hinacode/PullRequestWatcher",
) {}

const make = Effect.gen(function* () {
  const pullRequests = yield* PullRequests
  const sourceControl = yield* SourceControl
  const threads = yield* Threads
  const runner = yield* AgentRunner
  const semaphore = Semaphore.makeUnsafe(1)

  const stillCurrent = (linkId: string, generation: PullRequestWatch["generation"]) =>
    Effect.map(pullRequests.find(linkId), (current) => current?.watch?.generation === generation)

  const canDeliver = (link: PullRequestLink, generation: PullRequestWatch["generation"]) =>
    threads.get(link.threadId).pipe(
      Effect.flatMap((thread) =>
        (thread.status === "idle" || thread.status === "running") && !isStopped(thread) && !isPutAway(thread)
          ? stillCurrent(link.id, generation)
          : Effect.succeed(false),
      ),
      Effect.catchTag("NotFoundError", () => Effect.succeed(false)),
    )

  const record = (link: PullRequestLink, watch: PullRequestWatch, patch: Partial<PullRequestWatch>) => {
    const next = { ...watch, ...patch }
    return isDeepStrictEqual({ ...next, lastPolledAt: watch.lastPolledAt }, watch)
      ? Effect.succeed(false)
      : pullRequests.updateWatch(link.id, watch.generation, next)
  }

  const wake = (link: PullRequestLink, generation: PullRequestWatch["generation"], text: string) =>
    runner
      .steerWhen({
        threadId: link.threadId,
        text,
        attachments: [],
        when: canDeliver(link, generation),
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("pull request watch could not wake the thread", link.threadId, cause).pipe(
            Effect.as(false),
          ),
        ),
      )

  const stopWithWake = (link: PullRequestLink, watch: PullRequestWatch, reason: string) =>
    Effect.gen(function* () {
      const thread = yield* threads.get(link.threadId)
      if (!isPutAway(thread) && !waitsOnUser(thread)) {
        if (yield* stillCurrent(link.id, watch.generation)) {
          yield* wake(link, watch.generation, watchStoppedMessage(link.url, reason))
        }
      }
      const alert = { url: link.url, reason: "unreadable", check: null } as const
      yield* pullRequests.updateWatch(link.id, watch.generation, null, isPutAway(thread) ? undefined : alert)
    })

  const poll = (link: PullRequestLink) =>
    Effect.gen(function* () {
      let watch = link.watch
      if (watch === null) return
      if (isPutAway(yield* threads.get(link.threadId))) {
        yield* pullRequests.updateWatch(link.id, watch.generation, null)
        return
      }
      const now = yield* nowIso
      const read = yield* Effect.result(sourceControl.pullRequestDetail(link.url))

      if (read._tag === "Failure") {
        const failures = watch.failures + 1
        if (failures >= MAX_FAILURES) {
          yield* stopWithWake(
            link,
            watch,
            `The pull request could not be read ${MAX_FAILURES} times in a row (last error: ${read.failure.message}).`,
          )
        } else {
          yield* record(link, watch, { failures, lastPolledAt: now })
        }
        return
      }

      const detail = read.success
      const news = watchNews(watch, detail)
      const { snapshot, events, ci } = news
      const terminal = detail.status === "merged" || detail.status === "closed"
      const thread = yield* threads.get(link.threadId)
      if (isPutAway(thread)) {
        yield* pullRequests.updateWatch(link.id, watch.generation, null)
        return
      }

      if ((waitsOnUser(thread) || isStopped(thread)) && (events.length > 0 || news.forUser !== null)) {
        yield* record(link, watch, { failures: 0, lastPolledAt: now, ...(detail.checks === "passing" && { ci }) })
        return
      }
      if (news.forUser !== null) {
        const told = { ...watch, ci }
        const alert = { url: link.url, reason: "ciLimit", check: news.forUser.name || null } as const
        if (!(yield* pullRequests.updateWatch(link.id, watch.generation, told, alert))) return
        watch = told
      }
      if (events.length === 0) {
        yield* terminal
          ? pullRequests.updateWatch(link.id, watch.generation, null)
          : record(link, watch, { snapshot, ci, failures: 0, lastPolledAt: now })
        return
      }
      if (!(yield* stillCurrent(link.id, watch.generation))) return
      if (news.opened !== null) {
        const opened = { ...watch, ci: news.opened }
        if (!(yield* pullRequests.updateWatch(link.id, watch.generation, opened))) return
        watch = opened
      }

      const wakes = watch.wakes + 1
      const capped = !terminal && wakes >= MAX_WAKES
      const text = capped
        ? `${watchMessage(detail, watch.snapshot, news, { ended: true })}\n\nWatching has ended after ${MAX_WAKES} updates. Call the hinacode \`watch_pull_request\` tool to watch it again.`
        : watchMessage(detail, watch.snapshot, news)
      if (!(yield* wake(link, watch.generation, text))) {
        yield* record(link, watch, { failures: 0, lastPolledAt: now })
        return
      }
      const alert = capped ? ({ url: link.url, reason: "capped", check: null } as const) : undefined
      yield* terminal || capped
        ? pullRequests.updateWatch(link.id, watch.generation, null, alert)
        : record(link, watch, { snapshot, ci, wakes, failures: 0, lastPolledAt: now, lastWokeAt: now })
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("pull request watch poll failed", link.url, cause)))

  const sweep = Semaphore.withPermit(
    semaphore,
    Effect.gen(function* () {
      const links = yield* Effect.filter(yield* pullRequests.watched, (link) => sourceControl.installedFor(link.url))
      yield* Effect.forEach(links, poll, { concurrency: 4, discard: true })
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("pull request watch sweep failed", cause))),
  )

  yield* Effect.schedule(sweep, Schedule.spaced(POLL_INTERVAL)).pipe(Effect.forkScoped)

  return PullRequestWatcher.of({ sweep })
})

export const layer = Layer.effect(PullRequestWatcher, make)

import { homedir } from "node:os"
import { Clock, Duration, Effect, Option, Schema } from "effect"
import { botSlug } from "../../../shared/domain.ts"
import { parseGitHubRepository } from "../../../shared/github.ts"
import type { GitHub } from "../GitHub.ts"
import {
  BotTransportError,
  type Inbound,
  isSignedBy,
  type ListenContext,
  triggerOf,
  signed,
  type Transport,
  withoutTrigger,
} from "./transport.ts"

export type GitHubApi = Pick<GitHub["Service"], "auth" | "run">

export interface GitHubOptions {
  readonly api?: GitHubApi | undefined
  readonly pollSeconds?: number | undefined
}

const SERVICE = "GitHub"
const PAGE = 100
const MAX_EVENT_PAGES = 10
const BASELINE_LOOKBACK = Duration.minutes(10)

const User = Schema.Struct({ login: Schema.String, id: Schema.Number })

const Issue = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  body: Schema.NullishOr(Schema.String),
  html_url: Schema.String,
})

const Comment = Schema.Struct({
  id: Schema.Number,
  body: Schema.NullishOr(Schema.String),
  user: Schema.NullOr(User),
  issue_url: Schema.String,
  updated_at: Schema.String,
})

const IssueEvent = Schema.Struct({
  id: Schema.Number,
  event: Schema.String,
  created_at: Schema.String,
  label: Schema.optional(Schema.Struct({ name: Schema.String })),
  actor: Schema.NullishOr(User),
  issue: Schema.optional(Issue),
})

const EditHistory = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.Struct({
      issueOrPullRequest: Schema.NullOr(
        Schema.Struct({
          title: Schema.String,
          body: Schema.String,
          lastEditedAt: Schema.NullOr(Schema.String),
          timelineItems: Schema.Struct({ nodes: Schema.Array(Schema.Struct({ createdAt: Schema.String })) }),
        }),
      ),
    }),
  }),
})

const editHistoryQuery = `
  query BotIssueEdits($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      issueOrPullRequest(number: $number) {
        ... on Issue {
          title body lastEditedAt
          timelineItems(last: 50, itemTypes: [RENAMED_TITLE_EVENT]) { nodes { ... on RenamedTitleEvent { createdAt } } }
        }
        ... on PullRequest {
          title body lastEditedAt
          timelineItems(last: 50, itemTypes: [RENAMED_TITLE_EVENT]) { nodes { ... on RenamedTitleEvent { createdAt } } }
        }
      }
    }
  }
`

const editedNotice = (label: string, bot: string) =>
  `This issue changed after the ${label} label was added, so ${bot} did not start. Remove the label and add it again to run it on the current text.`

const RepositoryCursor = Schema.Struct({ since: Schema.String, comment: Schema.Number, event: Schema.Number })
type RepositoryCursor = typeof RepositoryCursor.Type

const Cursor = Schema.fromJsonString(Schema.Record(Schema.String, RepositoryCursor))

const ReplyTo = Schema.fromJsonString(Schema.Struct({ repository: Schema.String, number: Schema.Number }))

const issueNumber = (issueUrl: string) => Number(/\/issues\/(\d+)$/.exec(issueUrl)?.[1])

const requestFrom = (
  id: string,
  repository: string,
  issue: typeof Issue.Type,
  sender: typeof User.Type,
  text: string,
): Inbound => ({
  id,
  conversation: `${repository}#${issue.number}`,
  sender: { id: String(sender.id), name: sender.login },
  text,
  replyTo: Schema.encodeSync(ReplyTo)({ repository, number: issue.number }),
  about: `On ${repository}#${issue.number}: ${issue.title} (${issue.html_url})`,
})

const repositoryIn = (path: string) => /^repos\/([^/?]+\/[^/?]+)/.exec(path)?.[1] ?? path.split("?")[0]

const ghReason = (stderr: string) => stderr.trim().split("\n").at(-1)?.replace(/^gh: /, "") || "no answer"

export const normalizeRepositories = (inputs: ReadonlyArray<string>) =>
  Effect.forEach(
    inputs.map((input) => input.trim()).filter((input) => input !== ""),
    (input) => {
      const repository = parseGitHubRepository(input)
      return repository === null
        ? Effect.fail(new BotTransportError({ message: `"${input}" is not a GitHub repository. Use owner/name.` }))
        : Effect.succeed(`${repository.owner}/${repository.name}`)
    },
  ).pipe(Effect.map((repositories) => [...new Set(repositories)]))

export const github = (api: GitHubApi, { pollSeconds = 60 }: Omit<GitHubOptions, "api"> = {}): Transport => {
  const get = <S extends Schema.Top & { readonly DecodingServices: never }>(path: string, schema: S) =>
    api.run(homedir(), ["api", path]).pipe(
      Effect.mapError(
        (error) =>
          new BotTransportError({
            message: `GitHub could not read ${repositoryIn(path)}: ${"stderr" in error ? ghReason(error.stderr) : error.message}`,
          }),
      ),
      Effect.flatMap((stdout) =>
        Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(stdout).pipe(
          Effect.mapError(() => new BotTransportError({ message: `GitHub sent an unexpected response for ${path}.` })),
        ),
      ),
    )

  const pages = <S extends Schema.Top & { readonly DecodingServices: never }>(
    path: string,
    schema: S,
    keepGoing: (page: ReadonlyArray<S["Type"]>) => boolean = () => true,
    maxPages = Infinity,
  ) =>
    Effect.gen(function* () {
      const all: Array<S["Type"]> = []
      for (let page = 1; page <= maxPages; page++) {
        const items = yield* get(`${path}&per_page=${PAGE}&page=${page}`, Schema.Array(schema))
        all.push(...items)
        if (items.length < PAGE || !keepGoing(items)) break
      }
      return all
    })

  const post = (repository: string, number: number, text: string, bot: string) =>
    api
      .run(homedir(), [
        "api",
        "--method",
        "POST",
        `repos/${repository}/issues/${number}/comments`,
        "-f",
        `body=${signed(text, bot)}`,
      ])
      .pipe(Effect.mapError((error) => new BotTransportError({ message: `GitHub: ${error.message}` })))

  const textAtLabel = (repository: string, number: number, labeledAt: string) =>
    Effect.gen(function* () {
      const [owner, name] = repository.split("/")
      const stdout = yield* api
        .run(homedir(), [
          "api",
          "graphql",
          "-f",
          `query=${editHistoryQuery}`,
          "-F",
          `owner=${owner}`,
          "-F",
          `name=${name}`,
          "-F",
          `number=${number}`,
        ])
        .pipe(
          Effect.mapError(
            (error) =>
              new BotTransportError({
                message: `GitHub could not read ${repository}#${number}: ${"stderr" in error ? ghReason(error.stderr) : error.message}`,
              }),
          ),
        )
      const { data } = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(EditHistory))(stdout).pipe(
        Effect.mapError(
          () => new BotTransportError({ message: `GitHub sent an unexpected response for ${repository}#${number}.` }),
        ),
      )
      const issue = data.repository.issueOrPullRequest
      if (issue === null) return undefined
      const edited = [issue.lastEditedAt, ...issue.timelineItems.nodes.map((rename) => rename.createdAt)].some(
        (at) => at !== null && at > labeledAt,
      )
      return edited ? undefined : [issue.title, issue.body].join("\n\n").trim()
    })

  const signedInLogin = api.auth.pipe(
    Effect.mapError((error) => new BotTransportError({ message: `Could not check gh: ${error.message}` })),
    Effect.flatMap((auth) => {
      if (auth.type === "signedIn") return Effect.succeed(auth.login)
      return Effect.fail(
        new BotTransportError({
          message:
            auth.type === "missing"
              ? "The GitHub CLI (gh) is not installed. Install it and run gh auth login."
              : "gh is not signed in. Run gh auth login in a terminal, then connect again.",
        }),
      )
    }),
  )

  const baseline = (repository: string) =>
    Effect.gen(function* () {
      const [latestComment] = yield* get(
        `repos/${repository}/issues/comments?sort=created&direction=desc&per_page=1`,
        Schema.Array(Comment),
      )
      const [latestEvent] = yield* get(`repos/${repository}/issues/events?per_page=1`, Schema.Array(IssueEvent))
      const now = yield* Clock.currentTimeMillis
      const since = new Date(now - Duration.toMillis(BASELINE_LOOKBACK)).toISOString()
      return { since, comment: latestComment?.id ?? 0, event: latestEvent?.id ?? 0 } satisfies RepositoryCursor
    })

  const pollComments = (repository: string, cursor: RepositoryCursor, me: string, context: ListenContext) =>
    Effect.gen(function* () {
      const comments = yield* pages(
        `repos/${repository}/issues/comments?since=${encodeURIComponent(cursor.since)}&sort=updated&direction=asc`,
        Comment,
      )
      const fresh = comments.filter((comment) => comment.id > cursor.comment).toSorted((a, b) => a.id - b.id)
      for (const comment of fresh) {
        const body = comment.body ?? ""
        if (comment.user === null || !triggerOf("bot:", context.bot).test(body)) continue
        if (comment.user.login === me && isSignedBy(body, context.bot)) continue
        const issue = yield* get(`repos/${repository}/issues/${issueNumber(comment.issue_url)}`, Issue)
        yield* context.emit(
          requestFrom(
            `comment:${comment.id}`,
            repository,
            issue,
            comment.user,
            withoutTrigger(body, "bot:", context.bot) || issue.title,
          ),
        )
      }
      return {
        ...cursor,
        since: comments.at(-1)?.updated_at ?? cursor.since,
        comment: Math.max(cursor.comment, ...fresh.map((comment) => comment.id)),
      }
    })

  const pollLabels = (repository: string, cursor: RepositoryCursor, context: ListenContext) =>
    Effect.gen(function* () {
      const label = `bot:${botSlug(context.bot)}`
      const events = yield* pages(
        `repos/${repository}/issues/events?`,
        IssueEvent,
        (page) => page.every((event) => event.id > cursor.event),
        MAX_EVENT_PAGES,
      )
      const fresh = events.filter((event) => event.id > cursor.event).toSorted((a, b) => a.id - b.id)
      for (const event of fresh) {
        if (event.event !== "labeled" || event.label?.name.toLowerCase() !== label) continue
        if (event.actor === null || event.actor === undefined || event.issue === undefined) continue
        const text = yield* textAtLabel(repository, event.issue.number, event.created_at)
        if (text === undefined) {
          yield* post(repository, event.issue.number, editedNotice(label, context.bot), context.bot)
          continue
        }
        yield* context.emit(requestFrom(`event:${event.id}`, repository, event.issue, event.actor, text))
      }
      return { ...cursor, event: Math.max(cursor.event, ...fresh.map((event) => event.id)) }
    })

  return {
    service: SERVICE,
    replyLimit: 60_000,
    verify: (_credentials, request) =>
      Effect.gen(function* () {
        if (request.kind !== "github") return yield* new BotTransportError({ message: "This is not a GitHub request." })
        yield* signedInLogin
        const me = yield* get("user", User)
        const repositories = yield* normalizeRepositories(request.repositories)
        if (repositories.length === 0) {
          return yield* new BotTransportError({ message: "Add at least one repository, as owner/name." })
        }
        yield* Effect.forEach(repositories, (repository) =>
          get(`repos/${repository}`, Schema.Struct({ full_name: Schema.String })).pipe(
            Effect.mapError(
              () =>
                new BotTransportError({
                  message: `Cannot read ${repository} on GitHub. Check the name, and that gh is signed in to an account that can see it.`,
                }),
            ),
          ),
        )
        return { config: { kind: "github" as const, repositories }, owner: { id: String(me.id), name: me.login } }
      }),
    listen: (config, _credentials, context) =>
      Effect.gen(function* () {
        if (config.kind !== "github") return
        const me = yield* signedInLogin
        const stored = Option.getOrElse(Schema.decodeUnknownOption(Cursor)(yield* context.cursor), () => ({}))
        const cursors: Record<string, RepositoryCursor> = { ...stored }
        while (true) {
          for (const repository of config.repositories) {
            const start = cursors[repository] ?? (yield* baseline(repository))
            const afterComments = yield* pollComments(repository, start, me, context)
            cursors[repository] = yield* pollLabels(repository, afterComments, context)
            yield* context.saveCursor(Schema.encodeSync(Cursor)(cursors))
          }
          yield* context.healthy
          yield* Effect.sleep(Duration.seconds(pollSeconds))
        }
      }),
    reply: (_credentials, replyTo, text, bot) =>
      Effect.gen(function* () {
        const target = yield* Schema.decodeUnknownEffect(ReplyTo)(replyTo).pipe(
          Effect.mapError(() => new BotTransportError({ message: "The GitHub reply target is unreadable." })),
        )
        yield* post(target.repository, target.number, text, bot)
      }),
  }
}

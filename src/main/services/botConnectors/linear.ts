import { botSlug } from "../../../shared/domain.ts"
import { Duration, Effect, Option, Schema } from "effect"
import { nowIso } from "../clock.ts"
import type { PersistenceError } from "../errors.ts"
import { linearRequest, type LinearRequestError } from "../Linear.ts"
import {
  BotTransportError,
  type Inbound,
  isSignedBy,
  triggerOf,
  signed,
  type Transport,
  withoutTrigger,
} from "./transport.ts"

export interface LinearGraphQL {
  readonly rawRequest: (query: string, variables?: Record<string, unknown>) => Promise<{ readonly data?: unknown }>
}

export interface LinearOptions {
  readonly client?: Effect.Effect<Option.Option<LinearGraphQL>, LinearRequestError | PersistenceError> | undefined
  readonly pollSeconds?: number | undefined
}

const SERVICE = "Linear"
const PAGE = 50

const NO_KEY = "Linear has no API key on this machine. Add the Linear API key in Settings > Integrations."

const viewerQuery = `query BotViewer { viewer { id name displayName } }`

const commentsQuery = `
  query BotComments($filter: CommentFilter, $first: Int!, $after: String) {
    comments(first: $first, after: $after, filter: $filter) {
      nodes { id body createdAt user { id name displayName } issue { id identifier title url description } }
      pageInfo { hasNextPage endCursor }
    }
  }
`

const issuesQuery = `
  query BotIssues($filter: IssueFilter, $first: Int!, $after: String) {
    issues(first: $first, after: $after, filter: $filter) {
      nodes {
        id identifier title url description
        history(first: 50) {
          nodes { id createdAt actor { id name displayName } addedLabels { name } updatedDescription toTitle }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`

const commentMutation = `
  mutation BotComment($input: CommentCreateInput!) { commentCreate(input: $input) { success } }
`

const User = Schema.Struct({ id: Schema.String, name: Schema.String, displayName: Schema.String })
type User = typeof User.Type

const Issue = Schema.Struct({
  id: Schema.String,
  identifier: Schema.String,
  title: Schema.String,
  url: Schema.String,
  description: Schema.NullishOr(Schema.String),
})
type Issue = typeof Issue.Type

const Viewer = Schema.Struct({ viewer: User })

const PageInfo = Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: Schema.NullishOr(Schema.String) })

const Comments = Schema.Struct({
  comments: Schema.Struct({
    pageInfo: PageInfo,
    nodes: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        body: Schema.String,
        createdAt: Schema.String,
        user: Schema.NullishOr(User),
        issue: Schema.NullishOr(Issue),
      }),
    ),
  }),
})

const Issues = Schema.Struct({
  issues: Schema.Struct({
    pageInfo: PageInfo,
    nodes: Schema.Array(
      Schema.Struct({
        ...Issue.fields,
        history: Schema.Struct({
          nodes: Schema.Array(
            Schema.Struct({
              id: Schema.String,
              createdAt: Schema.String,
              actor: Schema.NullishOr(User),
              addedLabels: Schema.NullishOr(Schema.Array(Schema.Struct({ name: Schema.String }))),
              updatedDescription: Schema.NullishOr(Schema.Boolean),
              toTitle: Schema.NullishOr(Schema.String),
            }),
          ),
        }),
      }),
    ),
  }),
})

const drain = <A>(
  page: (
    after: string | null,
  ) => Effect.Effect<{ readonly nodes: ReadonlyArray<A>; readonly pageInfo: typeof PageInfo.Type }, BotTransportError>,
) =>
  Effect.gen(function* () {
    const all: Array<A> = []
    let after: string | null = null
    while (true) {
      const { nodes, pageInfo }: { readonly nodes: ReadonlyArray<A>; readonly pageInfo: typeof PageInfo.Type } =
        yield* page(after)
      all.push(...nodes)
      if (!pageInfo.hasNextPage || pageInfo.endCursor == null) return all
      after = pageInfo.endCursor
    }
  })

const editedNotice = (label: string, bot: string) =>
  `This issue changed after the ${label} label was added, so ${bot} did not start. Remove the label and add it again to run it on the current text.`

const Cursor = Schema.fromJsonString(Schema.Struct({ since: Schema.String }))

const ReplyTo = Schema.fromJsonString(Schema.Struct({ issueId: Schema.String }))

const requestFrom = (id: string, issue: Issue, sender: User, text: string): Inbound => ({
  id,
  conversation: issue.id,
  sender: { id: sender.id, name: sender.displayName || sender.name },
  text,
  replyTo: Schema.encodeSync(ReplyTo)({ issueId: issue.id }),
  about: `On ${issue.identifier}: ${issue.title} (${issue.url})`,
})

export const normalizeTeamKeys = (keys: ReadonlyArray<string>) => [
  ...new Set(keys.map((key) => key.trim().toUpperCase()).filter((key) => key !== "")),
]

export const linear = (
  client: NonNullable<LinearOptions["client"]>,
  { pollSeconds = 60 }: Omit<LinearOptions, "client"> = {},
): Transport => {
  const request = <S extends Schema.Top & { readonly DecodingServices: never }>(
    query: string,
    variables: Record<string, unknown>,
    schema: S,
  ) =>
    Effect.gen(function* () {
      const graphql = yield* client.pipe(
        Effect.mapError((error) => new BotTransportError({ message: error.message })),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(new BotTransportError({ message: NO_KEY })),
            onSome: Effect.succeed,
          }),
        ),
      )
      const { data } = yield* linearRequest(() => graphql.rawRequest(query, variables)).pipe(
        Effect.mapError((error) => new BotTransportError({ message: error.message })),
      )
      return yield* Schema.decodeUnknownEffect(schema)(data).pipe(
        Effect.mapError(() => new BotTransportError({ message: "Linear sent an unexpected response." })),
      )
    })

  const viewer = request(viewerQuery, {}, Viewer).pipe(Effect.map(({ viewer }) => viewer))

  const postComment = (issueId: string, text: string, bot: string) =>
    request(commentMutation, { input: { issueId, body: signed(text, bot) } }, Schema.Unknown)

  const teamFilter = (teamKeys: ReadonlyArray<string>) =>
    teamKeys.length === 0 ? {} : { team: { key: { in: teamKeys } } }
  const issueTeamFilter = (teamKeys: ReadonlyArray<string>) =>
    teamKeys.length === 0 ? {} : { issue: teamFilter(teamKeys) }

  return {
    service: SERVICE,
    replyLimit: 60_000,
    verify: (_credentials, input) =>
      Effect.gen(function* () {
        if (input.kind !== "linear") return yield* new BotTransportError({ message: "This is not a Linear request." })
        const me = yield* viewer
        return {
          config: { kind: "linear" as const, teamKeys: normalizeTeamKeys(input.teamKeys) },
          owner: { id: me.id, name: me.displayName || me.name },
        }
      }),
    listen: (config, _credentials, context) =>
      Effect.gen(function* () {
        if (config.kind !== "linear") return
        const me = yield* viewer
        let since =
          Option.getOrUndefined(Schema.decodeUnknownOption(Cursor)(yield* context.cursor))?.since ?? (yield* nowIso)
        while (true) {
          const label = `bot:${botSlug(context.bot)}`
          const comments = yield* drain((after) =>
            request(
              commentsQuery,
              {
                first: PAGE,
                after,
                filter: {
                  createdAt: { gt: since },
                  body: { containsIgnoreCase: `@${botSlug(context.bot)}` },
                  ...issueTeamFilter(config.teamKeys),
                },
              },
              Comments,
            ).pipe(Effect.map((page) => page.comments)),
          )
          const issues = yield* drain((after) =>
            request(
              issuesQuery,
              {
                first: PAGE,
                after,
                filter: {
                  updatedAt: { gt: since },
                  labels: { some: { name: { eqIgnoreCase: label } } },
                  ...teamFilter(config.teamKeys),
                },
              },
              Issues,
            ).pipe(Effect.map((page) => page.issues)),
          )
          const mentions = comments.flatMap((comment) => {
            if (comment.issue === null || comment.issue === undefined) return []
            if (comment.user === null || comment.user === undefined) return []
            if (!triggerOf("@", context.bot).test(comment.body)) return []
            if (comment.user.id === me.id && isSignedBy(comment.body, context.bot)) return []
            const text = withoutTrigger(comment.body, "@", context.bot) || comment.issue.title
            return [
              {
                at: comment.createdAt,
                inbound: requestFrom(`comment:${comment.id}`, comment.issue, comment.user, text),
              },
            ]
          })
          const labels = issues.flatMap(({ history, ...issue }) =>
            history.nodes.flatMap((entry) => {
              if (entry.createdAt <= since || entry.actor === null || entry.actor === undefined) return []
              if (!(entry.addedLabels ?? []).some((added) => added.name.toLowerCase() === label)) return []
              const edited = history.nodes.some(
                (later) =>
                  later.createdAt > entry.createdAt && (later.updatedDescription === true || later.toTitle != null),
              )
              const text = [issue.title, issue.description ?? ""].join("\n\n").trim()
              return [
                {
                  at: entry.createdAt,
                  edited,
                  inbound: requestFrom(`history:${entry.id}`, issue, entry.actor, text),
                },
              ]
            }),
          )
          const seen = [...comments.map((comment) => comment.createdAt), ...labels.map((trigger) => trigger.at)]
          const triggers = [...mentions.map((mention) => ({ ...mention, edited: false })), ...labels]
          for (const trigger of triggers.toSorted((a, b) => a.at.localeCompare(b.at))) {
            if (trigger.edited) {
              yield* postComment(trigger.inbound.conversation, editedNotice(label, context.bot), context.bot)
              continue
            }
            yield* context.emit(trigger.inbound)
          }
          since = seen.reduce((max, at) => (at > max ? at : max), since)
          yield* context.saveCursor(Schema.encodeSync(Cursor)({ since }))
          yield* context.healthy
          yield* Effect.sleep(Duration.seconds(pollSeconds))
        }
      }),
    reply: (_credentials, replyTo, text, bot) =>
      Effect.gen(function* () {
        const target = yield* Schema.decodeUnknownEffect(ReplyTo)(replyTo).pipe(
          Effect.mapError(() => new BotTransportError({ message: "The Linear reply target is unreadable." })),
        )
        yield* postComment(target.issueId, text, bot)
      }),
  }
}

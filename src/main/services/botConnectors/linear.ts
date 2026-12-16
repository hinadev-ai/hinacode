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

const pollQuery = `
  query BotPoll($comments: CommentFilter, $issues: IssueFilter, $first: Int!) {
    comments(first: $first, filter: $comments) {
      nodes { id body createdAt user { id name displayName } issue { id identifier title url description } }
    }
    issues(first: $first, filter: $issues) {
      nodes {
        id identifier title url description
        history(first: 25) { nodes { id createdAt actor { id name displayName } addedLabels { name } } }
      }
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

const Poll = Schema.Struct({
  comments: Schema.Struct({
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
  issues: Schema.Struct({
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
            }),
          ),
        }),
      }),
    ),
  }),
})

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
          const polled = yield* request(
            pollQuery,
            {
              first: PAGE,
              comments: {
                createdAt: { gt: since },
                body: { containsIgnoreCase: `@${botSlug(context.bot)}` },
                ...issueTeamFilter(config.teamKeys),
              },
              issues: {
                updatedAt: { gt: since },
                labels: { some: { name: { eqIgnoreCase: label } } },
                ...teamFilter(config.teamKeys),
              },
            },
            Poll,
          )
          const mentions = polled.comments.nodes.flatMap((comment) => {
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
          const labels = polled.issues.nodes.flatMap(({ history, ...issue }) =>
            history.nodes.flatMap((entry) => {
              if (entry.createdAt <= since || entry.actor === null || entry.actor === undefined) return []
              if (!(entry.addedLabels ?? []).some((added) => added.name.toLowerCase() === label)) return []
              const text = [issue.title, issue.description ?? ""].join("\n\n").trim()
              return [{ at: entry.createdAt, inbound: requestFrom(`history:${entry.id}`, issue, entry.actor, text) }]
            }),
          )
          const seen = [
            ...polled.comments.nodes.map((comment) => comment.createdAt),
            ...labels.map((trigger) => trigger.at),
          ]
          for (const trigger of [...mentions, ...labels].toSorted((a, b) => a.at.localeCompare(b.at))) {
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
        yield* request(commentMutation, { input: { issueId: target.issueId, body: signed(text, bot) } }, Schema.Unknown)
      }),
  }
}

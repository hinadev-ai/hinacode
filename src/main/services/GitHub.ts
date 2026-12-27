import { homedir } from "node:os"
import { isDeepStrictEqual } from "node:util"
import { dirname } from "node:path"
import { parsePatch } from "@pulls.review/core/patch-parser"
import {
  type Array as Arr,
  Cache,
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Request,
  RequestResolver,
  Schema,
  Semaphore,
  Struct,
} from "effect"
import { ChildProcessSpawner } from "effect/process"
import type {
  CheckRun,
  CheckRunStatus,
  ChecksStatus,
  CloneProgress,
  GitHubAuth,
  GitHubRateLimit,
  Issue,
  Mergeable,
  MergeMethod,
  PullRequest,
  PullRequestCandidates,
  PullRequestDetail,
  PullRequestEdit,
  PullRequestEditField,
  PullRequestFile,
  PullRequestReviewer,
  PullRequestStatus,
  ReviewLineComment,
  ReviewSubmission,
  ReviewVerdict,
  ReviewerState,
  ViewerReview,
  ReviewStatus,
  PullRequestCommit,
  PullRequestListItem,
  PullRequestMatch,
  PullRequestTimeline,
} from "../../shared/domain.ts"
import {
  DiffSide,
  PullRequestComment,
  PullRequestLabel,
  PullRequestReviewer as Reviewer,
  ReviewThread,
} from "../../shared/domain.ts"
import {
  type GitHubRepository,
  parseGitHubIssueUrl,
  parseGitHubPullRequestUrl,
  parseGitHubRepository,
  PULL_REQUEST_REFRESH,
  type RepositoryVisibility,
} from "../../shared/github.ts"
import { Events } from "./Events.ts"
import {
  CommandError,
  COMMAND_NOT_FOUND_EXIT_CODE,
  LONG_TIMEOUT,
  makeExec,
  REMOTE_GIT_ARGS,
  REMOTE_GIT_ENV,
  type RunOptions,
} from "./Git.ts"
import { findBinary } from "../agents/binary.ts"

export class GitHubCliMissingError extends Schema.TaggedError<GitHubCliMissingError>()("GitHubCliMissingError", {}) {
  override get message(): string {
    return "The GitHub CLI (gh) is not installed. Install it from https://cli.github.com and sign in with gh auth login."
  }
}

export class GitHubSignedOutError extends Schema.TaggedError<GitHubSignedOutError>()("GitHubSignedOutError", {}) {
  override get message(): string {
    return "gh is not signed in. Run gh auth login in a terminal."
  }
}

export class GitHubRateLimitedError extends Schema.TaggedError<GitHubRateLimitedError>()("GitHubRateLimitedError", {
  resetsAt: Schema.Number,
}) {
  override get message(): string {
    return `GitHub's API rate limit is used up. HinaCode asks again after ${new Date(this.resetsAt).toISOString()}.`
  }
}

export class GitHubApiError extends Schema.TaggedError<GitHubApiError>()("GitHubApiError", { detail: Schema.String }) {
  override get message(): string {
    return this.detail
  }
}

type GhError = GitHubCliMissingError | GitHubSignedOutError | GitHubRateLimitedError | CommandError

export type GitHubError = GhError | GitHubApiError

export class PullRequestUrlInvalidError extends Schema.TaggedError<PullRequestUrlInvalidError>()(
  "PullRequestUrlInvalidError",
  { url: Schema.String },
) {
  override get message(): string {
    return `${this.url} is not a GitHub pull request URL (https://github.com/<owner>/<repo>/pull/<number>) or a GitLab merge request URL (https://<host>/<project>/-/merge_requests/<iid>)`
  }
}

export class IssueUrlInvalidError extends Schema.TaggedError<IssueUrlInvalidError>()("IssueUrlInvalidError", {
  url: Schema.String,
}) {
  override get message(): string {
    return `${this.url} is not a GitHub issue URL (https://github.com/<owner>/<repo>/issues/<number>)`
  }
}

// FIXME: GitHub's diff line limit counts context lines, so a diff can pass `diffTooLarge` and still hit it
export class PullRequestDiffTooLargeError extends Schema.TaggedError<PullRequestDiffTooLargeError>()(
  "PullRequestDiffTooLargeError",
  {},
) {
  override get message(): string {
    return "GitHub does not serve diffs over 20,000 lines or 300 files."
  }
}

const CLONE_PROGRESS_LINE = /^(?:remote: )?(\S[^:]*):\s+(\d{1,3})%/

export const parseCloneProgress = (chunk: string): CloneProgress | undefined => {
  const lines = chunk.split(/[\r\n]/).toReversed()
  for (const line of lines) {
    const match = CLONE_PROGRESS_LINE.exec(line.trim())
    if (match?.[1] && match[2]) return { phase: match[1], percent: Number(match[2]) }
  }
  return undefined
}

export const requireGitHubPullRequestUrl = (raw: string): Effect.Effect<string, PullRequestUrlInvalidError> => {
  const url = parseGitHubPullRequestUrl(raw.trim())
  return url === undefined ? Effect.fail(new PullRequestUrlInvalidError({ url: raw })) : Effect.succeed(url)
}

const EDIT_FLAGS = {
  labels: { add: "--add-label", remove: "--remove-label" },
  assignees: { add: "--add-assignee", remove: "--remove-assignee" },
  reviewers: { add: "--add-reviewer", remove: "--remove-reviewer" },
} satisfies Record<PullRequestEditField, { add: string; remove: string }>

const csvField = (value: string) => `"${value.replaceAll('"', '""')}"`

const editPullRequestArgs = (url: string, { field, add, remove }: PullRequestEdit) => [
  "pr",
  "edit",
  url,
  ...add.map((value) => `${EDIT_FLAGS[field].add}=${csvField(value)}`),
  ...remove.map((value) => `${EDIT_FLAGS[field].remove}=${csvField(value)}`),
]

const graphQLArgs = (query: string, variables: Record<string, string | number | undefined>) => [
  "api",
  "graphql",
  "-f",
  `query=${query}`,
  ...Object.entries(variables).flatMap(([name, value]) => {
    if (value === undefined) return []
    return typeof value === "number" ? ["-F", `${name}=${value}`] : ["-f", `${name}=${value}`]
  }),
]

const ADD_REVIEW_THREAD = `mutation($pullRequest: ID!, $path: String!, $body: String!, $line: Int!, $side: DiffSide!, $startLine: Int, $startSide: DiffSide) {
  addPullRequestReviewThread(input: { pullRequestId: $pullRequest, path: $path, body: $body, line: $line, side: $side, startLine: $startLine, startSide: $startSide }) { thread { id } }
}`

const ADD_REVIEW = `mutation($pullRequest: ID!, $event: PullRequestReviewEvent!, $body: String, $commit: GitObjectID) {
  addPullRequestReview(input: { pullRequestId: $pullRequest, event: $event, body: $body, commitOID: $commit }) { pullRequestReview { id } }
}`

const SUBMIT_REVIEW = `mutation($review: ID!, $event: PullRequestReviewEvent!, $body: String) {
  submitPullRequestReview(input: { pullRequestReviewId: $review, event: $event, body: $body }) { pullRequestReview { id } }
}`

const DISCARD_REVIEW = `mutation($review: ID!) {
  deletePullRequestReview(input: { pullRequestReviewId: $review }) { pullRequestReview { id } }
}`

const REPLY_TO_THREAD = `mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { id } }
}`

const RESOLVE_THREAD = `mutation($thread: ID!) { resolveReviewThread(input: { threadId: $thread }) { thread { id } } }`

const UNRESOLVE_THREAD = `mutation($thread: ID!) { unresolveReviewThread(input: { threadId: $thread }) { thread { id } } }`

const DELETE_REVIEW_COMMENT = `mutation($comment: ID!) {
  deletePullRequestReviewComment(input: { id: $comment }) { pullRequestReview { id } }
}`

const REVIEW_EVENT = {
  comment: "COMMENT",
  approve: "APPROVE",
  requestChanges: "REQUEST_CHANGES",
} satisfies Record<ReviewVerdict, string>

const addReviewThreadArgs = (pullRequest: string, { body, path, side, startLine, endLine }: ReviewLineComment) =>
  graphQLArgs(ADD_REVIEW_THREAD, {
    pullRequest,
    path,
    body,
    line: endLine,
    side,
    ...(startLine === endLine ? {} : { startLine, startSide: side }),
  })

const submitReviewArgs = (
  { id, pendingReviewId }: Pick<PullRequestDetailFields, "id" | "pendingReviewId">,
  { verdict, body }: ReviewSubmission,
  newReviewHead: string | undefined,
) =>
  pendingReviewId === null
    ? graphQLArgs(ADD_REVIEW, { pullRequest: id, event: REVIEW_EVENT[verdict], body, commit: newReviewHead })
    : graphQLArgs(SUBMIT_REVIEW, { review: pendingReviewId, event: REVIEW_EVENT[verdict], body })

const AuthStatusJson = Schema.fromJsonString(
  Schema.Struct({
    hosts: Schema.Record(
      Schema.String,
      Schema.Array(
        Schema.Struct({ state: Schema.String, active: Schema.Boolean, host: Schema.String, login: Schema.String }),
      ),
    ),
  }),
)

export const parseAuthStatus = (json: typeof AuthStatusJson.Type): GitHubAuth => {
  const accounts = Object.values(json.hosts)
    .flat()
    .filter((account) => account.state === "success")
  const account = accounts.find((candidate) => candidate.active) ?? accounts[0]
  return account ? { type: "signedIn", host: account.host, login: account.login } : { type: "signedOut" }
}

const RollupEntry = Schema.Struct({
  status: Schema.optionalKey(Schema.String),
  conclusion: Schema.optionalKey(Schema.String),
  state: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  workflowName: Schema.optionalKey(Schema.String),
  detailsUrl: Schema.optionalKey(Schema.String),
  context: Schema.optionalKey(Schema.String),
  targetUrl: Schema.optionalKey(Schema.String),
})
type RollupEntry = typeof RollupEntry.Type

const PULL_REQUEST_FIELDS =
  "url,number,title,state,isDraft,reviewDecision,statusCheckRollup,mergeable,author,headRefName,baseRefName,additions,deletions,mergedAt"

const PullRequestFields = Schema.Struct({
  url: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  state: Schema.Literals(["OPEN", "CLOSED", "MERGED"]),
  isDraft: Schema.Boolean,
  reviewDecision: Schema.String,
  statusCheckRollup: Schema.Array(RollupEntry),
  mergeable: Schema.String,
  author: Schema.Struct({ login: Schema.String }),
  headRefName: Schema.String,
  baseRefName: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  mergedAt: Schema.optional(Schema.NullOr(Schema.String)),
  viewerReview: Schema.optional(Schema.NullOr(Schema.Literals(["requested", "approved", "changesRequested"]))),
})
const PullRequestJson = Schema.fromJsonString(PullRequestFields)

const PullRequestDetailFields = Schema.Struct({
  ...PullRequestFields.fields,
  id: Schema.String,
  pendingReviewId: Schema.NullOr(Schema.String),
  reviewThreads: Schema.Array(ReviewThread),
  body: Schema.String,
  headRefOid: Schema.String,
  createdAt: Schema.String,
  changedFiles: Schema.Number,
  comments: Schema.Array(PullRequestComment),
  labels: Schema.Array(PullRequestLabel),
  assignees: Schema.Array(Schema.String),
  reviewers: Schema.Array(Reviewer),
  autoMerge: Schema.Boolean,
})
type PullRequestDetailFields = typeof PullRequestDetailFields.Type

// FIXME: `gh pr view` hides GitHub's rate limit headers, so this asks `gh api graphql` instead
const PULL_REQUEST_FRAGMENTS = `fragment PullRequestFields on PullRequest {
  id url number title state isDraft reviewDecision mergeable
  viewerLatestReviewRequest { asCodeOwner }
  author { login }
  headRefName baseRefName headRefOid createdAt additions deletions changedFiles body mergedAt
  autoMergeRequest { enabledAt }
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
    ... on CheckRun { __typename name status conclusion detailsUrl checkSuite { workflowRun { workflow { name } } } }
    ... on StatusContext { __typename context state targetUrl }
  } } } } } }
  comments(last: 50) { nodes { ...Comment url } }
  reviews(last: 50) { nodes { ...Comment url } }
  pendingReviews: reviews(states: PENDING, first: 1) { nodes { id } }
  reviewThreads(last: 50) { nodes {
    id isResolved diffSide path line viewerCanReply viewerCanResolve viewerCanUnresolve
    comments(first: 20) { nodes { ...Comment url path line state } }
  } }
  labels(first: 50) { nodes { name color } }
  assignees(first: 50) { nodes { login } }
  reviewRequests(first: 50) { nodes { requestedReviewer { ... on Actor { login } ... on Team { combinedSlug } } } }
  latestOpinionatedReviews(first: 50) { nodes { state viewerDidAuthor author { login } } }
  latestReviews(first: 50) { nodes { state author { login } } }
}

fragment Comment on Comment {
  id body createdAt viewerDidAuthor author { __typename login }
}`

const pullRequestsQuery = (count: number) => {
  const aliases = Array.from({ length: count }, (_, index) => index)
  const variables = aliases.map((index) => `$owner${index}: String!, $name${index}: String!, $number${index}: Int!`)
  const reads = aliases.map(
    (index) =>
      `  pr${index}: repository(owner: $owner${index}, name: $name${index}) { pullRequest(number: $number${index}) { ...PullRequestFields } }`,
  )
  return `query PullRequests(${variables.join(", ")}) {\n${reads.join("\n")}\n}\n\n${PULL_REQUEST_FRAGMENTS}`
}

const GraphQLCheck = Schema.Union([
  Schema.Struct({
    __typename: Schema.Literal("CheckRun"),
    name: Schema.String,
    status: Schema.String,
    conclusion: Schema.NullOr(Schema.String),
    detailsUrl: Schema.NullOr(Schema.String),
    checkSuite: Schema.NullOr(
      Schema.Struct({
        workflowRun: Schema.NullOr(Schema.Struct({ workflow: Schema.Struct({ name: Schema.String }) })),
      }),
    ),
  }),
  Schema.Struct({
    __typename: Schema.Literal("StatusContext"),
    context: Schema.String,
    state: Schema.String,
    targetUrl: Schema.NullOr(Schema.String),
  }),
])

const GraphQLAuthor = Schema.NullOr(Schema.Struct({ login: Schema.String }))

const GraphQLComment = Schema.Struct({
  id: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
  url: Schema.String,
  viewerDidAuthor: Schema.Boolean,
  author: Schema.NullOr(Schema.Struct({ __typename: Schema.String, login: Schema.String })),
})

const GraphQLReviewComment = Schema.Struct({
  ...GraphQLComment.fields,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
  state: Schema.String,
})

const GraphQLReviews = Schema.Struct({
  nodes: Schema.Array(Schema.Struct({ state: Schema.String, author: GraphQLAuthor })),
})

const GraphQLOpinionatedReviews = Schema.Struct({
  nodes: Schema.Array(Schema.Struct({ state: Schema.String, viewerDidAuthor: Schema.Boolean, author: GraphQLAuthor })),
})

const GraphQLPullRequest = Schema.Struct({
  ...PullRequestDetailFields.mapFields(
    Struct.omit([
      "reviewDecision",
      "author",
      "statusCheckRollup",
      "comments",
      "labels",
      "assignees",
      "reviewers",
      "pendingReviewId",
      "reviewThreads",
      "viewerReview",
      "autoMerge",
    ]),
  ).fields,
  autoMergeRequest: Schema.NullOr(Schema.Struct({ enabledAt: Schema.NullOr(Schema.String) })),
  labels: Schema.Struct({ nodes: Schema.Array(PullRequestLabel) }),
  assignees: Schema.Struct({ nodes: Schema.Array(Schema.Struct({ login: Schema.String })) }),
  reviewRequests: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({
        requestedReviewer: Schema.NullOr(
          Schema.Struct({ login: Schema.optionalKey(Schema.String), combinedSlug: Schema.optionalKey(Schema.String) }),
        ),
      }),
    ),
  }),
  latestOpinionatedReviews: GraphQLOpinionatedReviews,
  latestReviews: GraphQLReviews,
  reviewDecision: Schema.NullOr(Schema.String),
  viewerLatestReviewRequest: Schema.NullOr(Schema.Struct({ asCodeOwner: Schema.Boolean })),
  author: GraphQLAuthor,
  comments: Schema.Struct({ nodes: Schema.Array(GraphQLComment) }),
  reviews: Schema.Struct({ nodes: Schema.Array(GraphQLComment) }),
  pendingReviews: Schema.Struct({ nodes: Schema.Array(Schema.Struct({ id: Schema.String })) }),
  reviewThreads: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        isResolved: Schema.Boolean,
        diffSide: DiffSide,
        path: Schema.String,
        line: Schema.NullOr(Schema.Number),
        viewerCanReply: Schema.Boolean,
        viewerCanResolve: Schema.Boolean,
        viewerCanUnresolve: Schema.Boolean,
        comments: Schema.Struct({ nodes: Schema.Array(GraphQLReviewComment) }),
      }),
    ),
  }),
  commits: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({
        commit: Schema.Struct({
          statusCheckRollup: Schema.NullOr(
            Schema.Struct({ contexts: Schema.Struct({ nodes: Schema.Array(GraphQLCheck) }) }),
          ),
        }),
      }),
    ),
  }),
})

const decodePullRequestsResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.NullOr(
        Schema.Record(Schema.String, Schema.NullOr(Schema.Struct({ pullRequest: Schema.NullOr(Schema.Unknown) }))),
      ),
    }),
  ),
)
const decodeGraphQLPullRequest = Schema.decodeUnknownEffect(GraphQLPullRequest)

const ISSUE_QUERY = `query Issue($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) { url number title state stateReason author { login } } }
}`

const GraphQLIssue = Schema.Struct({
  url: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  state: Schema.Literals(["OPEN", "CLOSED"]),
  stateReason: Schema.NullOr(Schema.String),
  author: GraphQLAuthor,
})

const decodeIssueResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.NullOr(
        Schema.Struct({ repository: Schema.NullOr(Schema.Struct({ issue: Schema.NullOr(GraphQLIssue) })) }),
      ),
    }),
  ),
)

const NOT_PLANNED_REASONS = new Set(["NOT_PLANNED", "DUPLICATE"])

const toIssue = ({ url, number, title, state, stateReason, author }: typeof GraphQLIssue.Type): Issue => ({
  url,
  number,
  title,
  status: state === "OPEN" ? "open" : NOT_PLANNED_REASONS.has(stateReason ?? "") ? "notPlanned" : "completed",
  author: author?.login ?? "ghost",
})

const ISSUE_TTL = "5 minutes"

class PullRequestRead extends Request.Class<
  { readonly url: string },
  PullRequestDetailFields,
  GitHubError | Schema.SchemaError
> {}

const PULL_REQUESTS_PER_QUERY = 10
const BATCH_WINDOW_MS = 20

const toRollupEntry = (check: typeof GraphQLCheck.Type): RollupEntry => {
  if (check.__typename === "StatusContext") {
    return { context: check.context, state: check.state, ...(check.targetUrl ? { targetUrl: check.targetUrl } : {}) }
  }
  const workflowName = check.checkSuite?.workflowRun?.workflow.name
  return {
    name: check.name,
    status: check.status,
    ...(check.conclusion ? { conclusion: check.conclusion } : {}),
    ...(workflowName ? { workflowName } : {}),
    ...(check.detailsUrl ? { detailsUrl: check.detailsUrl } : {}),
  }
}

const toComment = (
  { id, body, createdAt, url, author, viewerDidAuthor }: typeof GraphQLComment.Type,
  location: PullRequestComment["location"] = null,
  pending = false,
): PullRequestComment => ({
  id,
  author: author?.login ?? "ghost",
  authorKind: viewerDidAuthor ? "you" : author?.__typename === "Bot" ? "bot" : "human",
  body,
  createdAt,
  url,
  location,
  pending,
})

type GraphQLReviewThread = (typeof GraphQLPullRequest.Type)["reviewThreads"]["nodes"][number]

const toReviewThread = (thread: GraphQLReviewThread): ReviewThread => ({
  id: thread.id,
  path: thread.path,
  line: thread.line,
  side: thread.diffSide,
  resolved: thread.isResolved,
  canReply: thread.viewerCanReply,
  canToggleResolved: thread.isResolved ? thread.viewerCanUnresolve : thread.viewerCanResolve,
  comments: thread.comments.nodes.map((comment) =>
    toComment(comment, { path: comment.path, line: comment.line, side: thread.diffSide }, comment.state === "PENDING"),
  ),
})

const toComments = (
  { comments, reviews }: Pick<typeof GraphQLPullRequest.Type, "comments" | "reviews">,
  reviewThreads: ReadonlyArray<ReviewThread>,
) =>
  [
    ...comments.nodes.map((comment) => toComment(comment)),
    ...reviews.nodes.filter((review) => review.body.trim() !== "").map((review) => toComment(review)),
    ...reviewThreads.filter((thread) => !thread.resolved).flatMap((thread) => thread.comments),
  ].toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))

const REVIEWER_STATE: Partial<Record<string, ReviewerState>> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changesRequested",
  COMMENTED: "commented",
}

const toReviewers = (
  {
    reviewRequests,
    latestOpinionatedReviews,
    latestReviews,
  }: Pick<typeof GraphQLPullRequest.Type, "reviewRequests" | "latestOpinionatedReviews" | "latestReviews">,
  author: string,
): ReadonlyArray<PullRequestReviewer> => {
  const requested = new Set(
    reviewRequests.nodes.flatMap(({ requestedReviewer }) => {
      const login = requestedReviewer?.login ?? requestedReviewer?.combinedSlug
      return login === undefined ? [] : [login]
    }),
  )
  const reviewed = new Map<string, ReviewerState>()
  for (const { state, author: reviewer } of [...latestOpinionatedReviews.nodes, ...latestReviews.nodes]) {
    const reviewerState = REVIEWER_STATE[state]
    if (reviewer === null || reviewerState === undefined) continue
    if (reviewer.login === author || requested.has(reviewer.login) || reviewed.has(reviewer.login)) continue
    reviewed.set(reviewer.login, reviewerState)
  }
  return [
    ...[...requested].map((login) => ({ login, state: "requested" as const })),
    ...[...reviewed].map(([login, state]) => ({ login, state })),
  ]
}

const VIEWER_VERDICT: Partial<Record<string, ViewerReview>> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changesRequested",
}

const fromGraphQL = ({
  commits,
  reviewDecision,
  author,
  comments,
  reviews,
  reviewThreads,
  pendingReviews,
  labels,
  assignees,
  reviewRequests,
  latestOpinionatedReviews,
  latestReviews,
  viewerLatestReviewRequest,
  autoMergeRequest,
  ...fields
}: typeof GraphQLPullRequest.Type): PullRequestDetailFields => {
  const threads = reviewThreads.nodes.map(toReviewThread)
  return {
    ...fields,
    autoMerge: autoMergeRequest !== null,
    reviewDecision: reviewDecision ?? "",
    viewerReview:
      viewerLatestReviewRequest === null
        ? (VIEWER_VERDICT[latestOpinionatedReviews.nodes.find((review) => review.viewerDidAuthor)?.state ?? ""] ?? null)
        : "requested",
    author: author ?? { login: "ghost" },
    statusCheckRollup: (commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? []).map(toRollupEntry),
    pendingReviewId: pendingReviews.nodes[0]?.id ?? null,
    reviewThreads: threads,
    comments: toComments({ comments, reviews }, threads),
    labels: labels.nodes,
    assignees: assignees.nodes.map(({ login }) => login),
    reviewers: toReviewers({ reviewRequests, latestOpinionatedReviews, latestReviews }, author?.login ?? "ghost"),
  }
}

const FAILED = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"])

const checkOutcome = (entry: RollupEntry): ChecksStatus | null => {
  if (entry.status !== undefined && entry.status !== "COMPLETED") return "pending"
  const result = entry.conclusion || entry.state || ""
  if (FAILED.has(result)) return "failing"
  if (result === "PENDING" || result === "EXPECTED") return "pending"
  if (result === "SUCCESS") return "passing"
  return null
}

export const summarizeChecks = (rollup: ReadonlyArray<RollupEntry>): ChecksStatus | null => {
  const outcomes = new Set(rollup.map(checkOutcome))
  if (outcomes.has("failing")) return "failing"
  if (outcomes.has("pending")) return "pending"
  if (outcomes.has("passing")) return "passing"
  return null
}

const reviewStatus: Record<string, ReviewStatus> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changesRequested",
  REVIEW_REQUIRED: "reviewRequired",
}

const pullRequestStatus = (state: typeof PullRequestFields.Type.state, isDraft: boolean): PullRequestStatus =>
  state === "OPEN" ? (isDraft ? "draft" : "open") : state === "MERGED" ? "merged" : "closed"

const mergeable: Record<string, Mergeable> = { MERGEABLE: "mergeable", CONFLICTING: "conflicting" }

export const toPullRequest = (json: typeof PullRequestJson.Type): PullRequest => {
  const status = pullRequestStatus(json.state, json.isDraft)
  return {
    url: json.url,
    number: json.number,
    title: json.title,
    status,
    checks: summarizeChecks(json.statusCheckRollup),
    review: reviewStatus[json.reviewDecision] ?? null,
    mergeable: mergeable[json.mergeable] ?? "unknown",
    author: json.author.login,
    headRefName: json.headRefName,
    baseRefName: json.baseRefName,
    additions: json.additions,
    deletions: json.deletions,
    mergedAt: json.mergedAt ?? null,
    viewerReview: json.viewerReview ?? null,
  }
}

export const CHECK_RUN_ORDER: Record<CheckRunStatus, number> = { failing: 0, pending: 1, passing: 2, skipped: 3 }

const toCheckRun = (entry: RollupEntry): CheckRun => {
  const { name, workflowName } = entry
  return {
    name:
      name === undefined
        ? (entry.context ?? "")
        : workflowName && workflowName !== name
          ? `${workflowName} / ${name}`
          : name,
    status: checkOutcome(entry) ?? "skipped",
    url: entry.detailsUrl || entry.targetUrl || null,
    ...(entry.conclusion === "CANCELLED" && { cancelled: true }),
  }
}

export const toPullRequestDetail = (json: PullRequestDetailFields): PullRequestDetail => ({
  ...toPullRequest(json),
  body: json.body,
  baseRef: json.baseRefName,
  headRef: json.headRefName,
  head: json.headRefOid,
  changedFiles: json.changedFiles,
  comments: json.comments,
  reviewThreads: json.reviewThreads,
  labels: json.labels,
  assignees: json.assignees,
  reviewers: json.reviewers,
  autoMerge: json.autoMerge,
  checkRuns: json.statusCheckRollup
    .map(toCheckRun)
    .toSorted((a, b) => CHECK_RUN_ORDER[a.status] - CHECK_RUN_ORDER[b.status]),
})

export const pullRequestFiles = (diff: string): Effect.Effect<ReadonlyArray<PullRequestFile>> =>
  Effect.forEach(
    diff.split(/^(?=diff --git )/m).filter((section) => section.startsWith("diff --git ")),
    (patch) =>
      Effect.promise(() => parsePatch(patch)).pipe(
        Effect.map(([file]) =>
          file === undefined
            ? []
            : [
                {
                  path: file.path,
                  previousPath: file.previousPath ?? null,
                  status: file.status,
                  additions: file.additions,
                  deletions: file.deletions,
                  binary: file.isBinary,
                  patch,
                },
              ],
        ),
      ),
  ).pipe(Effect.map((files) => files.flat()))

const RateLimitBucket = Schema.Struct({
  limit: Schema.Number,
  remaining: Schema.Number,
  used: Schema.Number,
  reset: Schema.Number,
})
const decodeRateLimit = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ resources: Schema.Struct({ core: RateLimitBucket, graphql: RateLimitBucket }) }),
  ),
)

const fromBucket = (resource: string, { limit, remaining, used, reset }: typeof RateLimitBucket.Type) => ({
  resource,
  limit,
  remaining,
  used,
  resetsAt: reset * 1000,
})

interface ApiResponse {
  readonly status: number
  readonly headers: ReadonlyMap<string, string>
  readonly body: string
}

export const parseApiResponse = (stdout: string): ApiResponse => {
  const blank = /\r?\n\r?\n/.exec(stdout)
  const head = blank ? stdout.slice(0, blank.index) : stdout
  const [statusLine = "", ...lines] = head.split(/\r?\n/)
  const headers = new Map(
    lines.map((line) => {
      const colon = line.indexOf(":")
      return [line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()] as const
    }),
  )
  return {
    status: Number(statusLine.split(" ")[1]),
    headers,
    body: blank ? stdout.slice(blank.index + blank[0].length) : "",
  }
}

const rateLimitOf = (headers: ReadonlyMap<string, string>): GitHubRateLimit | null => {
  const header = (name: string) => Number(headers.get(`x-ratelimit-${name}`) ?? Number.NaN)
  const [limit, remaining, used, reset] = [header("limit"), header("remaining"), header("used"), header("reset")]
  if (![limit, remaining, used, reset].every(Number.isFinite)) return null
  return { resource: headers.get("x-ratelimit-resource") ?? "", limit, remaining, used, resetsAt: reset * 1000 }
}

const LOW_BUDGET_SHARE = 0.2

type BudgetLevel = "ok" | "low" | "exhausted"

const budgetLevel = ({ limit, remaining }: GitHubRateLimit): BudgetLevel =>
  remaining === 0 ? "exhausted" : remaining < limit * LOW_BUDGET_SHARE ? "low" : "ok"

const ApiErrorBody = Schema.Struct({
  message: Schema.optionalKey(Schema.String),
  errors: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        type: Schema.optionalKey(Schema.String),
        message: Schema.String,
        path: Schema.optionalKey(Schema.Array(Schema.Union([Schema.String, Schema.Number]))),
      }),
    ),
  ),
})
type ApiErrorBody = typeof ApiErrorBody.Type
const decodeApiErrorBody = Schema.decodeUnknownOption(Schema.fromJsonString(ApiErrorBody))

const decodeAuthStatus = Schema.decodeUnknownEffect(AuthStatusJson)
const decodePullRequest = Schema.decodeUnknownEffect(PullRequestJson)

const PullRequestHead = Schema.Struct({
  url: Schema.String,
  number: Schema.Int,
  headRefName: Schema.String,
  baseRefName: Schema.String,
  isCrossRepository: Schema.Boolean,
})
export type PullRequestHead = typeof PullRequestHead.Type
const decodeContents = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ encoding: Schema.String, content: Schema.String })),
)

const contentsPath = (url: string, ref: string, path: string) => {
  const [, owner, repo] = new URL(url).pathname.split("/")
  const file = path.split("/").map(encodeURIComponent).join("/")
  return `repos/${owner}/${repo}/contents/${file}?ref=${encodeURIComponent(ref)}`
}

const CANDIDATES_QUERY = `query Candidates($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    labels(first: 100, orderBy: { field: NAME, direction: ASC }) { nodes { name color } }
    assignableUsers(first: 100) { nodes { login } }
  }
}`

const decodeCandidates = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Struct({
        repository: Schema.Struct({
          labels: Schema.Struct({ nodes: Schema.Array(PullRequestLabel) }),
          assignableUsers: Schema.Struct({ nodes: Schema.Array(Schema.Struct({ login: Schema.String })) }),
        }),
      }),
    }),
  ),
)

const decodePullRequestHead = Schema.decodeUnknownEffect(Schema.fromJsonString(PullRequestHead))

const PULL_REQUEST_LIST_FRAGMENT = `fragment PullRequestListFields on PullRequest {
  url number title isDraft reviewDecision viewerDidAuthor updatedAt
  viewerLatestReviewRequest { asCodeOwner }
  author { login }
  headRefName baseRefName additions deletions
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`

const OPEN_PULL_REQUESTS_PER_REPOSITORY = 50

const repositoryPullRequestsQuery = (count: number) => {
  const aliases = Array.from({ length: count }, (_, index) => index)
  const variables = aliases.map((index) => `$owner${index}: String!, $name${index}: String!`)
  const reads = aliases.map(
    (index) =>
      `  repo${index}: repository(owner: $owner${index}, name: $name${index}) { pullRequests(first: ${OPEN_PULL_REQUESTS_PER_REPOSITORY}, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...PullRequestListFields } } }`,
  )
  return `query RepositoryPullRequests(${variables.join(", ")}) {\n${reads.join("\n")}\n}\n\n${PULL_REQUEST_LIST_FRAGMENT}`
}

const GraphQLPullRequestListItem = Schema.Struct({
  url: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  isDraft: Schema.Boolean,
  reviewDecision: Schema.NullOr(Schema.String),
  viewerDidAuthor: Schema.Boolean,
  updatedAt: Schema.String,
  viewerLatestReviewRequest: Schema.NullOr(Schema.Struct({ asCodeOwner: Schema.Boolean })),
  author: GraphQLAuthor,
  headRefName: Schema.String,
  baseRefName: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  commits: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({
        commit: Schema.Struct({ statusCheckRollup: Schema.NullOr(Schema.Struct({ state: Schema.String })) }),
      }),
    ),
  }),
})

const decodeRepositoriesResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ data: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)) })),
)
const decodeRepositoryPullRequests = Schema.decodeUnknownEffect(
  Schema.Struct({ pullRequests: Schema.Struct({ nodes: Schema.Array(GraphQLPullRequestListItem) }) }),
)

export const toPullRequestListItem = (pullRequest: typeof GraphQLPullRequestListItem.Type): PullRequestListItem => {
  const rollup = pullRequest.commits.nodes[0]?.commit.statusCheckRollup
  return {
    url: pullRequest.url,
    number: pullRequest.number,
    title: pullRequest.title,
    status: pullRequest.isDraft ? "draft" : "open",
    checks: rollup ? checkOutcome({ state: rollup.state }) : null,
    review: reviewStatus[pullRequest.reviewDecision ?? ""] ?? null,
    author: pullRequest.author?.login ?? "ghost",
    headRefName: pullRequest.headRefName,
    baseRefName: pullRequest.baseRefName,
    additions: pullRequest.additions,
    deletions: pullRequest.deletions,
    updatedAt: pullRequest.updatedAt,
    viewerIsAuthor: pullRequest.viewerDidAuthor,
    viewerReviewRequested: pullRequest.viewerLatestReviewRequest !== null,
  }
}

class RepositoryPullRequestsRead extends Request.Class<
  { readonly owner: string; readonly name: string },
  ReadonlyArray<PullRequestListItem>,
  GitHubError | Schema.SchemaError
> {}

const TIMELINE_QUERY = `query PullRequestTimeline($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { commits(last: 100) { nodes { commit {
    oid messageHeadline committedDate url author { name user { login } }
  } } } } }
}`

const GraphQLTimelineCommit = Schema.Struct({
  oid: Schema.String,
  messageHeadline: Schema.String,
  committedDate: Schema.String,
  url: Schema.String,
  author: Schema.NullOr(
    Schema.Struct({ name: Schema.NullOr(Schema.String), user: Schema.NullOr(Schema.Struct({ login: Schema.String })) }),
  ),
})

const decodeTimelineResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.NullOr(
        Schema.Struct({
          repository: Schema.NullOr(
            Schema.Struct({
              pullRequest: Schema.NullOr(
                Schema.Struct({
                  commits: Schema.Struct({ nodes: Schema.Array(Schema.Struct({ commit: GraphQLTimelineCommit })) }),
                }),
              ),
            }),
          ),
        }),
      ),
    }),
  ),
)

const toPullRequestCommit = ({
  oid,
  messageHeadline,
  committedDate,
  url,
  author,
}: typeof GraphQLTimelineCommit.Type): PullRequestCommit => ({
  oid,
  headline: messageHeadline,
  author: author?.user?.login ?? author?.name ?? "unknown",
  committedAt: committedDate,
  url,
})

const repositoryOfUrl = (url: string) => {
  const [, owner = "", name = ""] = new URL(url).pathname.split("/")
  return `${owner}/${name}`
}

const errorsAt = (errors: NonNullable<ApiErrorBody["errors"]>, alias: string) =>
  errors
    .filter((error) => error.path === undefined || error.path[0] === alias)
    .map((error) => error.message)
    .join("\n")

const decodePullRequestMatches = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        number: Schema.Int,
        title: Schema.String,
        state: PullRequestFields.fields.state,
        isDraft: Schema.Boolean,
        author: Schema.Struct({ login: Schema.String }),
      }),
    ),
  ),
)

export interface MergeOptions {
  readonly head?: string | undefined
  readonly auto?: boolean | undefined
}

export class GitHub extends Context.Service<
  GitHub,
  {
    readonly installed: Effect.Effect<boolean>
    readonly auth: Effect.Effect<GitHubAuth, CommandError | GitHubRateLimitedError | Schema.SchemaError>
    readonly token: Effect.Effect<string, GitHubError>
    readonly isPrivate: (repository: GitHubRepository) => Effect.Effect<boolean>
    readonly assetUrl: (id: string) => Effect.Effect<string | null, GitHubError>
    readonly run: (cwd: string, args: ReadonlyArray<string>) => Effect.Effect<string, GitHubError>
    readonly pullRequest: (
      url: string,
    ) => Effect.Effect<PullRequest, GitHubError | PullRequestUrlInvalidError | Schema.SchemaError>
    readonly issue: (url: string) => Effect.Effect<Issue, GitHubError | IssueUrlInvalidError | Schema.SchemaError>
    readonly pullRequestDetail: (
      url: string,
      options?: { readonly fresh?: boolean | undefined },
    ) => Effect.Effect<PullRequestDetail, GitHubError | PullRequestUrlInvalidError | Schema.SchemaError>
    readonly refresh: (url: string) => Effect.Effect<void>
    readonly pullRequestDiff: (
      url: string,
    ) => Effect.Effect<string, GitHubError | PullRequestUrlInvalidError | PullRequestDiffTooLargeError>
    readonly fileContent: (
      url: string,
      ref: string,
      path: string,
    ) => Effect.Effect<string | null, GitHubError | PullRequestUrlInvalidError | Schema.SchemaError>
    readonly merge: (
      url: string,
      method: MergeMethod,
      options?: MergeOptions,
    ) => Effect.Effect<void, GitHubError | PullRequestUrlInvalidError>
    readonly disableAutoMerge: (url: string) => Effect.Effect<void, GitHubError | PullRequestUrlInvalidError>
    readonly pullRequestTimeline: (
      url: string,
    ) => Effect.Effect<PullRequestTimeline, GitHubError | PullRequestUrlInvalidError | Schema.SchemaError>
    readonly close: (url: string) => Effect.Effect<void, GitHubError | PullRequestUrlInvalidError>
    readonly comment: (url: string, body: string) => Effect.Effect<void, GitHubError | PullRequestUrlInvalidError>
    readonly pullRequestCandidates: (
      url: string,
    ) => Effect.Effect<PullRequestCandidates, GitHubError | PullRequestUrlInvalidError | Schema.SchemaError>
    readonly editPullRequest: (
      url: string,
      edit: PullRequestEdit,
    ) => Effect.Effect<void, GitHubError | PullRequestUrlInvalidError>
    readonly reviewComment: (
      url: string,
      comment: ReviewLineComment,
    ) => Effect.Effect<void, GitHubError | PullRequestUrlInvalidError | Schema.SchemaError>
    readonly review: (
      url: string,
      review: ReviewSubmission,
      head?: string,
    ) => Effect.Effect<void, GitHubError | PullRequestUrlInvalidError | Schema.SchemaError>
    readonly discardReview: (
      url: string,
    ) => Effect.Effect<void, GitHubError | PullRequestUrlInvalidError | Schema.SchemaError>
    readonly deleteReviewComment: (
      url: string,
      commentId: string,
    ) => Effect.Effect<void, GitHubError | PullRequestUrlInvalidError | Schema.SchemaError>
    readonly replyToReviewThread: (
      url: string,
      threadId: string,
      body: string,
    ) => Effect.Effect<void, GitHubError | PullRequestUrlInvalidError | Schema.SchemaError>
    readonly resolveReviewThread: (
      url: string,
      threadId: string,
      resolved: boolean,
    ) => Effect.Effect<void, GitHubError | PullRequestUrlInvalidError | Schema.SchemaError>
    readonly branchPullRequest: (
      cwd: string,
      branch: string,
    ) => Effect.Effect<PullRequest | null, GitHubError | Schema.SchemaError>
    readonly pullRequestHead: (
      cwd: string,
      selector: string,
    ) => Effect.Effect<PullRequestHead, GitHubError | Schema.SchemaError>
    readonly repositoryPullRequests: (
      repository: GitHubRepository,
      options?: { readonly fresh?: boolean | undefined },
    ) => Effect.Effect<ReadonlyArray<PullRequestListItem>, GitHubError | Schema.SchemaError>
    readonly searchPullRequests: (
      repository: GitHubRepository,
      query: string,
    ) => Effect.Effect<ReadonlyArray<PullRequestMatch>, GitHubError | Schema.SchemaError>
    readonly createPullRequest: (
      cwd: string,
      branches: { readonly head: string; readonly base: string },
    ) => Effect.Effect<string, GitHubError>
    readonly clone: (
      repository: GitHubRepository,
      dest: string,
      onProgress: (progress: CloneProgress) => Effect.Effect<void>,
    ) => Effect.Effect<void, CommandError>
    readonly createRepository: (cwd: string, visibility: RepositoryVisibility) => Effect.Effect<void, GitHubError>
    readonly repository: (cwd: string) => Effect.Effect<GitHubRepository | null>
  }
>()("hinacode/GitHub") {}

const SIGNED_OUT_EXIT_CODE = 4
const GH_TIMEOUT = "1 minute"

const RATE_LIMITED = /rate limit/i
const SECONDARY_PAUSE_MS = 60_000
const MAX_SECONDARY_PAUSE_MS = 15 * 60_000

const OPEN_PULL_REQUEST_TTL = Duration.subtract(PULL_REQUEST_REFRESH, Duration.seconds(10))
const LOW_BUDGET_PULL_REQUEST_TTL = "5 minutes"
const FINISHED_PULL_REQUEST_TTL = "1 hour"
const FRESH_READ_WINDOW = "10 seconds"
const OPEN_LIST_TTL = "1 minute"
const EMPTY_LIST_TTL = "10 minutes"
const MERGEABLE_RECHECK = "2 seconds"
const MERGEABLE_RECHECKS = 5
const DISCARD_RECHECK = "1 second"
const DISCARD_RECHECKS = 5
const ASSET_TIMEOUT_MS = 15_000
const VISIBILITY_TIMEOUT_MS = 10_000

const make = Effect.gen(function* () {
  const exec = makeExec(yield* ChildProcessSpawner.ChildProcessSpawner)
  const events = yield* Events
  const layerScope = yield* Effect.scope

  const ghUnpaused = (
    cwd: string,
    args: ReadonlyArray<string>,
    options?: Pick<RunOptions, "okExitCodes" | "timeout" | "onStderr">,
  ) =>
    exec("gh", args, cwd, { timeout: GH_TIMEOUT, ...options, env: { GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } }).pipe(
      Effect.mapError((error): GhError => {
        if (error.exitCode === COMMAND_NOT_FOUND_EXIT_CODE) return new GitHubCliMissingError()
        if (error.exitCode === SIGNED_OUT_EXIT_CODE) return new GitHubSignedOutError()
        return error
      }),
    )

  let pausedUntil = 0
  let secondaryHits = 0
  let graphqlBudget: BudgetLevel = "ok"
  let warned: { readonly level: Exclude<BudgetLevel, "ok">; readonly until: number } | null = null
  const pausing = Semaphore.makeUnsafe(1)

  const pauseFor = (now: number, retryAfterSeconds?: number) => {
    if (retryAfterSeconds !== undefined) {
      pausedUntil = Math.max(pausedUntil, now + retryAfterSeconds * 1000)
    } else {
      pausedUntil = Math.max(
        pausedUntil,
        now + Math.min(SECONDARY_PAUSE_MS * 2 ** secondaryHits, MAX_SECONDARY_PAUSE_MS),
      )
      secondaryHits += 1
    }
    return pausedUntil
  }

  const observe = (rateLimit: GitHubRateLimit) =>
    Effect.gen(function* () {
      const level = budgetLevel(rateLimit)
      if (rateLimit.resource === "graphql") graphqlBudget = level
      if (level === "exhausted") pausedUntil = Math.max(pausedUntil, rateLimit.resetsAt)
      if (level === "ok") return
      // FIXME: GitHub's regions disagree a little on `remaining`, so a budget at the line would warn on every read
      const now = yield* Clock.currentTimeMillis
      const repeat = warned !== null && now < warned.until && (warned.level === level || level === "low")
      if (repeat) return
      warned = { level, until: rateLimit.resetsAt }
      yield* events.publish({ type: "github.rateLimit", level, rateLimit })
    })

  const pause = Semaphore.withPermit(
    pausing,
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      if (now < pausedUntil) return pausedUntil
      const limits = yield* ghUnpaused(homedir(), ["api", "rate_limit"]).pipe(
        Effect.flatMap(decodeRateLimit),
        Effect.option,
      )
      if (limits._tag === "Some") {
        yield* observe(fromBucket("core", limits.value.resources.core))
        yield* observe(fromBucket("graphql", limits.value.resources.graphql))
      }
      return now < pausedUntil ? pausedUntil : pauseFor(now)
    }),
  )

  const failIfPaused = Effect.flatMap(Clock.currentTimeMillis, (now) =>
    now < pausedUntil ? Effect.fail(new GitHubRateLimitedError({ resetsAt: pausedUntil })) : Effect.void,
  )

  const gh = (
    cwd: string,
    args: ReadonlyArray<string>,
    options?: Pick<RunOptions, "timeout" | "onStderr">,
  ): Effect.Effect<string, GhError> =>
    Effect.gen(function* () {
      yield* failIfPaused
      const stdout = yield* ghUnpaused(cwd, args, options).pipe(
        Effect.catchIf(
          (error) => error._tag === "CommandError" && RATE_LIMITED.test(error.stderr),
          () => Effect.flatMap(pause, (resetsAt) => Effect.fail(new GitHubRateLimitedError({ resetsAt }))),
        ),
      )
      secondaryHits = 0
      return stdout
    })

  const ghApi = (
    args: ReadonlyArray<string>,
  ): Effect.Effect<{ readonly body: string; readonly errors: NonNullable<ApiErrorBody["errors"]> }, GitHubError> =>
    Effect.gen(function* () {
      yield* failIfPaused
      let stderr = ""
      // FIXME: gh exits 1 for any error response; the status line and body say which
      const stdout = yield* ghUnpaused(homedir(), ["api", ...args, "--include"], {
        okExitCodes: [1],
        onStderr: (chunk) => Effect.sync(() => void (stderr += chunk)),
      })
      const response = parseApiResponse(stdout)
      if (!Number.isFinite(response.status)) {
        return yield* new GitHubApiError({ detail: stderr.trim() || "gh api printed no response" })
      }
      const rateLimit = rateLimitOf(response.headers)
      if (rateLimit !== null) yield* observe(rateLimit)
      const error = decodeApiErrorBody(response.body)
      const errors = error._tag === "Some" ? (error.value.errors ?? []) : []
      const message = error._tag === "Some" ? (error.value.message ?? "") : ""
      const limited =
        response.status === 429 ||
        (response.status === 403 && (rateLimit?.remaining === 0 || RATE_LIMITED.test(message))) ||
        errors.some((entry) => entry.type === "RATE_LIMITED")
      if (limited) {
        const retryAfter = Number(response.headers.get("retry-after") ?? Number.NaN)
        const now = yield* Clock.currentTimeMillis
        const resetsAt =
          now < pausedUntil ? pausedUntil : pauseFor(now, Number.isFinite(retryAfter) ? retryAfter : undefined)
        return yield* new GitHubRateLimitedError({ resetsAt })
      }
      if (response.status >= 400) {
        return yield* new GitHubApiError({
          detail: errors.map((entry) => entry.message).join("\n") || message || `HTTP ${response.status}`,
        })
      }
      secondaryHits = 0
      return { body: response.body, errors }
    })

  const auth = ghUnpaused(homedir(), ["auth", "status", "--json", "hosts"]).pipe(
    Effect.flatMap(decodeAuthStatus),
    Effect.map(parseAuthStatus),
    Effect.catchTags({
      GitHubCliMissingError: () => Effect.succeed<GitHubAuth>({ type: "missing" }),
      GitHubSignedOutError: () => Effect.succeed<GitHubAuth>({ type: "signedOut" }),
    }),
  )

  const view = (cwd: string, selector: string) =>
    gh(cwd, ["pr", "view", selector, "--json", PULL_REQUEST_FIELDS]).pipe(
      Effect.flatMap(decodePullRequest),
      Effect.map(toPullRequest),
    )

  const branchPullRequest = (cwd: string, branch: string) =>
    view(cwd, branch).pipe(
      Effect.catchIf(
        (error) => error._tag === "CommandError" && error.stderr.includes("no pull requests found"),
        () => Effect.succeed(null),
      ),
    )

  const createPullRequest = (cwd: string, { head, base }: { head: string; base: string }) =>
    gh(cwd, ["pr", "create", "--head", head, "--base", base, "--fill"]).pipe(
      Effect.map((stdout) => stdout.trim().split("\n").at(-1) ?? ""),
    )

  const createRepository = (cwd: string, visibility: RepositoryVisibility) =>
    gh(cwd, ["repo", "create", "--source", cwd, "--remote", "origin", `--${visibility}`, "--push"], {
      timeout: LONG_TIMEOUT,
    }).pipe(Effect.asVoid)

  const clone = (
    { owner, name }: GitHubRepository,
    dest: string,
    onProgress: (progress: CloneProgress) => Effect.Effect<void>,
  ) => {
    // FIXME: a full https URL keeps gh from switching to a configured ssh git_protocol
    const url = `https://github.com/${owner}/${name}.git`
    let last: CloneProgress | undefined
    const onStderr = (chunk: string) => {
      const progress = parseCloneProgress(chunk)
      if (progress === undefined || isDeepStrictEqual(progress, last)) return Effect.void
      last = progress
      return onProgress(progress)
    }
    const gitClone = () =>
      exec("git", [...REMOTE_GIT_ARGS, "clone", "--progress", url, dest], dirname(dest), {
        env: REMOTE_GIT_ENV,
        timeout: LONG_TIMEOUT,
        onStderr,
      })
    return gh(dirname(dest), ["repo", "clone", url, dest, "--", "--progress"], {
      timeout: LONG_TIMEOUT,
      onStderr,
    }).pipe(
      Effect.catchTags({
        GitHubCliMissingError: gitClone,
        GitHubSignedOutError: gitClone,
        GitHubRateLimitedError: gitClone,
      }),
      Effect.asVoid,
    )
  }

  // FIXME: gh acts on a local checkout of the repository when run inside one
  const ghByUrl = (raw: string, args: (url: string) => ReadonlyArray<string>) =>
    Effect.flatMap(requireGitHubPullRequestUrl(raw), (url) => gh(homedir(), args(url)))

  const lastRead = new Map<string, PullRequestDetailFields>()
  const mergeableRechecks = new Map<string, number>()

  const fetchPullRequests = (entries: Arr.NonEmptyArray<Request.Entry<PullRequestRead>>) =>
    Effect.gen(function* () {
      const variables = entries.flatMap(({ request }, index) => {
        const [owner = "", name = "", , number = ""] = new URL(request.url).pathname.slice(1).split("/")
        return ["-f", `owner${index}=${owner}`, "-f", `name${index}=${name}`, "-F", `number${index}=${number}`]
      })
      const { body, errors } = yield* ghApi([
        "graphql",
        "-f",
        `query=${pullRequestsQuery(entries.length)}`,
        ...variables,
      ])
      const { data } = yield* decodePullRequestsResponse(body)
      yield* Effect.forEach(
        entries,
        (entry, index) => {
          const alias = `pr${index}`
          const pullRequest = data?.[alias]?.pullRequest
          const detail = errorsAt(errors, alias)
          const read: Effect.Effect<PullRequestDetailFields, GitHubApiError | Schema.SchemaError> =
            pullRequest === undefined || pullRequest === null
              ? Effect.fail(new GitHubApiError({ detail: detail || "GitHub did not return this pull request" }))
              : Effect.map(decodeGraphQLPullRequest(pullRequest), fromGraphQL)
          return Effect.map(Effect.exit(read), (exit) => entry.completeUnsafe(exit))
        },
        { discard: true },
      )
    })

  const pullRequestReads = RequestResolver.make(fetchPullRequests).pipe(
    RequestResolver.setDelayEffect(
      Effect.promise(() => new Promise((resolve) => setTimeout(resolve, BATCH_WINDOW_MS))),
    ),
    RequestResolver.batchN(PULL_REQUESTS_PER_QUERY),
  )

  const announceChange = (url: string, json: PullRequestDetailFields) => {
    const previous = lastRead.get(url)
    lastRead.set(url, json)
    return previous === undefined || isDeepStrictEqual(previous, json)
      ? Effect.void
      : events.publish({ type: "github.pullRequest", url })
  }

  const recheckMergeable = (url: string, json: PullRequestDetailFields) => {
    if (json.state !== "OPEN" || json.mergeable !== "UNKNOWN") {
      mergeableRechecks.delete(url)
      return Effect.void
    }
    const rechecks = mergeableRechecks.get(url) ?? 0
    if (rechecks >= MERGEABLE_RECHECKS) return Effect.void
    mergeableRechecks.set(url, rechecks + 1)
    return Effect.sleep(MERGEABLE_RECHECK).pipe(
      Effect.andThen(reread(url)),
      Effect.ignore,
      Effect.forkIn(layerScope),
      Effect.asVoid,
    )
  }

  const reads = yield* Cache.makeWith(
    (url: string) =>
      Effect.request(new PullRequestRead({ url }), pullRequestReads).pipe(
        Effect.tap((json) => Effect.andThen(announceChange(url, json), recheckMergeable(url, json))),
        Effect.catchTag("GitHubRateLimitedError", (error) => {
          const last = lastRead.get(url)
          return last === undefined ? Effect.fail(error) : Effect.succeed(last)
        }),
      ),
    {
      capacity: 1000,
      timeToLive: (exit) => {
        if (Exit.isFailure(exit)) return 0
        if (exit.value.state !== "OPEN") return FINISHED_PULL_REQUEST_TTL
        return graphqlBudget === "ok" ? OPEN_PULL_REQUEST_TTL : LOW_BUDGET_PULL_REQUEST_TTL
      },
    },
  )

  function reread(url: string): Effect.Effect<PullRequestDetailFields, GitHubError | Schema.SchemaError> {
    return Cache.invalidate(reads, url).pipe(Effect.andThen(Cache.get(reads, url)))
  }

  const freshReads = yield* Cache.makeWith((url: string) => Effect.asVoid(reread(url)), {
    capacity: 1000,
    timeToLive: (exit) => (Exit.isFailure(exit) ? 0 : FRESH_READ_WINDOW),
  })

  const read = (raw: string, fresh = false) =>
    Effect.flatMap(requireGitHubPullRequestUrl(raw), (url) =>
      fresh ? Effect.andThen(Cache.get(freshReads, url), Cache.get(reads, url)) : Cache.get(reads, url),
    )

  const issueReads = yield* Cache.makeWith(
    (url: string) =>
      Effect.gen(function* () {
        const [owner = "", name = "", , number = ""] = new URL(url).pathname.slice(1).split("/")
        const { body, errors } = yield* ghApi([
          "graphql",
          "-f",
          `query=${ISSUE_QUERY}`,
          "-f",
          `owner=${owner}`,
          "-f",
          `name=${name}`,
          "-F",
          `number=${number}`,
        ])
        const { data } = yield* decodeIssueResponse(body)
        const issue = data?.repository?.issue
        if (!issue) {
          const detail = errors.map((error) => error.message).join("\n")
          return yield* new GitHubApiError({ detail: detail || "GitHub did not return this issue" })
        }
        return toIssue(issue)
      }),
    { capacity: 1000, timeToLive: (exit) => (Exit.isFailure(exit) ? 0 : ISSUE_TTL) },
  )

  const fetchRepositoryPullRequests = (entries: Arr.NonEmptyArray<Request.Entry<RepositoryPullRequestsRead>>) =>
    Effect.gen(function* () {
      const variables = entries.flatMap(({ request }, index) => [
        "-f",
        `owner${index}=${request.owner}`,
        "-f",
        `name${index}=${request.name}`,
      ])
      const { body, errors } = yield* ghApi([
        "graphql",
        "-f",
        `query=${repositoryPullRequestsQuery(entries.length)}`,
        ...variables,
      ])
      const { data } = yield* decodeRepositoriesResponse(body)
      yield* Effect.forEach(
        entries,
        (entry, index) => {
          const alias = `repo${index}`
          const found = data?.[alias]
          const list: Effect.Effect<ReadonlyArray<PullRequestListItem>, GitHubApiError | Schema.SchemaError> = found ===
            undefined || found === null
            ? Effect.fail(
                new GitHubApiError({ detail: errorsAt(errors, alias) || "GitHub did not return this repository" }),
              )
            : Effect.map(decodeRepositoryPullRequests(found), ({ pullRequests }) =>
                pullRequests.nodes.map(toPullRequestListItem),
              )
          return Effect.map(Effect.exit(list), (exit) => entry.completeUnsafe(exit))
        },
        { discard: true },
      )
    })

  const repositoryReads = RequestResolver.make(fetchRepositoryPullRequests).pipe(
    RequestResolver.setDelayEffect(
      Effect.promise(() => new Promise((resolve) => setTimeout(resolve, BATCH_WINDOW_MS))),
    ),
    RequestResolver.batchN(PULL_REQUESTS_PER_QUERY),
  )

  const lastLists = new Map<string, ReadonlyArray<PullRequestListItem>>()

  const lists = yield* Cache.makeWith(
    (key: string) => {
      const [owner = "", name = ""] = key.split("/")
      return Effect.request(new RepositoryPullRequestsRead({ owner, name }), repositoryReads).pipe(
        Effect.tap((list) => Effect.sync(() => lastLists.set(key, list))),
        Effect.catchTag("GitHubRateLimitedError", (error) => {
          const last = lastLists.get(key)
          return last === undefined ? Effect.fail(error) : Effect.succeed(last)
        }),
      )
    },
    {
      capacity: 1000,
      timeToLive: (exit) => {
        if (Exit.isFailure(exit)) return 0
        if (exit.value.length === 0) return EMPTY_LIST_TTL
        return graphqlBudget === "ok" ? OPEN_LIST_TTL : LOW_BUDGET_PULL_REQUEST_TTL
      },
    },
  )

  const forgetList = (url: string) => Cache.invalidate(lists, repositoryOfUrl(url))

  const timeline = (url: string) =>
    Effect.gen(function* () {
      const [owner = "", name = "", , number = ""] = new URL(url).pathname.slice(1).split("/")
      const { body, errors } = yield* ghApi([
        "graphql",
        "-f",
        `query=${TIMELINE_QUERY}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        "-F",
        `number=${number}`,
      ])
      const pullRequest = (yield* decodeTimelineResponse(body)).data?.repository?.pullRequest
      if (!pullRequest) {
        const detail = errors.map((error) => error.message).join("\n")
        return yield* new GitHubApiError({ detail: detail || "GitHub did not return this pull request" })
      }
      return { commits: pullRequest.commits.nodes.map(({ commit }) => toPullRequestCommit(commit)).toReversed() }
    })

  const openInRepository = (url: string) =>
    Effect.map(Cache.keys(reads), (keys) => {
      const repository = url.slice(0, url.lastIndexOf("/") + 1)
      const open = [...keys].filter((key) => key.startsWith(repository) && lastRead.get(key)?.state === "OPEN")
      return [...new Set([url, ...open])]
    })

  const ghWrite = (
    raw: string,
    args: (url: string) => ReadonlyArray<string>,
    affected: (url: string) => Effect.Effect<ReadonlyArray<string>> = (url) => Effect.succeed([url]),
  ) =>
    Effect.flatMap(requireGitHubPullRequestUrl(raw), (url) =>
      gh(homedir(), args(url)).pipe(
        Effect.onExit((exit) =>
          Effect.flatMap(Exit.isSuccess(exit) ? affected(url) : Effect.succeed([url]), (urls) =>
            Effect.forEach(urls, (each) => Effect.ignore(reread(each)), { concurrency: "unbounded", discard: true }),
          ).pipe(Effect.andThen(forgetList(url))),
        ),
        Effect.asVoid,
      ),
    )

  const reviewWrite = (
    raw: string,
    args: (url: string) => Effect.Effect<ReadonlyArray<string> | null, GitHubError | Schema.SchemaError>,
  ) =>
    Effect.flatMap(requireGitHubPullRequestUrl(raw), (url) =>
      args(url).pipe(
        Effect.flatMap((argv) => (argv === null ? Effect.void : Effect.asVoid(gh(homedir(), argv)))),
        Effect.onExit(() => Effect.ignore(reread(url))),
      ),
    )

  const hasDrafts = (url: string) =>
    lastRead.get(url)?.reviewThreads.some((thread) => thread.comments.some((comment) => comment.pending)) ?? false

  const waitForDiscardedDrafts = (url: string) =>
    Effect.gen(function* () {
      for (let recheck = 0; recheck < DISCARD_RECHECKS && hasDrafts(url); recheck += 1) {
        yield* Effect.sleep(DISCARD_RECHECK)
        yield* Effect.ignore(reread(url))
      }
    })

  const repository = (cwd: string) =>
    exec("git", ["-C", cwd, "remote", "get-url", "origin"], cwd).pipe(
      Effect.map(parseGitHubRepository),
      Effect.orElseSucceed(() => null),
    )

  const token = ghUnpaused(homedir(), ["auth", "token", "--hostname", "github.com"]).pipe(
    Effect.map((stdout) => stdout.trim()),
  )

  const isPrivate = ({ owner, name }: GitHubRepository) =>
    Effect.tryPromise((signal) =>
      fetch(`https://github.com/${owner}/${name}.git/info/refs?service=git-upload-pack`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(VISIBILITY_TIMEOUT_MS)]),
      }),
    ).pipe(
      Effect.tap((response) => Effect.promise(() => response.body?.cancel() ?? Promise.resolve())),
      Effect.map(({ status }) => status === 401 || status === 404),
      Effect.orElseSucceed(() => false),
    )

  const assetUrl = (id: string) =>
    Effect.gen(function* () {
      const authorization = `Bearer ${yield* token}`
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetch(`https://github.com/user-attachments/assets/${id}`, {
            headers: { authorization },
            redirect: "manual",
            signal: AbortSignal.any([signal, AbortSignal.timeout(ASSET_TIMEOUT_MS)]),
          }),
        catch: () => new GitHubApiError({ detail: "Cannot reach GitHub for this image" }),
      })
      yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve())
      if (response.status === 404) return null
      const signed = URL.parse(response.headers.get("location") ?? "")
      if (signed?.protocol !== "https:")
        return yield* new GitHubApiError({ detail: `GitHub answered HTTP ${response.status} for this image` })
      return signed.href
    })

  return GitHub.of({
    installed: Effect.promise(() => findBinary("gh")).pipe(Effect.map((path) => path !== undefined)),
    auth,
    token,
    isPrivate,
    assetUrl,
    run: gh,
    pullRequest: (raw) => Effect.map(read(raw), toPullRequest),
    issue: (raw) => {
      const url = parseGitHubIssueUrl(raw.trim())
      return url === undefined ? Effect.fail(new IssueUrlInvalidError({ url: raw })) : Cache.get(issueReads, url)
    },
    pullRequestDetail: (raw, options) => Effect.map(read(raw, options?.fresh), toPullRequestDetail),
    refresh: (url) => {
      const state = lastRead.get(url)?.state
      if (state === undefined) return events.publish({ type: "github.pullRequest", url })
      return state === "MERGED" ? Effect.void : Effect.ignore(reread(url))
    },
    pullRequestDiff: (raw) =>
      ghByUrl(raw, (url) => ["pr", "diff", url, "--color=never"]).pipe(
        Effect.catchIf(
          (error) => error._tag === "CommandError" && error.stderr.includes("too_large"),
          () => Effect.fail(new PullRequestDiffTooLargeError()),
        ),
      ),
    fileContent: (raw, ref, path) =>
      ghByUrl(raw, (url) => ["api", contentsPath(url, ref, path)]).pipe(
        Effect.flatMap(decodeContents),
        Effect.map(({ encoding, content }) => (encoding === "base64" ? content.replaceAll("\n", "") : null)),
      ),
    merge: (raw, method, options) =>
      ghWrite(
        raw,
        (url) => [
          "pr",
          "merge",
          url,
          `--${method}`,
          ...(options?.head ? ["--match-head-commit", options.head] : []),
          ...(options?.auto ? ["--auto"] : []),
        ],
        options?.auto ? undefined : openInRepository,
      ),
    disableAutoMerge: (raw) => ghWrite(raw, (url) => ["pr", "merge", url, "--disable-auto"]),
    pullRequestTimeline: (raw) => Effect.flatMap(requireGitHubPullRequestUrl(raw), (url) => timeline(url)),
    close: (raw) => ghWrite(raw, (url) => ["pr", "close", url]),
    comment: (raw, body) => ghWrite(raw, (url) => ["pr", "comment", url, "--body", body]),
    pullRequestCandidates: (raw) =>
      Effect.gen(function* () {
        const [, owner = "", name = ""] = new URL(yield* requireGitHubPullRequestUrl(raw)).pathname.split("/")
        const { body } = yield* ghApi([
          "graphql",
          "-f",
          `query=${CANDIDATES_QUERY}`,
          "-f",
          `owner=${owner}`,
          "-f",
          `name=${name}`,
        ])
        const { labels, assignableUsers } = (yield* decodeCandidates(body)).data.repository
        return { labels: labels.nodes, users: assignableUsers.nodes.map(({ login }) => login) }
      }),
    editPullRequest: (raw, edit) => ghWrite(raw, (url) => editPullRequestArgs(url, edit)),
    reviewComment: (raw, comment) =>
      reviewWrite(raw, (url) => Effect.map(Cache.get(reads, url), ({ id }) => addReviewThreadArgs(id, comment))),
    review: (raw, review, head) =>
      reviewWrite(raw, (url) => Effect.map(reread(url), (json) => submitReviewArgs(json, review, head))),
    discardReview: (raw) =>
      reviewWrite(raw, (url) =>
        Effect.map(reread(url), ({ pendingReviewId }) =>
          pendingReviewId === null ? null : graphQLArgs(DISCARD_REVIEW, { review: pendingReviewId }),
        ),
      ).pipe(Effect.andThen(Effect.flatMap(requireGitHubPullRequestUrl(raw), waitForDiscardedDrafts))),
    deleteReviewComment: (raw, comment) =>
      reviewWrite(raw, () => Effect.succeed(graphQLArgs(DELETE_REVIEW_COMMENT, { comment }))),
    replyToReviewThread: (raw, thread, body) =>
      reviewWrite(raw, () => Effect.succeed(graphQLArgs(REPLY_TO_THREAD, { thread, body }))),
    resolveReviewThread: (raw, thread, resolved) =>
      reviewWrite(raw, () => Effect.succeed(graphQLArgs(resolved ? RESOLVE_THREAD : UNRESOLVE_THREAD, { thread }))),
    branchPullRequest,
    pullRequestHead: (cwd, selector) =>
      gh(cwd, ["pr", "view", selector, "--json", "url,number,headRefName,baseRefName,isCrossRepository"]).pipe(
        Effect.flatMap(decodePullRequestHead),
      ),
    repositoryPullRequests: ({ owner, name }, options) => {
      const key = `${owner}/${name}`
      return options?.fresh
        ? Effect.andThen(Cache.invalidate(lists, key), Cache.get(lists, key))
        : Cache.get(lists, key)
    },
    searchPullRequests: ({ owner, name }, query) =>
      gh(homedir(), [
        "pr",
        "list",
        "--repo",
        `${owner}/${name}`,
        "--state",
        "all",
        "--limit",
        "20",
        ...(query === "" ? [] : [`--search=${query}`]),
        "--json",
        "number,title,state,isDraft,author",
      ]).pipe(
        Effect.flatMap(decodePullRequestMatches),
        Effect.map((list) =>
          list.map(({ number, title, state, isDraft, author }) => ({
            number,
            title,
            status: pullRequestStatus(state, isDraft),
            author: author.login,
          })),
        ),
      ),
    createPullRequest: (cwd, branches) =>
      createPullRequest(cwd, branches).pipe(Effect.tap((url) => (URL.canParse(url) ? forgetList(url) : Effect.void))),
    clone,
    createRepository,
    repository,
  })
})

export const layer = Layer.effect(GitHub, make)

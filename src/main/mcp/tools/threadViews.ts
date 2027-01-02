import { Duration, Effect, Option, Schema } from "effect"
import {
  APPROVAL_SHOWN_CHARS,
  type ApprovalRequest,
  type QuestionRequest,
  type SecretRequest,
} from "../../../shared/agent.ts"
import type { RpcResponse } from "../../../shared/contract.ts"
import {
  type Machine,
  type Message,
  type Project,
  type Thread,
  threadFolder,
  type ThreadStatus,
  type Worktree,
} from "../../../shared/domain.ts"
import { visibleTodos } from "../../../shared/todos.ts"
import type { Peers } from "../../remote/peers.ts"
import type { AgentRunner } from "../../services/AgentRunner.ts"
import type { Projects } from "../../services/Projects.ts"
import type { Search } from "../../services/Search.ts"
import type { Threads } from "../../services/Threads.ts"
import { renderMessage } from "./messageText.ts"

export const DEFAULT_READ_LIMIT = 20
export const MAX_READ_LIMIT = 100
export const DEFAULT_SEARCH_LIMIT = 20
export const MAX_SEARCH_LIMIT = 100
export const DEFAULT_LIST_LIMIT = 50
export const MAX_LIST_LIMIT = 200
const POLL_EVERY = Duration.seconds(1)
const REMOTE_POLL_EVERY = Duration.seconds(3)

const renderScheduled = (thread: Thread) =>
  thread.scheduled.length === 0
    ? []
    : [
        "scheduled_messages:",
        ...thread.scheduled.map(
          (item) =>
            `- ${item.id} at ${item.sendAt}: ${JSON.stringify(item.text)}${item.failure === undefined ? "" : ` (failed: ${item.failure})`}`,
        ),
      ]

const renderUsageLimit = (thread: Thread) => {
  const limit = thread.usageLimit
  if (limit === null) return []
  return [
    `usage_limit_kind: ${limit.kind}`,
    `usage_limit_message: ${limit.message}`,
    ...(limit.reset === null
      ? []
      : [`usage_limit_reset_at: ${limit.reset.at}`, `usage_limit_auto_resume: ${limit.reset.autoResume}`]),
  ]
}

const stopOf = ({ lastStop }: Thread) => {
  if (!lastStop?.reason || lastStop.reason === "waiting") return undefined
  if (lastStop.reason !== "stopped") return lastStop.reason
  return lastStop.askedBy === "user" ? "stopped by the user" : "stopped"
}

export const renderMetadata = (thread: Thread, pullRequestUrls: ReadonlyArray<string>) =>
  [
    "<metadata>",
    `thread_id: ${thread.id}`,
    `title: ${thread.title}`,
    `status: ${thread.status}`,
    ...(stopOf(thread) === undefined ? [] : [`last_turn: ${stopOf(thread)}`]),
    `provider: ${thread.provider}`,
    `model: ${thread.model}`,
    `effort: ${thread.effort ?? "default"}`,
    ...(thread.accountId === null ? [] : [`account_id: ${thread.accountId}`]),
    ...(thread.settledAt === null ? [] : [`settled_at: ${thread.settledAt}`]),
    ...(thread.pinnedAt === null ? [] : [`pinned_at: ${thread.pinnedAt}`]),
    ...(thread.snoozedUntil === null ? [] : [`snoozed_until: ${thread.snoozedUntil}`]),
    ...renderUsageLimit(thread),
    ...renderScheduled(thread),
    `created_by: ${thread.createdBy}`,
    `created_at: ${thread.createdAt}`,
    `updated_at: ${thread.updatedAt}`,
    ...(pullRequestUrls.length === 0
      ? ["pull_requests: none"]
      : ["pull_requests:", ...pullRequestUrls.map((url) => `- ${url}`)]),
    "</metadata>",
  ].join("\n")

import type { MachinePowerState } from "./threadReach.ts"

export type Place =
  | { readonly here: true; readonly project?: string }
  | { readonly here: false; readonly machine: MachineRef | undefined; readonly power?: MachinePowerState | undefined }
type MachineRef = Pick<Machine, "id" | "name">
export const HERE: Place = { here: true }

export const renderEnvironment = (worktree: Worktree | null, place: Place) =>
  [
    "<environment>",
    ...(place.here
      ? place.project === undefined
        ? []
        : [`project: ${place.project}`]
      : [
          place.machine === undefined
            ? "machine: another one, so its paths are not on this machine"
            : `machine: ${place.machine.name} (${place.machine.id}), not this one, so its paths are not here`,
          ...(place.power === undefined
            ? []
            : [
                place.power === "sleeping"
                  ? "power: sleeping (cached snapshot; reading did not wake the sandbox; send_to_thread wakes it)"
                  : `power: ${place.power}`,
              ]),
        ]),
    ...(worktree === null
      ? ["workspace: project root"]
      : ["workspace: worktree", `branch: ${worktree.branch}`, `path: ${worktree.path}`]),
    "</environment>",
  ].join("\n")

export const Effort = Schema.String.annotate({ description: "Reasoning effort, such as low, medium or high." })

export const NewWorktree = Schema.Struct({
  branch: Schema.String.annotate({ description: "Branch to create for the worktree." }),
  baseRef: Schema.String.annotate({ description: "Ref the branch forks from, for example main." }),
})

export const ReadLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_READ_LIMIT })).annotate({
  description: `Latest messages to return, 1-${MAX_READ_LIMIT}. Defaults to ${DEFAULT_READ_LIMIT}.`,
})

export const SearchLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_SEARCH_LIMIT })).annotate({
  description: `Threads to return, 1-${MAX_SEARCH_LIMIT}. Defaults to ${DEFAULT_SEARCH_LIMIT}.`,
})

export const ListLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_LIST_LIMIT })).annotate({
  description: `Maximum threads to return, 1-${MAX_LIST_LIMIT}. Defaults to ${DEFAULT_LIST_LIMIT} when filtering or summarizing.`,
})

export const ThreadListScope = Schema.Literals(["mine", "all"]).annotate({
  description:
    "`mine` (default) lists this project's threads and the ones you started. `all`, only in a project's conversation, lists every thread in its folders, on this machine and the others.",
})
export type ThreadListScope = typeof ThreadListScope.Type

export const ThreadListStatus = Schema.Literals([
  "active",
  "attention",
  "running",
  "awaiting_approval",
  "limited",
  "interrupted",
  "idle",
  "settled",
  "snoozed",
  "archived",
]).annotate({
  description:
    "Filter threads by status. `attention` returns threads needing action (awaiting_approval, limited, interrupted). `active` returns non-archived, non-settled threads.",
})
export type ThreadListStatus = typeof ThreadListStatus.Type

export const projectLabels = (projects: typeof Projects.Service) =>
  Effect.map(
    projects.list,
    (all) => new Map(all.map((project) => [project.id, `${project.name} (${project.rootPath})`])),
  )

export const isThreadAttention = (thread: Pick<Thread, "status">) =>
  thread.status === "awaiting_approval" || thread.status === "limited" || thread.status === "interrupted"

export const isThreadSnoozed = (thread: Pick<Thread, "snoozedUntil">, nowMs: number) =>
  thread.snoozedUntil !== null && Date.parse(thread.snoozedUntil) > nowMs

export const matchesListStatus = (thread: Thread, status: ThreadListStatus, nowMs: number): boolean => {
  switch (status) {
    case "active":
      return thread.status !== "archived" && thread.settledAt === null
    case "attention":
      return isThreadAttention(thread)
    case "settled":
      return thread.status !== "archived" && thread.settledAt !== null
    case "snoozed":
      return thread.status !== "archived" && isThreadSnoozed(thread, nowMs)
    case "archived":
      return thread.status === "archived"
    default:
      return thread.status === status
  }
}

const attentionRank = (thread: Thread) => {
  if (thread.status === "awaiting_approval") return 0
  if (thread.status === "limited") return 1
  if (thread.status === "interrupted") return 2
  if (thread.status === "running") return 3
  if (thread.settledAt === null) return 4
  return 5
}

export const sortConductorThreads = <T extends { readonly thread: Thread }>(entries: ReadonlyArray<T>): Array<T> =>
  entries.toSorted((a, b) => {
    const rankDiff = attentionRank(a.thread) - attentionRank(b.thread)
    if (rankDiff !== 0) return rankDiff
    return b.thread.updatedAt.localeCompare(a.thread.updatedAt)
  })

export const listedThread = (thread: Thread, branch: string | null | undefined, nowMs = 0) => ({
  id: thread.id,
  title: thread.title,
  status: thread.status,
  ...(stopOf(thread) === undefined ? {} : { lastTurn: stopOf(thread) }),
  provider: thread.provider,
  model: thread.model,
  createdBy: thread.createdBy,
  branch: branch ?? null,
  ...(thread.settledAt === null ? {} : { settled: true }),
  ...(thread.pinnedAt === null ? {} : { pinned: true }),
  ...(isThreadSnoozed(thread, nowMs) ? { snoozedUntil: thread.snoozedUntil } : {}),
  ...(thread.status === "limited" && thread.usageLimit !== null
    ? {
        usageLimit: {
          kind: thread.usageLimit.kind,
          resetAt: thread.usageLimit.reset?.at ?? null,
          autoResume: thread.usageLimit.reset?.autoResume ?? false,
        },
      }
    : {}),
  ...(thread.scheduled.length > 0 ? { scheduled: thread.scheduled.length } : {}),
})

const cutDetail = (detail: string) =>
  detail.length > APPROVAL_SHOWN_CHARS
    ? `${detail.slice(0, APPROVAL_SHOWN_CHARS)} [${detail.length - APPROVAL_SHOWN_CHARS} more characters]`
    : detail

const renderApproval = (request: ApprovalRequest): ReadonlyArray<string> => [
  `- approval: ${request.title} (request_id: ${request.id})`,
  ...(request.detail.trim() === "" ? [] : [`  detail: ${cutDetail(request.detail)}`]),
  ...(request.userOnly ? ["  user_only: true (only the user can answer this, in the thread)"] : []),
  ...(request.sessionScope === undefined
    ? []
    : [
        `  session_scope: ${request.sessionScope.kind === "tool" ? request.sessionScope.tool : `${request.sessionScope.kind} ${request.sessionScope.value}`}`,
      ]),
]

const renderQuestionRequest = (request: QuestionRequest): ReadonlyArray<string> =>
  request.questions.flatMap((question) => [
    `- question: ${question.question} (request_id: ${request.id}, question_id: ${question.id}, multi_select: ${question.multiSelect}, allows_text: ${question.allowsText})`,
    ...(question.options.length === 0
      ? []
      : [
          `  options: ${question.options
            .map((option) => (option.description === "" ? option.label : `${option.label} — ${option.description}`))
            .join(" | ")}`,
        ]),
  ])

const renderSecretRequest = (request: SecretRequest): ReadonlyArray<string> => [
  `- secret: ${request.name}`,
  ...(request.description.trim() === ""
    ? []
    : [`  description: ${request.description} (user must enter this in the thread)`]),
]

const renderTodos = (messages: ReadonlyArray<Message>, thread: Thread): ReadonlyArray<string> => {
  const todos = visibleTodos(messages, thread)
  if (todos.length === 0) return []
  return ["<todos>", ...todos.map((todo) => `- [${todo.status}] ${todo.text}`), "</todos>"]
}

export const renderThread = (input: {
  readonly thread: Thread
  readonly place: Place
  readonly transcript: RpcResponse<"threads.transcript">
  readonly worktree: Worktree | null
  readonly project: Pick<Project, "kind" | "rootPath"> | undefined
  readonly pullRequestUrls: ReadonlyArray<string>
  readonly limit: number | undefined
}) => {
  const { thread, transcript, project } = input
  const waiting = [
    ...transcript.approvals.flatMap(renderApproval),
    ...transcript.questions.flatMap(renderQuestionRequest),
    ...transcript.secretRequests.flatMap(renderSecretRequest),
  ]
  const todos = renderTodos(transcript.messages, thread)
  const messages = transcript.messages.slice(-(input.limit ?? DEFAULT_READ_LIMIT))
  const context = {
    workspace:
      input.worktree?.path ?? (project === undefined ? undefined : threadFolder(project, thread.sideOf ?? thread.id)),
    callsAwaitingApproval: new Set(transcript.approvals.flatMap(({ callId }) => callId ?? [])),
  }
  return [
    renderMetadata(thread, input.pullRequestUrls),
    renderEnvironment(input.worktree, input.place),
    ...(todos.length > 0 ? todos : []),
    ...(waiting.length > 0 ? ["Waiting on the user for:", ...waiting] : []),
    "",
    messages.length === 0
      ? "No messages yet."
      : messages.map((message) => renderMessage(message, context)).join("\n\n"),
  ].join("\n")
}

export const readRemoteThread = (
  peers: typeof Peers.Service,
  thread: Thread,
  place: Place,
  limit: number | undefined,
) =>
  Effect.gen(function* () {
    const { worktreeId } = thread
    const [transcript, worktree, project, links] = yield* Effect.all(
      [
        peers.ask("threads.transcript", { threadId: thread.id, compact: true }),
        worktreeId === null
          ? Effect.succeed(null)
          : Effect.map(
              peers.ask("worktrees.list", undefined),
              (all) => all.find((candidate) => candidate.id === worktreeId) ?? null,
            ),
        peers.ask("projects.list", undefined).pipe(
          Effect.map((all) => all.find(({ id }) => id === thread.projectId)),
          Effect.orElseSucceed(() => undefined),
        ),
        peers.ask("pullRequests.list", { threadId: thread.id }),
      ],
      { concurrency: "unbounded" },
    )
    return renderThread({
      thread,
      place,
      transcript,
      worktree,
      project,
      pullRequestUrls: links.map((link) => link.url),
      limit,
    })
  })

const readAfter = <E1, R1, E2, R2>(
  idle: Effect.Effect<void, E1, R1>,
  limit: Duration.Input,
  read: Effect.Effect<string, E2, R2>,
) =>
  Effect.gen(function* () {
    const done = yield* Effect.timeoutOption(idle, limit)
    const view = yield* read
    return Option.isSome(done) ? view : `Still running.\n\n${view}`
  })

export const readWhenIdle = <E, R>(input: {
  readonly runner: Pick<typeof AgentRunner.Service, "isBusy">
  readonly threads: Pick<typeof Threads.Service, "get">
  readonly threadId: string
  readonly limit: Duration.Input
  readonly read: Effect.Effect<string, E, R>
}) => {
  const { runner, threads, threadId } = input
  const idle = Effect.gen(function* () {
    for (;;) {
      if (!(yield* runner.isBusy(threadId))) return
      if ((yield* threads.get(threadId)).status === "awaiting_approval") return
      yield* Effect.sleep(POLL_EVERY)
    }
  })
  return readAfter(idle, input.limit, input.read)
}

export const readWhenRemoteIdle = <E1, R1, E2, R2>(input: {
  readonly status: Effect.Effect<ThreadStatus | undefined, E1, R1>
  readonly limit: Duration.Input
  readonly read: Effect.Effect<string, E2, R2>
}) => {
  const idle = Effect.gen(function* () {
    for (;;) {
      const status = yield* input.status
      if (status !== "running") return
      yield* Effect.sleep(REMOTE_POLL_EVERY)
    }
  })
  return readAfter(idle, input.limit, input.read)
}

export const searchThreads = (
  services: {
    readonly threads: ReadonlyArray<Thread>
    readonly labels: ReadonlyMap<string, string>
    readonly search: typeof Search.Service
  },
  query: string,
  options: { readonly limit: number | undefined; readonly self?: string },
) =>
  Effect.gen(function* () {
    const trimmed = query.trim()
    if (trimmed === "") return "[]"
    const max = options.limit ?? DEFAULT_SEARCH_LIMIT
    const searchable = services.threads.filter((thread) => thread.status !== "draft")
    const titled = searchable
      .filter((thread) => thread.title.toLowerCase().includes(trimmed.toLowerCase()))
      .slice(0, max)
    const [newest, ofTitled] = yield* Effect.all([
      services.search.perThread(trimmed, { limit: max }),
      services.search.perThread(trimmed, { limit: titled.length, threadIds: titled.map((thread) => thread.id) }),
    ])
    const byId = new Map(searchable.map((thread) => [thread.id, thread]))
    const snippets = new Map([...ofTitled, ...newest].map((hit) => [hit.threadId, hit.snippet]))
    const ids = new Set([...titled.map((thread) => thread.id), ...newest.map((hit) => hit.threadId)])
    const found = [...ids].flatMap((id) => byId.get(id) ?? []).slice(0, max)
    return JSON.stringify(
      found.map((thread) => ({
        id: thread.id,
        title: thread.title,
        status: thread.status,
        project: services.labels.get(thread.projectId) ?? thread.projectId,
        ...(snippets.has(thread.id) ? { snippet: snippets.get(thread.id) } : {}),
        ...(thread.id === options.self ? { self: true } : {}),
      })),
    )
  })

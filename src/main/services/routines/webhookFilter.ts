import { Option, Predicate, Schema } from "effect"
import type { GitHubWebhookFilter, RoutineWebhookFilter } from "../../../shared/domain.ts"

export type WebhookEvaluation =
  | { readonly kind: "deliver"; readonly payload: string | null }
  | { readonly kind: "ignore"; readonly reason: string; readonly pong?: boolean }
  | { readonly kind: "invalid"; readonly error: string }

const NullableString = Schema.optionalKey(Schema.NullOr(Schema.String))
const NullableNumber = Schema.optionalKey(Schema.NullOr(Schema.Number))

const GitHubActor = Schema.Struct({
  login: NullableString,
})

const GitHubRepository = Schema.Struct({
  id: NullableNumber,
  full_name: NullableString,
})

const GitHubPullRequestRef = Schema.Struct({
  ref: NullableString,
  sha: NullableString,
  repo: Schema.optionalKey(Schema.NullOr(GitHubRepository)),
})

const GitHubPullRequest = Schema.Struct({
  number: NullableNumber,
  head: Schema.optionalKey(Schema.NullOr(GitHubPullRequestRef)),
  base: Schema.optionalKey(Schema.NullOr(GitHubPullRequestRef)),
})

const GitHubCommit = Schema.Struct({
  message: NullableString,
})

const GitHubWorkflowRun = Schema.Struct({
  id: NullableNumber,
  name: NullableString,
  run_number: NullableNumber,
  run_attempt: NullableNumber,
  event: NullableString,
  status: NullableString,
  conclusion: NullableString,
  head_branch: NullableString,
  head_sha: NullableString,
  html_url: NullableString,
  actor: Schema.optionalKey(Schema.NullOr(GitHubActor)),
  triggering_actor: Schema.optionalKey(Schema.NullOr(GitHubActor)),
  head_commit: Schema.optionalKey(Schema.NullOr(GitHubCommit)),
  head_repository: Schema.optionalKey(Schema.NullOr(GitHubRepository)),
  pull_requests: Schema.optionalKey(Schema.NullOr(Schema.Array(GitHubPullRequest))),
})

const GitHubCheckSuite = Schema.Struct({
  id: NullableNumber,
  status: NullableString,
  conclusion: NullableString,
  head_branch: NullableString,
  head_sha: NullableString,
  url: NullableString,
  pull_requests: Schema.optionalKey(Schema.NullOr(Schema.Array(GitHubPullRequest))),
})

const GitHubCheckRun = Schema.Struct({
  id: NullableNumber,
  name: NullableString,
  status: NullableString,
  conclusion: NullableString,
  head_sha: NullableString,
  html_url: NullableString,
  pull_requests: Schema.optionalKey(Schema.NullOr(Schema.Array(GitHubPullRequest))),
  check_suite: Schema.optionalKey(Schema.NullOr(GitHubCheckSuite)),
})

const decodeWorkflowRun = Schema.decodeUnknownOption(GitHubWorkflowRun)
const decodeCheckSuite = Schema.decodeUnknownOption(GitHubCheckSuite)
const decodeCheckRun = Schema.decodeUnknownOption(GitHubCheckRun)

type Origin = "repository" | "fork" | "unproven"

interface GitHubExtracted {
  readonly action: string | null | undefined
  readonly conclusion: string | null | undefined
  readonly branch: string | null | undefined
  readonly workflow: string | null | undefined
  readonly origin: Origin
  readonly summary: Record<string, unknown> | null
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  Predicate.isObject(value) && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const stringField = (record: Record<string, unknown> | null, key: string) => {
  const value = record?.[key]
  return typeof value === "string" ? value : undefined
}

const stripBranchPrefix = (ref: string | undefined) =>
  ref !== undefined && ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref

const originOfRun = (repository: string | undefined, head: string | null | undefined): Origin => {
  if (repository === undefined || head == null) return "unproven"
  return head.toLowerCase() === repository.toLowerCase() ? "repository" : "fork"
}

const originOfCheck = (
  repositoryId: unknown,
  branch: string | null | undefined,
  sha: string | null | undefined,
  pullRequests: ReadonlyArray<typeof GitHubPullRequest.Type> | null | undefined,
): Origin => {
  if (typeof repositoryId !== "number" || branch == null || sha == null) return "unproven"
  const heads = (pullRequests ?? []).flatMap(({ head }) =>
    head?.ref === branch && head.sha === sha && head.repo?.id != null ? [head.repo.id] : [],
  )
  if (heads.length === 0) return "unproven"
  return heads.every((id) => id === repositoryId) ? "repository" : "fork"
}

const pullRequestSummaries = (pullRequests: ReadonlyArray<typeof GitHubPullRequest.Type> | null | undefined) => {
  if (!pullRequests || pullRequests.length === 0) return undefined
  return pullRequests.map((pr) => ({
    ...(pr.number != null && { number: pr.number }),
    ...(pr.head?.ref != null && { head: pr.head.ref }),
    ...(pr.base?.ref != null && { base: pr.base.ref }),
  }))
}

const compact = (fields: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== null))

const workflowNameFrom = (payload: Record<string, unknown>) => {
  const workflow = payload["workflow"]
  if (typeof workflow === "string") return workflow
  return stringField(asRecord(workflow), "name")
}

const extractGitHub = (event: string, payload: Record<string, unknown>): GitHubExtracted | null => {
  const action = stringField(payload, "action")
  const repositoryRecord = asRecord(payload["repository"])
  const repository = stringField(repositoryRecord, "full_name")
  const repositoryId = repositoryRecord?.["id"]

  if (event === "workflow_run") {
    const rawRun = payload["workflow_run"]
    if (rawRun == null) {
      return {
        action,
        conclusion: undefined,
        branch: undefined,
        workflow: workflowNameFrom(payload),
        origin: "unproven",
        summary: null,
      }
    }
    const decoded = decodeWorkflowRun(rawRun)
    if (Option.isNone(decoded)) return null
    const run = decoded.value
    const workflow = run.name ?? workflowNameFrom(payload)
    return {
      action,
      conclusion: run.conclusion,
      branch: run.head_branch,
      workflow,
      origin: originOfRun(repository, run.head_repository?.full_name),
      summary: compact({
        event,
        action,
        repository,
        workflow,
        runId: run.id,
        runNumber: run.run_number,
        runAttempt: run.run_attempt,
        triggerEvent: run.event,
        conclusion: run.conclusion,
        branch: run.head_branch,
        sha: run.head_sha,
        commitMessage: run.head_commit?.message,
        actor: run.triggering_actor?.login ?? run.actor?.login,
        url: run.html_url,
        pullRequests: pullRequestSummaries(run.pull_requests),
      }),
    }
  }

  if (event === "check_suite") {
    const rawSuite = payload["check_suite"]
    if (rawSuite == null) {
      return {
        action,
        conclusion: undefined,
        branch: undefined,
        workflow: undefined,
        origin: "unproven",
        summary: null,
      }
    }
    const decoded = decodeCheckSuite(rawSuite)
    if (Option.isNone(decoded)) return null
    const suite = decoded.value
    return {
      action,
      conclusion: suite.conclusion,
      branch: suite.head_branch,
      workflow: undefined,
      origin: originOfCheck(repositoryId, suite.head_branch, suite.head_sha, suite.pull_requests),
      summary: compact({
        event,
        action,
        repository,
        suiteId: suite.id,
        conclusion: suite.conclusion,
        branch: suite.head_branch,
        sha: suite.head_sha,
        pullRequests: pullRequestSummaries(suite.pull_requests),
      }),
    }
  }

  if (event === "check_run") {
    const rawCheck = payload["check_run"]
    if (rawCheck == null) {
      return {
        action,
        conclusion: undefined,
        branch: undefined,
        workflow: undefined,
        origin: "unproven",
        summary: null,
      }
    }
    const decoded = decodeCheckRun(rawCheck)
    if (Option.isNone(decoded)) return null
    const check = decoded.value
    return {
      action,
      conclusion: check.conclusion,
      branch: check.check_suite?.head_branch,
      workflow: check.name,
      origin: originOfCheck(repositoryId, check.check_suite?.head_branch, check.head_sha, check.pull_requests),
      summary: compact({
        event,
        action,
        repository,
        checkRunId: check.id,
        name: check.name,
        conclusion: check.conclusion,
        branch: check.check_suite?.head_branch,
        sha: check.head_sha,
        url: check.html_url,
      }),
    }
  }

  if (event === "push" || event === "workflow_dispatch") {
    return {
      action,
      conclusion: undefined,
      branch: stripBranchPrefix(stringField(payload, "ref")),
      workflow: workflowNameFrom(payload),
      origin: "repository",
      summary: null,
    }
  }

  const prBase = asRecord(asRecord(payload["pull_request"])?.["base"])
  return {
    action,
    conclusion: undefined,
    branch: stringField(prBase, "ref"),
    workflow: workflowNameFrom(payload),
    origin: "repository",
    summary: null,
  }
}

const matchesAllowed = (allowed: ReadonlyArray<string> | undefined, actual: string | null | undefined) =>
  allowed === undefined || (actual != null && allowed.includes(actual))

const evaluateGitHub = (filter: GitHubWebhookFilter, event: string | undefined, rawBody: string): WebhookEvaluation => {
  if (event === undefined || !filter.events.includes(event)) {
    return { kind: "ignore", reason: "event_mismatch" }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    return { kind: "invalid", error: "invalid_json" }
  }
  const record = asRecord(parsed)
  if (record === null) return { kind: "invalid", error: "invalid_payload" }

  const extracted = extractGitHub(event, record)
  if (extracted === null) return { kind: "invalid", error: "invalid_payload" }
  if (!matchesAllowed(filter.actions, extracted.action)) return { kind: "ignore", reason: "action_mismatch" }
  if (!matchesAllowed(filter.conclusions, extracted.conclusion)) {
    return { kind: "ignore", reason: "conclusion_mismatch" }
  }
  if (!matchesAllowed(filter.branches, extracted.branch)) return { kind: "ignore", reason: "branch_mismatch" }
  if (filter.branches !== undefined && extracted.origin !== "repository") {
    return { kind: "ignore", reason: extracted.origin === "fork" ? "fork_repository" : "unproven_origin" }
  }
  if (!matchesAllowed(filter.workflows, extracted.workflow)) return { kind: "ignore", reason: "workflow_mismatch" }

  return {
    kind: "deliver",
    payload: extracted.summary !== null ? JSON.stringify(extracted.summary) : rawBody.trim() === "" ? null : rawBody,
  }
}

export const isGitHubPing = (headers: Readonly<Record<string, string | undefined>>) =>
  headers["x-github-event"]?.trim() === "ping"

export const evaluateWebhook = (
  filter: RoutineWebhookFilter | null,
  headers: Readonly<Record<string, string | undefined>>,
  rawBody: string,
): WebhookEvaluation => {
  if (isGitHubPing(headers)) return { kind: "ignore", reason: "github_ping", pong: true }
  const githubEvent = headers["x-github-event"]?.trim() || undefined
  if (filter === null) return { kind: "deliver", payload: rawBody.trim() === "" ? null : rawBody }
  switch (filter.kind) {
    case "github":
      return evaluateGitHub(filter, githubEvent, rawBody)
  }
}

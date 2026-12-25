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
  full_name: NullableString,
})

const GitHubPullRequestRef = Schema.Struct({
  ref: NullableString,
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
  head_repository: Schema.optionalKey(Schema.NullOr(GitHubRepository)),
  pull_requests: Schema.optionalKey(Schema.NullOr(Schema.Array(GitHubPullRequest))),
})

const GitHubCheckRun = Schema.Struct({
  id: NullableNumber,
  name: NullableString,
  status: NullableString,
  conclusion: NullableString,
  head_sha: NullableString,
  html_url: NullableString,
  check_suite: Schema.optionalKey(Schema.NullOr(GitHubCheckSuite)),
})

const decodeWorkflowRun = Schema.decodeUnknownOption(GitHubWorkflowRun)
const decodeCheckSuite = Schema.decodeUnknownOption(GitHubCheckSuite)
const decodeCheckRun = Schema.decodeUnknownOption(GitHubCheckRun)

interface GitHubExtracted {
  readonly action: string | null | undefined
  readonly conclusion: string | null | undefined
  readonly branch: string | null | undefined
  readonly workflow: string | null | undefined
  readonly fork: boolean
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

const isForkRepository = (baseRepo: string | undefined, headRepo: string | null | undefined) =>
  baseRepo !== undefined && headRepo != null && headRepo.toLowerCase() !== baseRepo.toLowerCase()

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
  const repository = stringField(asRecord(payload["repository"]), "full_name")

  if (event === "workflow_run") {
    const rawRun = payload["workflow_run"]
    if (rawRun == null) {
      return {
        action,
        conclusion: undefined,
        branch: undefined,
        workflow: workflowNameFrom(payload),
        fork: false,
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
      fork: isForkRepository(repository, run.head_repository?.full_name),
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
      return { action, conclusion: undefined, branch: undefined, workflow: undefined, fork: false, summary: null }
    }
    const decoded = decodeCheckSuite(rawSuite)
    if (Option.isNone(decoded)) return null
    const suite = decoded.value
    return {
      action,
      conclusion: suite.conclusion,
      branch: suite.head_branch,
      workflow: undefined,
      fork: isForkRepository(repository, suite.head_repository?.full_name),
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
      return { action, conclusion: undefined, branch: undefined, workflow: undefined, fork: false, summary: null }
    }
    const decoded = decodeCheckRun(rawCheck)
    if (Option.isNone(decoded)) return null
    const check = decoded.value
    return {
      action,
      conclusion: check.conclusion,
      branch: check.check_suite?.head_branch,
      workflow: check.name,
      fork: isForkRepository(repository, check.check_suite?.head_repository?.full_name),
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
      fork: false,
      summary: null,
    }
  }

  const prBase = asRecord(asRecord(payload["pull_request"])?.["base"])
  return {
    action,
    conclusion: undefined,
    branch: stringField(prBase, "ref"),
    workflow: workflowNameFrom(payload),
    fork: false,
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
  if (filter.branches !== undefined && extracted.fork) return { kind: "ignore", reason: "fork_repository" }
  if (!matchesAllowed(filter.branches, extracted.branch)) return { kind: "ignore", reason: "branch_mismatch" }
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

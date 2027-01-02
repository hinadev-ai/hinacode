import { Option, Predicate, Schema } from "effect"
import { type GitHubWebhookFilter, hasGitHubConclusion, type RoutineWebhookFilter } from "../../../shared/domain.ts"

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
  id: Schema.Number,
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
  id: Schema.Number,
  status: NullableString,
  conclusion: NullableString,
  head_branch: NullableString,
  head_sha: NullableString,
  url: NullableString,
  pull_requests: Schema.optionalKey(Schema.NullOr(Schema.Array(GitHubPullRequest))),
})

const GitHubCheckRun = Schema.Struct({
  id: Schema.Number,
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
  readonly summary: Record<string, unknown>
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  Predicate.isObject(value) && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const stringField = (record: Record<string, unknown> | null, key: string) => {
  const value = record?.[key]
  return typeof value === "string" ? value : undefined
}

const numberField = (record: Record<string, unknown> | null, key: string) => {
  const value = record?.[key]
  return typeof value === "number" ? value : undefined
}

const booleanField = (record: Record<string, unknown> | null, key: string) => {
  const value = record?.[key]
  return typeof value === "boolean" ? value : undefined
}

const loginOf = (value: unknown) => stringField(asRecord(value), "login")

const linkOf = (...subjects: ReadonlyArray<Record<string, unknown> | null>) =>
  subjects.map((subject) => stringField(subject, "html_url")).find((url) => url !== undefined)

const stripBranchPrefix = (ref: string | undefined) =>
  ref !== undefined && ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref

const originOfHead = (repository: string | undefined, head: string | undefined): Origin => {
  if (repository === undefined || head === undefined) return "unproven"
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

const RUN_TRIGGERS_WITH_PROVEN_HEAD: ReadonlyArray<string | undefined> = [
  "push",
  "schedule",
  "workflow_dispatch",
  "repository_dispatch",
  "release",
  "pull_request",
  "pull_request_target",
]

export const PULL_REQUEST_EVENTS: ReadonlyArray<string> = [
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "pull_request_review_thread",
]

export const EVENTS_OF_THE_REPOSITORY: ReadonlyArray<string> = [
  "push",
  "create",
  "delete",
  "release",
  "workflow_dispatch",
  "repository_dispatch",
  "issues",
  "issue_comment",
  "discussion",
  "discussion_comment",
  "commit_comment",
  "label",
  "milestone",
  "dependabot_alert",
  "secret_scanning_alert",
  "page_build",
  "star",
  "watch",
]

const isPullRequestRef = (ref: string | undefined) => {
  const name = stripBranchPrefix(ref)
  return name !== undefined && (name.startsWith("refs/pull/") || name.startsWith("gh-readonly-queue/"))
}

const originOfRun = (repository: string | undefined, run: Record<string, unknown> | null): Origin => {
  const origin = originOfHead(repository, stringField(asRecord(run?.["head_repository"]), "full_name"))
  if (origin !== "repository") return origin
  const proven =
    RUN_TRIGGERS_WITH_PROVEN_HEAD.includes(stringField(run, "event")) &&
    !isPullRequestRef(stringField(run, "head_branch"))
  return proven ? "repository" : "unproven"
}

const originOf = (event: string, payload: Record<string, unknown>): Origin => {
  const repository = asRecord(payload["repository"])
  const fullName = stringField(repository, "full_name")
  const run = asRecord(payload["workflow_run"])
  const isDispatch = payload["client_payload"] !== undefined
  if (isDispatch !== (event === "repository_dispatch")) return "unproven"

  switch (event) {
    case "create":
    case "delete":
      if (payload["ref_type"] === undefined) return "unproven"
      break
    case "workflow_run":
    case "deployment":
    case "deployment_status":
    case "deployment_review":
      return originOfRun(fullName, run)
    case "check_suite":
      return Option.match(decodeCheckSuite(payload["check_suite"]), {
        onNone: () => "unproven",
        onSome: (suite) => originOfCheck(repository?.["id"], suite.head_branch, suite.head_sha, suite.pull_requests),
      })
    case "check_run":
      return Option.match(decodeCheckRun(payload["check_run"]), {
        onNone: () => "unproven",
        onSome: (check) =>
          originOfCheck(repository?.["id"], check.check_suite?.head_branch, check.head_sha, check.pull_requests),
      })
    case "status":
      return Array.isArray(payload["branches"]) &&
        payload["branches"].some((branch) => {
          const name = stringField(asRecord(branch), "name")
          return name !== undefined && !isPullRequestRef(name)
        })
        ? "repository"
        : "unproven"
    case "fork":
      return "fork"
    case "code_scanning_alert": {
      const instance = asRecord(asRecord(payload["alert"])?.["most_recent_instance"])
      const refs = [stringField(payload, "ref"), stringField(instance, "ref")].filter((ref) => ref)
      return refs.length > 0 && refs.every((ref) => ref?.startsWith("refs/heads/") && !isPullRequestRef(ref))
        ? "repository"
        : "unproven"
    }
  }
  if (asRecord(payload["issue"])?.["pull_request"] != null) return "unproven"
  if (PULL_REQUEST_EVENTS.includes(event)) {
    const head = asRecord(asRecord(payload["pull_request"])?.["head"])
    return originOfHead(fullName, stringField(asRecord(head?.["repo"]), "full_name"))
  }
  if (payload["pull_request"] !== undefined) return "unproven"
  return EVENTS_OF_THE_REPOSITORY.includes(event) && !isPullRequestRef(stringField(payload, "ref"))
    ? "repository"
    : "unproven"
}

const isOwnPullRequest = (repositoryId: unknown, pullRequest: unknown) => {
  const record = asRecord(pullRequest)
  return (["head", "base"] as const).every((side) => {
    const id = asRecord(asRecord(record?.[side])?.["repo"])?.["id"]
    return typeof id === "number" && id === repositoryId
  })
}

const pullRequestSummaries = (
  repositoryId: unknown,
  pullRequests: ReadonlyArray<typeof GitHubPullRequest.Type> | null | undefined,
) => {
  const own = (pullRequests ?? []).filter((pullRequest) => isOwnPullRequest(repositoryId, pullRequest))
  if (own.length === 0) return undefined
  return own.map((pr) => ({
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

const runFields = (payload: Record<string, unknown>, run: typeof GitHubWorkflowRun.Type) => ({
  workflow: workflowNameFrom(payload),
  runId: run.id,
  runNumber: run.run_number,
  runAttempt: run.run_attempt,
  triggerEvent: run.event,
  conclusion: run.conclusion,
  branch: run.head_branch,
  sha: run.head_sha,
  commitMessage: run.head_commit?.message,
  url: run.html_url,
  pullRequests: pullRequestSummaries(asRecord(payload["repository"])?.["id"], run.pull_requests),
})

const pushedCommits = (commits: unknown) =>
  Array.isArray(commits)
    ? commits.map((value) => {
        const commit = asRecord(value)
        return compact({ sha: stringField(commit, "id"), message: stringField(commit, "message") })
      })
    : undefined

const fieldsWithoutOutsideText = (event: string, payload: Record<string, unknown>): Record<string, unknown> => {
  const part = (key: string) => asRecord(payload[key])

  switch (event) {
    case "push":
      return {
        ref: stringField(payload, "ref"),
        before: stringField(payload, "before"),
        sha: stringField(payload, "after"),
        created: booleanField(payload, "created"),
        deleted: booleanField(payload, "deleted"),
        forced: booleanField(payload, "forced"),
        commits: pushedCommits(payload["commits"]),
        url: stringField(payload, "compare"),
      }
    case "create":
    case "delete":
      return { ref: stringField(payload, "ref"), refType: stringField(payload, "ref_type") }
    case "workflow_dispatch":
      return { ref: stringField(payload, "ref"), workflow: workflowNameFrom(payload) }
    case "repository_dispatch":
      return { action: undefined, branch: stringField(payload, "branch") }
    case "release": {
      const release = part("release")
      return {
        tag: stringField(release, "tag_name"),
        draft: booleanField(release, "draft"),
        prerelease: booleanField(release, "prerelease"),
        author: loginOf(release?.["author"]),
        url: linkOf(release),
      }
    }
    case "issues":
    case "issue_comment":
    case "discussion":
    case "discussion_comment": {
      const subject = part("issue") ?? part("discussion")
      return {
        number: numberField(subject, "number"),
        state: stringField(subject, "state"),
        author: loginOf(subject?.["user"]),
        assignee: loginOf(payload["assignee"]),
        label: stringField(part("label"), "name"),
        url: linkOf(part("comment"), subject),
      }
    }
    case "commit_comment":
      return { sha: stringField(part("comment"), "commit_id"), url: linkOf(part("comment")) }
    case "label":
      return { label: stringField(part("label"), "name") }
    case "milestone": {
      const milestone = part("milestone")
      return {
        number: numberField(milestone, "number"),
        state: stringField(milestone, "state"),
        url: linkOf(milestone),
      }
    }
    case "dependabot_alert":
    case "secret_scanning_alert":
    case "code_scanning_alert": {
      const alert = part("alert")
      const advisory = asRecord(alert?.["security_advisory"])
      return {
        number: numberField(alert, "number"),
        state: stringField(alert, "state"),
        severity: stringField(advisory, "severity") ?? stringField(asRecord(alert?.["rule"]), "severity"),
        advisory: stringField(advisory, "ghsa_id"),
        branch: stripBranchPrefix(stringField(payload, "ref") || undefined),
        sha: stringField(payload, "commit_oid") || undefined,
        url: linkOf(alert),
      }
    }
    case "page_build":
      return { status: stringField(part("build"), "status"), sha: stringField(part("build"), "commit") }
    case "status": {
      const branches = Array.isArray(payload["branches"]) ? payload["branches"] : []
      return {
        state: stringField(payload, "state"),
        sha: stringField(payload, "sha"),
        branches: branches.flatMap((branch) => {
          const name = stringField(asRecord(branch), "name")
          return name === undefined || isPullRequestRef(name) ? [] : [name]
        }),
        commitMessage: stringField(asRecord(part("commit")?.["commit"]), "message"),
        url: linkOf(part("commit")),
      }
    }
    case "deployment":
    case "deployment_status":
    case "deployment_review":
      return {
        deploymentId: numberField(part("deployment"), "id"),
        state: stringField(part("deployment_status"), "state"),
        ...Option.match(decodeWorkflowRun(payload["workflow_run"]), {
          onNone: () => ({}),
          onSome: (run) => runFields(payload, run),
        }),
      }
  }

  const pullRequest = part("pull_request")
  if (pullRequest === null) return {}
  const head = asRecord(pullRequest["head"])
  return {
    number: numberField(pullRequest, "number"),
    head: stringField(head, "ref"),
    base: stringField(asRecord(pullRequest["base"]), "ref"),
    sha: stringField(head, "sha"),
    state: stringField(pullRequest, "state"),
    draft: booleanField(pullRequest, "draft"),
    merged: booleanField(pullRequest, "merged"),
    author: loginOf(pullRequest["user"]),
    assignee: loginOf(payload["assignee"]),
    label: stringField(part("label"), "name"),
    reviewState: stringField(part("review"), "state"),
    url: linkOf(part("comment"), part("review"), pullRequest),
  }
}

const extractGitHub = (event: string, payload: Record<string, unknown>): GitHubExtracted | null => {
  const action = stringField(payload, "action")
  const repository = asRecord(payload["repository"])
  const summarize = (fields: Record<string, unknown>) =>
    compact({
      event,
      action,
      repository: stringField(repository, "full_name"),
      actor: loginOf(payload["sender"]),
      ...fields,
    })

  if (event === "workflow_run") {
    const decoded = decodeWorkflowRun(payload["workflow_run"])
    if (Option.isNone(decoded)) return null
    const run = decoded.value
    return {
      action,
      conclusion: run.conclusion,
      branch: run.head_branch,
      workflow: workflowNameFrom(payload),
      summary: summarize({ ...runFields(payload, run), actor: run.triggering_actor?.login ?? run.actor?.login }),
    }
  }

  if (event === "check_suite") {
    const decoded = decodeCheckSuite(payload["check_suite"])
    if (Option.isNone(decoded)) return null
    const suite = decoded.value
    return {
      action,
      conclusion: suite.conclusion,
      branch: suite.head_branch,
      workflow: undefined,
      summary: summarize({
        suiteId: suite.id,
        conclusion: suite.conclusion,
        branch: suite.head_branch,
        sha: suite.head_sha,
        pullRequests: pullRequestSummaries(repository?.["id"], suite.pull_requests),
      }),
    }
  }

  if (event === "check_run") {
    const decoded = decodeCheckRun(payload["check_run"])
    if (Option.isNone(decoded)) return null
    const check = decoded.value
    return {
      action,
      conclusion: check.conclusion,
      branch: check.check_suite?.head_branch,
      workflow: check.name,
      summary: summarize({
        checkRunId: check.id,
        conclusion: check.conclusion,
        branch: check.check_suite?.head_branch,
        sha: check.head_sha,
        url: check.html_url,
      }),
    }
  }

  const ofRef = event === "push" || event === "workflow_dispatch"
  return {
    action,
    conclusion: undefined,
    branch: ofRef
      ? stripBranchPrefix(stringField(payload, "ref"))
      : stringField(asRecord(asRecord(payload["pull_request"])?.["base"]), "ref"),
    workflow: workflowNameFrom(payload),
    summary: summarize(fieldsWithoutOutsideText(event, payload)),
  }
}

const matchesAllowed = (allowed: ReadonlyArray<string> | undefined, actual: string | null | undefined) =>
  allowed === undefined || (actual != null && allowed.includes(actual))

const mismatchOf = (filter: GitHubWebhookFilter, event: string, extracted: GitHubExtracted) => {
  if (extracted.action !== undefined && !matchesAllowed(filter.actions, extracted.action)) return "action_mismatch"
  if (hasGitHubConclusion(event) && !matchesAllowed(filter.conclusions, extracted.conclusion)) {
    return "conclusion_mismatch"
  }
  if (!matchesAllowed(filter.branches, extracted.branch)) return "branch_mismatch"
  const namesWorkflow = extracted.workflow !== undefined || hasGitHubConclusion(event)
  if (namesWorkflow && !matchesAllowed(filter.workflows, extracted.workflow)) return "workflow_mismatch"
  return null
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const evaluateGitHub = (filter: GitHubWebhookFilter | null, event: string, rawBody: string): WebhookEvaluation => {
  if (filter !== null && !filter.events.includes(event)) return { kind: "ignore", reason: "event_mismatch" }
  const parsed = parseJson(rawBody)
  if (parsed === undefined) return { kind: "invalid", error: "invalid_json" }
  const record = asRecord(parsed)
  if (record === null) return { kind: "invalid", error: "invalid_payload" }

  const extracted = extractGitHub(event, record)
  if (extracted === null) return { kind: "invalid", error: "invalid_payload" }
  const mismatch = filter === null ? null : mismatchOf(filter, event, extracted)
  if (mismatch !== null) return { kind: "ignore", reason: mismatch }
  const origin = originOf(event, record)
  if (origin !== "repository") {
    return { kind: "ignore", reason: origin === "fork" ? "fork_repository" : "unproven_origin" }
  }
  return { kind: "deliver", payload: JSON.stringify(extracted.summary) }
}

export const githubEvent = (headers: Readonly<Record<string, string | undefined>>) =>
  headers["x-github-event"]?.trim() || undefined

export const isGitHubPing = (headers: Readonly<Record<string, string | undefined>>) => githubEvent(headers) === "ping"

const formPayload = (body: string) =>
  body.startsWith("payload=") ? (new URLSearchParams(body).get("payload") ?? body) : body

const jsonBody = (headers: Readonly<Record<string, string | undefined>>, body: string) => {
  const isForm = headers["content-type"]?.toLowerCase().startsWith("application/x-www-form-urlencoded") ?? false
  return isForm ? formPayload(body) : body
}

const isGitHubBody = (body: string) => {
  const record = asRecord(parseJson(formPayload(body)))
  return (
    loginOf(record?.["sender"]) !== undefined || stringField(asRecord(record?.["repository"]), "node_id") !== undefined
  )
}

export const evaluateWebhook = (
  filter: RoutineWebhookFilter | null,
  headers: Readonly<Record<string, string | undefined>>,
  body: string,
  signedBodyOnly = true,
): WebhookEvaluation => {
  if (isGitHubPing(headers)) return { kind: "ignore", reason: "github_ping", pong: true }
  const event = githubEvent(headers)
  if (event !== undefined) return evaluateGitHub(filter, event, jsonBody(headers, body))
  if (filter !== null) return { kind: "ignore", reason: "event_mismatch" }
  if (signedBodyOnly && isGitHubBody(body)) return { kind: "ignore", reason: "event_missing" }
  return { kind: "deliver", payload: body.trim() === "" ? null : body }
}

import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { RpcMethods } from "../../../shared/contract.ts"
import { type GitHubWebhookFilter, Routine } from "../../../shared/domain.ts"
import { evaluateWebhook } from "./webhookFilter.ts"

const ciMainFailure: GitHubWebhookFilter = {
  kind: "github",
  events: ["workflow_run"],
  actions: ["completed"],
  conclusions: ["failure"],
  branches: ["main"],
}

const workflowRunBody = (
  overrides: {
    action?: string
    conclusion?: string | null
    branch?: string
    workflow?: string
    headRepository?: string
  } = {},
) =>
  JSON.stringify({
    action: overrides.action ?? "completed",
    repository: { full_name: "hinadev-ai/hinacode", forks_url: "https://api.github.com/unused" },
    workflow_run: {
      id: 123456,
      name: overrides.workflow ?? "CI",
      run_number: 42,
      run_attempt: 1,
      event: "push",
      status: "completed",
      conclusion: overrides.conclusion === undefined ? "failure" : overrides.conclusion,
      head_branch: overrides.branch ?? "main",
      head_sha: "abc123def",
      html_url: "https://github.com/hinadev-ai/hinacode/actions/runs/123456",
      actor: { login: "octocat" },
      head_commit: { message: "fix(remote): retry cleanly" },
      head_repository: { full_name: overrides.headRepository ?? "hinadev-ai/hinacode" },
      pull_requests: [],
    },
  })

describe("evaluateWebhook", () => {
  it("answers pong for GitHub ping events even without a filter", () => {
    expect(evaluateWebhook(null, { "x-github-event": "ping" }, '{"zen":"Keep it logically awesome."}')).toEqual({
      kind: "ignore",
      reason: "github_ping",
      pong: true,
    })
    expect(evaluateWebhook(ciMainFailure, { "x-github-event": "ping" }, "{}")).toEqual({
      kind: "ignore",
      reason: "github_ping",
      pong: true,
    })
  })

  it("delivers raw body unchanged when no filter is set", () => {
    expect(evaluateWebhook(null, {}, '{"hello":"world"}')).toEqual({
      kind: "deliver",
      payload: '{"hello":"world"}',
    })
    expect(evaluateWebhook(null, {}, "   ")).toEqual({
      kind: "deliver",
      payload: null,
    })
  })

  it("reads the payload field of a GitHub form delivery, and leaves other form bodies alone", () => {
    const form = { "content-type": "application/x-www-form-urlencoded" }
    const body = new URLSearchParams({ payload: workflowRunBody({ workflow: "Build & test + lint" }) }).toString()
    const matched = evaluateWebhook(ciMainFailure, { ...form, "x-github-event": "workflow_run" }, body)
    expect(matched.kind).toBe("deliver")
    if (matched.kind === "deliver") {
      expect(JSON.parse(matched.payload!)).toMatchObject({ workflow: "Build & test + lint", runId: 123456 })
    }
    expect(evaluateWebhook(null, { ...form, "x-github-event": "push" }, "payload=%7B%22a%22%3A1%7D")).toEqual({
      kind: "deliver",
      payload: '{"a":1}',
    })
    expect(evaluateWebhook(null, form, "payload=%7B%7D")).toEqual({ kind: "deliver", payload: "payload=%7B%7D" })
    expect(evaluateWebhook(null, form, "Extra context")).toEqual({ kind: "deliver", payload: "Extra context" })
  })

  it("ignores non-matching GitHub events, actions, conclusions, branches, forks and workflows", () => {
    expect(evaluateWebhook(ciMainFailure, {}, workflowRunBody())).toEqual({
      kind: "ignore",
      reason: "event_mismatch",
    })
    expect(evaluateWebhook(ciMainFailure, { "x-github-event": "push" }, workflowRunBody())).toEqual({
      kind: "ignore",
      reason: "event_mismatch",
    })
    expect(
      evaluateWebhook(ciMainFailure, { "x-github-event": "workflow_run" }, workflowRunBody({ action: "in_progress" })),
    ).toEqual({
      kind: "ignore",
      reason: "action_mismatch",
    })
    expect(
      evaluateWebhook(ciMainFailure, { "x-github-event": "workflow_run" }, workflowRunBody({ conclusion: "success" })),
    ).toEqual({
      kind: "ignore",
      reason: "conclusion_mismatch",
    })
    expect(
      evaluateWebhook(ciMainFailure, { "x-github-event": "workflow_run" }, workflowRunBody({ branch: "feat/other" })),
    ).toEqual({
      kind: "ignore",
      reason: "branch_mismatch",
    })
    expect(
      evaluateWebhook(
        ciMainFailure,
        { "x-github-event": "workflow_run" },
        workflowRunBody({ branch: "main", headRepository: "attacker/hinacode" }),
      ),
    ).toEqual({
      kind: "ignore",
      reason: "fork_repository",
    })
    expect(
      evaluateWebhook(
        { ...ciMainFailure, workflows: ["CI"] },
        { "x-github-event": "workflow_run" },
        workflowRunBody({ workflow: "Release" }),
      ),
    ).toEqual({
      kind: "ignore",
      reason: "workflow_mismatch",
    })
  })

  it("delivers a concise summary when a GitHub workflow_run matches", () => {
    const result = evaluateWebhook(ciMainFailure, { "x-github-event": "workflow_run" }, workflowRunBody())
    expect(result.kind).toBe("deliver")
    if (result.kind !== "deliver") throw new Error("expected deliver")
    expect(JSON.parse(result.payload!)).toStrictEqual({
      event: "workflow_run",
      action: "completed",
      repository: "hinadev-ai/hinacode",
      workflow: "CI",
      runId: 123456,
      runNumber: 42,
      runAttempt: 1,
      triggerEvent: "push",
      conclusion: "failure",
      branch: "main",
      sha: "abc123def",
      commitMessage: "fix(remote): retry cleanly",
      actor: "octocat",
      url: "https://github.com/hinadev-ai/hinacode/actions/runs/123456",
    })
  })

  const suitePullRequest = (headRepositoryId: number) => ({
    number: 7,
    head: { ref: "main", sha: "deadbeef", repo: { id: headRepositoryId, name: "hinacode" } },
    base: { ref: "release", sha: "cafe", repo: { id: 1, name: "hinacode" } },
  })

  const checkBody = (event: "check_run" | "check_suite", pullRequests: ReadonlyArray<unknown>) => {
    const suite = {
      id: 5,
      conclusion: "failure",
      head_branch: "main",
      head_sha: "deadbeef",
      pull_requests: pullRequests,
    }
    return JSON.stringify({
      action: "completed",
      repository: { id: 1, full_name: "hinadev-ai/hinacode" },
      ...(event === "check_suite"
        ? { check_suite: suite }
        : {
            check_run: {
              id: 99,
              name: "test (1/3)",
              conclusion: "failure",
              head_sha: "deadbeef",
              html_url: "https://github.com/hinadev-ai/hinacode/runs/99",
              pull_requests: pullRequests,
              check_suite: suite,
            },
          }),
    })
  }

  it.each(["check_run", "check_suite"] as const)(
    "passes a %s through a branch filter only with a proven origin",
    (event) => {
      const filter: GitHubWebhookFilter = { ...ciMainFailure, events: [event] }
      const evaluate = (pullRequests: ReadonlyArray<unknown>) =>
        evaluateWebhook(filter, { "x-github-event": event }, checkBody(event, pullRequests))

      expect(evaluate([])).toEqual({ kind: "ignore", reason: "unproven_origin" })
      expect(evaluate([suitePullRequest(2)])).toEqual({ kind: "ignore", reason: "fork_repository" })
      expect(evaluate([suitePullRequest(1), suitePullRequest(2)])).toEqual({
        kind: "ignore",
        reason: "fork_repository",
      })
      expect(evaluate([suitePullRequest(1)]).kind).toBe("deliver")
      expect(
        evaluateWebhook({ kind: "github", events: [event] }, { "x-github-event": event }, checkBody(event, [])).kind,
      ).toBe("deliver")
    },
  )

  it("ignores a workflow_run on a filtered branch when GitHub names no head repository", () => {
    const body = JSON.parse(workflowRunBody()) as { workflow_run: Record<string, unknown> }
    body.workflow_run["head_repository"] = null
    expect(evaluateWebhook(ciMainFailure, { "x-github-event": "workflow_run" }, JSON.stringify(body))).toEqual({
      kind: "ignore",
      reason: "unproven_origin",
    })
  })

  it("supports check_run, push and workflow_dispatch with string workflow", () => {
    const checkRun = evaluateWebhook(
      { kind: "github", events: ["check_run"], actions: ["completed"], conclusions: ["failure"], branches: ["main"] },
      { "x-github-event": "check_run" },
      checkBody("check_run", [suitePullRequest(1)]),
    )
    expect(checkRun.kind).toBe("deliver")
    if (checkRun.kind === "deliver") {
      expect(JSON.parse(checkRun.payload!)).toMatchObject({
        event: "check_run",
        checkRunId: 99,
        name: "test (1/3)",
        branch: "main",
      })
    }

    const push = evaluateWebhook(
      { kind: "github", events: ["push"], branches: ["main"] },
      { "x-github-event": "push" },
      JSON.stringify({ ref: "refs/heads/main" }),
    )
    expect(push.kind).toBe("deliver")

    const dispatch = evaluateWebhook(
      { kind: "github", events: ["workflow_dispatch"], branches: ["main"], workflows: [".github/workflows/ci.yml"] },
      { "x-github-event": "workflow_dispatch" },
      JSON.stringify({ ref: "refs/heads/main", workflow: ".github/workflows/ci.yml" }),
    )
    expect(dispatch).toEqual({
      kind: "deliver",
      payload: JSON.stringify({ ref: "refs/heads/main", workflow: ".github/workflows/ci.yml" }),
    })
  })

  it("returns invalid for malformed JSON or non-object payloads when a GitHub filter is configured", () => {
    expect(evaluateWebhook(ciMainFailure, { "x-github-event": "workflow_run" }, "not-json")).toEqual({
      kind: "invalid",
      error: "invalid_json",
    })
    expect(evaluateWebhook(ciMainFailure, { "x-github-event": "workflow_run" }, "[]")).toEqual({
      kind: "invalid",
      error: "invalid_payload",
    })
  })

  it.each(["workflow_run", "check_suite", "check_run"])("refuses a %s without the run it names", (event) => {
    const filter: GitHubWebhookFilter = { kind: "github", events: [event] }
    for (const body of ["{}", JSON.stringify({ [event]: {} })]) {
      expect(evaluateWebhook(filter, { "x-github-event": event }, body)).toEqual({
        kind: "invalid",
        error: "invalid_payload",
      })
    }
  })

  it("decodes older machine Routine and routines.webhook responses missing new fields", () => {
    const routine = Schema.decodeUnknownSync(Routine)({
      id: "r1",
      projectId: "p1",
      name: "Old cloud routine",
      enabled: true,
      prompt: "Check status",
      provider: "claude",
      model: "",
      effort: null,
      workspace: "local",
      schedule: null,
      nextRunAt: null,
      lastRun: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    })
    expect(routine.webhookFilter).toBeNull()

    const webhook = Schema.decodeUnknownSync(RpcMethods["routines.webhook"].response)({
      url: "http://127.0.0.1:48080/hooks/routines/r1",
      hasSecret: true,
      listenError: null,
    })
    expect(webhook.relayUrl).toBeNull()
  })
})

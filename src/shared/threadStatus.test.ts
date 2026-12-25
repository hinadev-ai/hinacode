import { expect, it } from "vitest"
import type { AgentEvent } from "./agent.ts"
import { inboxGroup, openChecks, outcomeOf, projectGroup, pullRequestAttention, rowState } from "./threadStatus.ts"

it("shows an unopened result only on an idle thread", () => {
  expect(rowState("idle", false, "completed", undefined)).toBe("unseen_completed")
  expect(rowState("idle", false, "failed", undefined)).toBe("unseen_failed")
  expect(rowState("idle", false, undefined, undefined)).toBe("idle")
  expect(rowState("running", false, "completed", undefined)).toBe("running")
})

it("shows a pull request waiting on the developer after the thread's own status and unopened result", () => {
  expect(rowState("idle", false, undefined, "checksFailing")).toBe("pr_checksFailing")
  expect(rowState("idle", false, "completed", "checksFailing")).toBe("unseen_completed")
  expect(rowState("awaiting_approval", false, undefined, "conflicting")).toBe("awaiting_approval")
  expect(rowState("archived", false, undefined, "conflicting")).toBe("archived")
})

it("shows background work instead of a finished turn, but not instead of a failed one", () => {
  expect(rowState("idle", true, "completed", undefined)).toBe("background")
  expect(rowState("idle", true, undefined, "checksFailing")).toBe("background")
  expect(rowState("idle", true, "failed", undefined)).toBe("unseen_failed")
  expect(rowState("running", true, undefined, undefined)).toBe("running")
})

const fine = { status: "open", checks: "passing", review: null, mergeable: "mergeable" } as const

it("names the most urgent reason across a thread's open pull requests", () => {
  expect(pullRequestAttention([fine, undefined])).toBeUndefined()
  expect(pullRequestAttention([{ ...fine, review: "changesRequested" }])).toBe("changesRequested")
  expect(pullRequestAttention([{ ...fine, status: "draft", checks: "failing" }])).toBe("checksFailing")
  expect(
    pullRequestAttention([
      { ...fine, checks: "failing", review: "changesRequested" },
      { ...fine, mergeable: "conflicting" },
    ]),
  ).toBe("conflicting")
})

it("ignores a merged or closed pull request", () => {
  expect(pullRequestAttention([{ ...fine, status: "merged", checks: "failing" }])).toBeUndefined()
  expect(pullRequestAttention([{ ...fine, status: "closed", mergeable: "conflicting" }])).toBeUndefined()
})

it("marks a finished or failed turn, not a limited one", () => {
  expect(outcomeOf({ type: "turn_completed" } as AgentEvent)).toBe("completed")
  expect(outcomeOf({ type: "turn_failed", message: "boom" } as AgentEvent)).toBe("failed")
  expect(outcomeOf({ type: "turn_failed", message: "Interrupted", stopped: true } as AgentEvent)).toBeUndefined()
  expect(outcomeOf({ type: "turn_limited" } as AgentEvent)).toBeUndefined()
  expect(outcomeOf({ type: "text_delta", text: "hi" } as AgentEvent)).toBeUndefined()
})

it("shows checks only while the pull request is open or a draft", () => {
  expect(openChecks({ status: "open", checks: "failing" })).toBe("failing")
  expect(openChecks({ status: "draft", checks: "pending" })).toBe("pending")
  expect(openChecks({ status: "merged", checks: "failing" })).toBeNull()
  expect(openChecks(undefined)).toBeNull()
})

it("groups a thread in the inbox by whether it settled, unless it is archived or working", () => {
  const settledAt = "2026-11-03T00:00:00.000Z"
  expect(inboxGroup("archived", null)).toBe("archived")
  expect(inboxGroup("running", settledAt)).toBe("ready")
  expect(inboxGroup("background", settledAt)).toBe("ready")
  expect(inboxGroup("idle", null)).toBe("ready")
  expect(inboxGroup("idle", settledAt)).toBe("settled")
  expect(inboxGroup("pr_conflicting", settledAt)).toBe("settled")
})

it("groups a project's threads by what they need, with a finished turn apart from a blocked one", () => {
  const settledAt = "2026-11-03T00:00:00.000Z"
  expect(projectGroup("running", null, [])).toBe("working")
  expect(projectGroup("background", settledAt, [])).toBe("working")
  expect(projectGroup("awaiting_approval", null, [])).toBe("needsYou")
  expect(projectGroup("limited", null, [])).toBe("needsYou")
  expect(projectGroup("pr_checksFailing", null, [])).toBe("needsYou")
  expect(projectGroup("unseen_completed", null, [])).toBe("finished")
  expect(projectGroup("idle", null, [])).toBe("finished")
  expect(projectGroup("interrupted", settledAt, [])).toBe("settled")
})

it("puts a finished thread up for review while it has an open pull request that needs no fix", () => {
  const settledAt = "2026-11-03T00:00:00.000Z"
  const open = { status: "open", checks: "pending", review: null, mergeable: "mergeable" } as const
  const merged = { ...open, status: "merged" } as const
  expect(projectGroup("idle", null, [open])).toBe("review")
  expect(projectGroup("unseen_completed", null, [merged, open])).toBe("review")
  expect(projectGroup("running", null, [open])).toBe("working")
  expect(projectGroup("awaiting_approval", null, [open])).toBe("needsYou")
  expect(projectGroup("unseen_completed", null, [{ ...open, checks: "failing" }])).toBe("needsYou")
  expect(projectGroup("idle", null, [{ ...open, status: "draft" }])).toBe("finished")
  expect(projectGroup("idle", null, [merged, undefined])).toBe("finished")
  expect(projectGroup("idle", settledAt, [open])).toBe("settled")
})

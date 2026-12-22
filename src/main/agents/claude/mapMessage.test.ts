import type { SDKBackgroundTasksChangedMessage, SDKMessage, SDKResultSuccess } from "@anthropic-ai/claude-agent-sdk"
import { describe, expect, test } from "@effect/vitest"
import type { AgentEvent } from "../../../shared/agent.ts"
import { backgroundTasksOf, isTerminal, mapMessage, resetTurnLimits, type MapState } from "./mapMessage.ts"
import { orgSpendLimitMessage, usageLimitAssistant, rejectedRateLimit } from "./fixtures/usageLimit.ts"
import { signedOut, signedOutMessage } from "./fixtures/transcript.ts"

const newState = (): MapState => ({
  pendingEdits: new Map(),
  subagents: new Map(),
  subagentRequests: new Map(),
  lastRequest: null,
  provider: "claude",
  home: null,
  model: "claude-opus-5-5",
  limitMessage: null,
  limitResetAt: null,
  signedOut: false,
})

const limitResult: SDKResultSuccess = {
  type: "result",
  subtype: "success",
  is_error: true,
  result: "You've hit your limit · resets 3pm (Asia/Tokyo)",
  duration_ms: 0,
  duration_api_ms: 0,
  num_turns: 1,
  stop_reason: null,
  total_cost_usd: 0,
  usage: {
    input_tokens: 0,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
    service_tier: "standard",
    cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
    inference_geo: "not_available",
    iterations: [],
    speed: "standard",
    fallback_credit: null,
    output_tokens_details: { thinking_tokens: 0 },
  },
  modelUsage: {},
  permission_denials: [],
  uuid: "8f571b36-b6a9-4e80-a63c-d04254c94f29",
  session_id: "limit-session",
}

describe("mapMessage sign-in failures", () => {
  const now = "2026-11-04T10:00:00.000Z"
  const sdkMessages = signedOut().flatMap((step) => (step.type === "sdk" ? [step.message] : []))
  const terminal = (state: MapState) => sdkMessages.flatMap((message) => mapMessage(message, state, now)).at(-1)

  test("tells the developer which command signs the CLI back in", () => {
    expect(terminal(newState())).toEqual({
      type: "turn_failed",
      message: signedOutMessage,
      signedOut: true,
      loginCommand: "claude auth login",
    })
  })

  test("leaves the sign-in to the docs when another provider serves the model", () => {
    expect(terminal({ ...newState(), model: "kimi-k2.6" })).toEqual({
      type: "turn_failed",
      message: signedOutMessage,
      signedOut: true,
    })
  })

  test("signs in to the thread's own account", () => {
    const home = { dir: "/Users/me/Claude Work", binary: "/opt/claude" }
    expect(terminal({ ...newState(), home })).toMatchObject({
      loginCommand: "CLAUDE_CONFIG_DIR='/Users/me/Claude Work' /opt/claude auth login",
    })
  })

  test("forgets the sign-in failure once the turn ends", () => {
    const state = newState()
    terminal(state)
    expect(mapMessage({ ...limitResult, result: "Server overloaded" }, state, now)).toEqual([
      { type: "turn_failed", message: "Server overloaded" },
    ])
  })
})

describe("mapMessage usage limits", () => {
  test("reports an exhausted account as limited and preserves its explanation", () => {
    expect(mapMessage(limitResult, newState(), "2026-10-12T10:00:00.000Z")).toEqual([
      { type: "turn_limited", limit: { kind: "usage", message: limitResult.result, reset: null } },
    ])
  })

  test("does not classify unrelated failures or successful prose as account limits", () => {
    const now = "2026-10-12T10:00:00.000Z"
    for (const result of ["Invalid API key", "Server overloaded", "Tool exceeded its output limit"]) {
      expect(mapMessage({ ...limitResult, result }, newState(), now)).toEqual([
        { type: "turn_failed", message: result },
      ])
    }
    expect(mapMessage({ ...limitResult, is_error: false }, newState(), now)[0]?.type).toBe("turn_completed")
  })

  test("reports an API error by its message, not its JSON body", () => {
    const now = "2026-10-12T10:00:00.000Z"
    const overloaded = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'
    expect(mapMessage({ ...limitResult, result: overloaded }, newState(), now)).toEqual([
      { type: "turn_failed", message: "API Error: 529 Overloaded" },
    ])
    expect(mapMessage({ ...limitResult, result: "API Error: 500 {not json" }, newState(), now)).toEqual([
      { type: "turn_failed", message: "API Error: 500 {not json" },
    ])
  })

  test("uses a structured rejection for opaque failures and clears it before the next turn", () => {
    const state = newState()
    const now = "2026-10-12T10:00:00.000Z"
    const rejected: SDKMessage = {
      type: "rate_limit_event",
      rate_limit_info: { status: "rejected", rateLimitType: "five_hour", overageStatus: "rejected" },
      uuid: limitResult.uuid,
      session_id: limitResult.session_id,
    }
    expect(mapMessage(rejected, state, now)).toEqual([])
    const events = mapMessage({ ...limitResult, result: "Request unavailable" }, state, now)
    expect(events).toEqual([
      { type: "turn_limited", limit: { kind: "usage", message: "Request unavailable", reset: null } },
    ])
    expect(events.every(isTerminal)).toBe(true)
    expect(mapMessage({ ...limitResult, result: "Invalid API key" }, state, now)[0]?.type).toBe("turn_failed")
  })

  test("ignores warnings and subscription limits covered by extra usage", () => {
    const now = "2026-10-12T10:00:00.000Z"
    for (const rate_limit_info of [
      { status: "allowed_warning" },
      { status: "rejected", overageStatus: "allowed" },
      { status: "rejected", isUsingOverage: true },
    ] satisfies Array<Extract<SDKMessage, { type: "rate_limit_event" }>["rate_limit_info"]>) {
      const state = newState()
      mapMessage({ type: "rate_limit_event", rate_limit_info, uuid: limitResult.uuid, session_id: "s" }, state, now)
      expect(mapMessage({ ...limitResult, result: "Invalid API key" }, state, now)[0]?.type).toBe("turn_failed")
    }
  })

  test("a successful turn after a rejection remains successful", () => {
    const state = newState()
    state.limitMessage = "Claude usage limit reached"
    expect(mapMessage({ ...limitResult, is_error: false }, state, "2026-10-12T10:00:00.000Z")[0]?.type).toBe(
      "turn_completed",
    )
    expect(state.limitMessage).toBeNull()
  })

  test("classifies a final HTTP 429 without depending on the message text", () => {
    expect(
      mapMessage({ ...limitResult, api_error_status: 429, result: "Request rejected" }, newState(), "now"),
    ).toEqual([{ type: "turn_limited", limit: { kind: "usage", message: "Request rejected", reset: null } }])
  })

  test("keeps the structured usage reset time for scheduling", () => {
    const state = newState()
    mapMessage(rejectedRateLimit, state, "now")
    mapMessage(usageLimitAssistant, state, "now")
    expect(mapMessage(limitResult, state, "now")).toEqual([
      {
        type: "turn_limited",
        limit: {
          kind: "usage",
          message: limitResult.result,
          reset: { at: "2026-10-12T06:00:00.000Z", autoResume: false },
        },
      },
    ])
  })

  test("the recorded org spend error keeps the session reset for resuming", () => {
    const state = newState()
    mapMessage(rejectedRateLimit, state, "now")
    const assistant: SDKMessage = {
      ...usageLimitAssistant,
      message: {
        ...usageLimitAssistant.message,
        content: [{ type: "text", text: orgSpendLimitMessage, citations: [] }],
      },
    }
    expect(mapMessage(assistant, state, "now")).toEqual([])
    expect(mapMessage({ ...limitResult, result: orgSpendLimitMessage }, state, "now")).toEqual([
      {
        type: "turn_limited",
        limit: {
          kind: "org_spend",
          message: orgSpendLimitMessage,
          reset: { at: "2026-10-12T06:00:00.000Z", autoResume: false },
        },
      },
    ])
    expect(
      mapMessage({ ...limitResult, result: `Error: ${orgSpendLimitMessage}` }, newState(), "now")[0],
    ).toMatchObject({
      type: "turn_limited",
      limit: { kind: "org_spend" },
    })
  })

  test("a subagent rate error does not mark an unrelated parent failure as limited", () => {
    const state = newState()
    mapMessage({ ...usageLimitAssistant, parent_tool_use_id: "subagent-tool" }, state, "now")
    expect(mapMessage({ ...limitResult, result: "Invalid API key" }, state, "now")[0]?.type).toBe("turn_failed")
  })

  test("discarding an aborted result clears its rejection before the next response", () => {
    const state = newState()
    mapMessage(rejectedRateLimit, state, "now")
    mapMessage(usageLimitAssistant, state, "now")
    resetTurnLimits(state)
    expect(mapMessage({ ...limitResult, result: "Invalid API key" }, state, "now")).toEqual([
      { type: "turn_failed", message: "Invalid API key" },
    ])
  })
})

const started = {
  type: "system",
  subtype: "task_started",
  task_id: "abf6bab06dbff9ec1",
  run_id: "0mv4lslyh-4932a595",
  tool_use_id: "toolu_01DoGmNCXkV2M8SMNaE7E3XJ",
  description: "Count repo files",
  subagent_type: "general-purpose",
  is_backgrounded: false,
  spawn_depth: 1,
  task_type: "local_agent",
  prompt: "Count the files tracked by git.",
  uuid: "9f45d928-a60f-4059-a87f-38cc4f3cd90d",
  session_id: "ba5016ca-1ee2-487b-8b1c-bc680f339ec3",
} as const satisfies SDKMessage

const progress = {
  type: "system",
  subtype: "task_progress",
  task_id: "abf6bab06dbff9ec1",
  run_id: "0mv4lslyh-4932a595",
  tool_use_id: "toolu_01DoGmNCXkV2M8SMNaE7E3XJ",
  description: "Running Count git-tracked files in the agents-tab worktree",
  subagent_type: "general-purpose",
  usage: { total_tokens: 12515, tool_uses: 1, duration_ms: 1284 },
  last_tool_name: "Bash",
  uuid: "0bd625f0-48ff-4dab-b059-060ca8813e39",
  session_id: "ba5016ca-1ee2-487b-8b1c-bc680f339ec3",
} as const satisfies SDKMessage

const notification = {
  type: "system",
  subtype: "task_notification",
  task_id: "abf6bab06dbff9ec1",
  run_id: "0mv4lslyh-4932a595",
  tool_use_id: "toolu_01DoGmNCXkV2M8SMNaE7E3XJ",
  status: "completed",
  output_file: "/private/tmp/claude-501/tasks/abf6bab06dbff9ec1.output",
  summary: "The worktree tracks 218 files.",
  usage: { total_tokens: 14310, tool_uses: 1, duration_ms: 2507 },
  uuid: "b0134252-83f3-4fac-a686-07a780d63e16",
  session_id: "ba5016ca-1ee2-487b-8b1c-bc680f339ec3",
} as const satisfies SDKMessage

const subagentOf = (events: ReadonlyArray<AgentEvent>) => {
  expect(events).toHaveLength(1)
  const [event] = events
  if (event?.type !== "subagent_updated") throw new Error(`expected subagent_updated, got ${event?.type}`)
  return event.subagent
}

const toolUse = (parentToolUseId: string | null, id: string) =>
  ({
    type: "assistant",
    parent_tool_use_id: parentToolUseId,
    message: {
      model: "claude-opus-4-7",
      content: [{ type: "tool_use", id, name: "Bash", input: { command: "git ls-files | wc -l" } }],
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  }) as unknown as SDKMessage

describe("mapMessage sub-agent tasks", () => {
  test("follows a sub-agent from start through progress to its final summary", () => {
    const state = newState()

    expect(subagentOf(mapMessage(started, state, "2026-10-12T10:00:00.000Z"))).toEqual({
      id: "abf6bab06dbff9ec1",
      model: "claude-opus-5-5",
      label: "Count repo files",
      callId: "toolu_01DoGmNCXkV2M8SMNaE7E3XJ",
      status: "running",
      summary: null,
      lastTool: null,
      toolUses: 0,
      tokens: 0,
      startedAt: "2026-10-12T10:00:00.000Z",
      endedAt: null,
    })

    expect(subagentOf(mapMessage(progress, state, "2026-10-12T10:00:01.000Z"))).toMatchObject({
      status: "running",
      summary: "Running Count git-tracked files in the agents-tab worktree",
      lastTool: "Bash",
      toolUses: 1,
      tokens: 12515,
    })

    expect(subagentOf(mapMessage(notification, state, "2026-10-12T10:00:03.000Z"))).toMatchObject({
      label: "Count repo files",
      status: "completed",
      summary: "The worktree tracks 218 files.",
      lastTool: "Bash",
      tokens: 14310,
      startedAt: "2026-10-12T10:00:00.000Z",
      endedAt: "2026-10-12T10:00:03.000Z",
    })
  })

  test("records the model and effort the Agent call asked for", () => {
    const state = newState()
    mapMessage(
      {
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          model: "claude-opus-5-5",
          content: [
            {
              type: "tool_use",
              id: started.tool_use_id,
              name: "Agent",
              input: { description: started.description, prompt: started.prompt, model: "sonnet", effort: "low" },
            },
          ],
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      } as unknown as SDKMessage,
      state,
      "2026-10-12T10:00:00.000Z",
    )
    expect(subagentOf(mapMessage(started, state, "2026-10-12T10:00:00.000Z"))).toMatchObject({
      model: "sonnet",
      effort: "low",
    })
  })

  test("prefers the progress summary and keeps a failed or stopped status", () => {
    const state = newState()
    mapMessage(started, state, "2026-10-12T10:00:00.000Z")
    const summarized = mapMessage({ ...progress, summary: "Counting tracked files" }, state, "2026-10-12T10:00:01.000Z")
    expect(subagentOf(summarized).summary).toBe("Counting tracked files")
    const stopped = mapMessage(
      { ...notification, status: "stopped" as const, summary: "" },
      state,
      "2026-10-12T10:00:02.000Z",
    )
    expect(subagentOf(stopped)).toMatchObject({ status: "stopped", summary: "Counting tracked files" })
  })

  test("keeps the progress summary when a stopped sub-agent's report only repeats its task", () => {
    const state = newState()
    mapMessage(started, state, "2026-10-12T10:00:00.000Z")
    mapMessage({ ...progress, summary: "Counting tracked files" }, state, "2026-10-12T10:00:01.000Z")
    const stopped = mapMessage(
      { ...notification, status: "stopped" as const, summary: started.description },
      state,
      "2026-10-12T10:00:02.000Z",
    )
    expect(subagentOf(stopped)).toMatchObject({ status: "stopped", summary: "Counting tracked files" })
  })

  test("tags the sub-agent's tool calls with the call that spawned it", () => {
    const state = newState()
    const spawner = subagentOf(mapMessage(started, state, "2026-10-12T10:00:00.000Z"))

    expect(mapMessage(toolUse(spawner.callId, "toolu_child"), state, "now")).toEqual([
      {
        type: "tool_call_started",
        callId: "toolu_child",
        name: "Bash",
        input: { command: "git ls-files | wc -l" },
        parentCallId: "toolu_01DoGmNCXkV2M8SMNaE7E3XJ",
      },
    ])
    expect(mapMessage(toolUse(null, "toolu_main"), state, "now")[0]).not.toHaveProperty("parentCallId")
  })

  test("ignores shells, housekeeping tasks and progress for tasks it never saw start", () => {
    const state = newState()
    const now = "2026-10-12T10:00:00.000Z"
    expect(mapMessage({ ...started, task_type: "local_bash" }, state, now)).toEqual([])
    expect(mapMessage({ ...started, ambient: true }, state, now)).toEqual([])
    expect(mapMessage({ ...started, skip_transcript: true }, state, now)).toEqual([])
    expect(mapMessage(progress, state, now)).toEqual([])
    expect(mapMessage(notification, state, now)).toEqual([])
  })
})

const assistantWithUsage = (parentToolUseId: string | null, usage: Record<string, number>) =>
  ({
    type: "assistant",
    parent_tool_use_id: parentToolUseId,
    message: { model: "claude-opus-4-7", content: [{ type: "text", text: "ok" }], usage },
    uuid: "c1f4f8b2-1a7e-4c55-9d3e-0f4a1b2c3d4e",
    session_id: "ba5016ca-1ee2-487b-8b1c-bc680f339ec3",
  }) as unknown as SDKMessage

const successResult = (modelUsage: Record<string, { contextWindow: number }>) =>
  ({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "done",
    total_cost_usd: 0.5,
    usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 },
    modelUsage,
  }) as unknown as SDKMessage

const completedUsage = (events: ReadonlyArray<AgentEvent>) => {
  const [event] = events
  if (event?.type !== "turn_completed") throw new Error(`expected turn_completed, got ${event?.type}`)
  return event.usage
}

const snapshot = (tasks: SDKBackgroundTasksChangedMessage["tasks"]): SDKBackgroundTasksChangedMessage => ({
  type: "system",
  subtype: "background_tasks_changed",
  tasks,
  uuid: "00000000-0000-4000-8000-000000000000",
  session_id: "session",
})

describe("backgroundTasksOf", () => {
  test("lists shells and workflows, but not sub-agents or ambient watchers", () => {
    const tasks = backgroundTasksOf(
      snapshot([
        { task_id: "b1", task_type: "local_bash", description: "pnpm dev" },
        { task_id: "a1", task_type: "local_agent", subagent_type: "Explore", description: "Find the router" },
        { task_id: "m1", task_type: "monitor_mcp", description: "Watch CI", ambient: true },
        { task_id: "w1", task_type: "local_workflow", description: "review-changes" },
        { task_id: "x1", task_type: "mcp_task", description: "Render video" },
      ]),
      [],
      "2026-10-23T10:00:00.000Z",
    )
    expect(tasks).toStrictEqual([
      { id: "b1", kind: "shell", label: "pnpm dev", startedAt: "2026-10-23T10:00:00.000Z" },
      { id: "w1", kind: "workflow", label: "review-changes", startedAt: "2026-10-23T10:00:00.000Z" },
      { id: "x1", kind: "other", label: "Render video", startedAt: "2026-10-23T10:00:00.000Z" },
    ])
  })

  test("keeps when a task was first seen across later snapshots", () => {
    const first = backgroundTasksOf(
      snapshot([{ task_id: "b1", task_type: "local_bash", description: "pnpm dev" }]),
      [],
      "2026-10-23T10:00:00.000Z",
    )
    const second = backgroundTasksOf(
      snapshot([
        { task_id: "b1", task_type: "local_bash", description: "pnpm dev" },
        { task_id: "b2", task_type: "local_bash", description: "pnpm test --watch" },
      ]),
      first,
      "2026-10-23T10:05:00.000Z",
    )
    expect(second.map((task) => task.startedAt)).toStrictEqual(["2026-10-23T10:00:00.000Z", "2026-10-23T10:05:00.000Z"])
  })
})

describe("mapMessage context window", () => {
  const now = "2026-10-12T10:00:00.000Z"

  test("reports the main loop's latest request against the model's context window", () => {
    const state = newState()
    const main = {
      input_tokens: 1_000,
      cache_creation_input_tokens: 2_000,
      cache_read_input_tokens: 40_000,
      output_tokens: 500,
    }
    const subagent = {
      input_tokens: 90_000,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens: 9_000,
    }
    mapMessage(assistantWithUsage(null, main), state, now)
    mapMessage(assistantWithUsage("toolu_01DoGmNCXkV2M8SMNaE7E3XJ", subagent), state, now)
    const result = successResult({ "claude-opus-4-7": { contextWindow: 200_000 } })
    expect(completedUsage(mapMessage(result, state, now))?.context).toEqual({ usedTokens: 43_500, maxTokens: 200_000 })
  })

  test("omits the context when the result has no usage for that model", () => {
    const state = newState()
    mapMessage(assistantWithUsage(null, { input_tokens: 1_000, output_tokens: 500 }), state, now)
    const usage = completedUsage(mapMessage(successResult({}), state, now))
    expect(usage).toBeDefined()
    expect(usage?.context).toBeUndefined()
  })
})

describe("mapMessage compaction", () => {
  const now = "2026-10-20T10:00:00.000Z"
  const ids = { uuid: "a3c1f5e2-9b7d-4e1a-8c2f-1d3e5f7a9b0c", session_id: "compact-session" } as const
  const status = (fields: Partial<Extract<SDKMessage, { subtype: "status" }>>): SDKMessage => ({
    type: "system",
    subtype: "status",
    status: null,
    ...ids,
    ...fields,
  })

  test("follows /compact from start to the boundary, as the CLI sends it", () => {
    const state = newState()
    const messages: Array<SDKMessage> = [
      status({ status: "compacting" }),
      status({ compact_result: "success" }),
      {
        type: "system",
        subtype: "compact_boundary",
        compact_metadata: { trigger: "manual", pre_tokens: 16398, post_tokens: 1859, duration_ms: 11789 },
        ...ids,
      },
    ]
    expect(messages.flatMap((message) => mapMessage(message, state, now))).toEqual([
      { type: "compaction_updated", compaction: { status: "running" } },
      {
        type: "compaction_updated",
        compaction: { status: "done", trigger: "manual", preTokens: 16398, postTokens: 1859 },
      },
    ])
  })

  test("reports why a compaction failed", () => {
    expect(
      mapMessage(
        status({ compact_result: "failed", compact_error: "Not enough messages to compact." }),
        newState(),
        now,
      ),
    ).toEqual([
      { type: "compaction_updated", compaction: { status: "failed", message: "Not enough messages to compact." } },
    ])
  })
})

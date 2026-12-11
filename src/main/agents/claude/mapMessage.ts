import type {
  SDKBackgroundTasksChangedMessage,
  SDKMessage,
  SDKResultMessage,
  SDKTaskNotificationMessage,
  SDKTaskProgressMessage,
  SDKTaskStartedMessage,
} from "@anthropic-ai/claude-agent-sdk"
import {
  type AccountHome,
  type AgentEvent,
  type BackgroundTask,
  type BackgroundTaskKind,
  type ProviderId,
  signedOutFailure,
  type Subagent,
  type TokenUsage,
} from "../../../shared/agent.ts"

export const FILE_EDIT_TOOLS: ReadonlySet<string> = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"])

export interface MapState {
  readonly pendingEdits: Map<string, string>
  readonly subagents: Map<string, Subagent>
  readonly subagentRequests: Map<string, Pick<Subagent, "model" | "effort">>
  lastRequest: { readonly model: string; readonly usedTokens: number } | null
  readonly provider: ProviderId
  readonly home: AccountHome | null
  readonly model: string
  limitMessage: string | null
  limitResetAt: string | null
  signedOut: boolean
}

export const isTerminal = (event: AgentEvent) =>
  event.type === "turn_completed" || event.type === "turn_failed" || event.type === "turn_limited"

export function resetTurnLimits(state: MapState): void {
  state.limitMessage = null
  state.limitResetAt = null
  state.signedOut = false
}

export function mapMessage(message: SDKMessage, state: MapState, now: string): ReadonlyArray<AgentEvent> {
  switch (message.type) {
    case "system":
      switch (message.subtype) {
        case "init":
          return [{ type: "session_bound", providerSessionId: message.session_id }]
        case "task_started":
          return subagentStarted(message, state, now)
        case "task_progress":
          return subagentProgress(message, state)
        case "task_notification":
          return subagentEnded(message, state, now)
        case "status":
          if (message.status === "compacting")
            return [{ type: "compaction_updated", compaction: { status: "running" } }]
          if (message.compact_result === "failed") {
            return [
              {
                type: "compaction_updated",
                compaction: { status: "failed", message: message.compact_error ?? null },
              },
            ]
          }
          return []
        case "compact_boundary": {
          const { trigger, pre_tokens, post_tokens } = message.compact_metadata
          return [
            {
              type: "compaction_updated",
              compaction: { status: "done", trigger, preTokens: pre_tokens, postTokens: post_tokens ?? null },
            },
          ]
        }
        default:
          return []
      }

    case "stream_event": {
      if (message.parent_tool_use_id !== null) return []
      const event = message.event
      if (event.type !== "content_block_delta") return []
      if (event.delta.type === "text_delta" && event.delta.text !== "") {
        return [{ type: "text_delta", text: event.delta.text }]
      }
      if (event.delta.type === "thinking_delta" && event.delta.thinking !== "") {
        return [{ type: "reasoning_delta", text: event.delta.thinking }]
      }
      return []
    }

    case "rate_limit_event": {
      const info = message.rate_limit_info
      if (
        info.status === "rejected" &&
        info.overageStatus !== "allowed" &&
        info.overageStatus !== "allowed_warning" &&
        !info.isUsingOverage &&
        !info.overageInUse
      ) {
        state.limitMessage = "Claude usage limit reached"
        const resetMs = (info.resetsAt ?? Number.NaN) * 1000
        state.limitResetAt =
          Number.isFinite(resetMs) && Math.abs(resetMs) <= 8.64e15 ? new Date(resetMs).toISOString() : null
      }
      return []
    }

    case "assistant":
      if (message.parent_tool_use_id === null) {
        const usage = message.message.usage
        state.lastRequest = {
          model: message.message.model,
          usedTokens:
            usage.input_tokens +
            (usage.cache_creation_input_tokens ?? 0) +
            (usage.cache_read_input_tokens ?? 0) +
            usage.output_tokens,
        }
      }
      if (message.parent_tool_use_id === null && message.error === "rate_limit") {
        state.limitMessage =
          message.message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n") ||
          "Claude usage limit reached"
      }
      if (message.parent_tool_use_id === null && message.error === "authentication_failed") state.signedOut = true
      const parentCallId = message.parent_tool_use_id
      return message.message.content.flatMap((block): Array<AgentEvent> => {
        if (block.type !== "tool_use") return []
        const input = block.input as Record<string, unknown> | null
        const path = input?.file_path ?? input?.notebook_path
        if (FILE_EDIT_TOOLS.has(block.name) && typeof path === "string") {
          state.pendingEdits.set(block.id, path)
        }
        if (block.name === "Agent" || block.name === "Task") {
          state.subagentRequests.set(block.id, {
            ...(typeof input?.model === "string" && { model: input.model }),
            ...(typeof input?.effort === "string" && { effort: input.effort }),
          })
        }
        return [
          {
            type: "tool_call_started",
            callId: block.id,
            name: block.name,
            input: block.input,
            ...(parentCallId !== null && { parentCallId }),
          },
        ]
      })

    case "user": {
      if ("isReplay" in message && message.isReplay) return []
      const content = message.message.content
      if (typeof content === "string") return []
      return content.flatMap((block): Array<AgentEvent> => {
        if (block.type !== "tool_result") return []
        const isError = block.is_error ?? false
        const events: Array<AgentEvent> = [
          { type: "tool_call_finished", callId: block.tool_use_id, output: block.content, isError },
        ]
        const path = state.pendingEdits.get(block.tool_use_id)
        state.pendingEdits.delete(block.tool_use_id)
        if (path !== undefined && !isError) events.push({ type: "file_changed", path })
        return events
      })
    }

    case "result": {
      const event = mapResult(message, state)
      resetTurnLimits(state)
      return [event]
    }

    default:
      return []
  }
}

const isSubagent = (message: SDKTaskStartedMessage) =>
  message.task_type === "local_agent" && message.ambient !== true && message.skip_transcript !== true

function subagentStarted(message: SDKTaskStartedMessage, state: MapState, now: string): Array<AgentEvent> {
  if (!isSubagent(message)) return []
  const requested = message.tool_use_id === undefined ? undefined : state.subagentRequests.get(message.tool_use_id)
  return updateSubagent(state, {
    id: message.task_id,
    model: requested?.model ?? state.model,
    ...(requested?.effort && { effort: requested.effort }),
    label: message.description,
    callId: message.tool_use_id ?? null,
    status: "running",
    summary: null,
    lastTool: null,
    toolUses: 0,
    tokens: 0,
    startedAt: now,
    endedAt: null,
  })
}

function subagentProgress(message: SDKTaskProgressMessage, state: MapState): Array<AgentEvent> {
  const current = state.subagents.get(message.task_id)
  if (current === undefined) return []
  // FIXME: without agentProgressSummaries, the CLI rewrites description into what the agent is doing now
  const activity = message.description !== current.label ? message.description : null
  return updateSubagent(state, {
    ...current,
    summary: message.summary ?? activity ?? current.summary,
    lastTool: message.last_tool_name ?? current.lastTool,
    toolUses: message.usage.tool_uses,
    tokens: message.usage.total_tokens,
  })
}

function subagentEnded(message: SDKTaskNotificationMessage, state: MapState, now: string): Array<AgentEvent> {
  const current = state.subagents.get(message.task_id)
  if (current === undefined) return []
  return updateSubagent(state, {
    ...current,
    status: message.status,
    // FIXME: a stopped task reports its own description as its summary
    summary: message.summary === "" || message.summary === current.label ? current.summary : message.summary,
    toolUses: message.usage?.tool_uses ?? current.toolUses,
    tokens: message.usage?.total_tokens ?? current.tokens,
    endedAt: now,
  })
}

function updateSubagent(state: MapState, subagent: Subagent): Array<AgentEvent> {
  state.subagents.set(subagent.id, subagent)
  return [{ type: "subagent_updated", subagent }]
}

const backgroundKinds: Partial<Record<string, BackgroundTaskKind>> = { local_bash: "shell", local_workflow: "workflow" }

export function backgroundTasksOf(
  message: SDKBackgroundTasksChangedMessage,
  previous: ReadonlyArray<BackgroundTask>,
  now: string,
): ReadonlyArray<BackgroundTask> {
  return message.tasks
    .filter((task) => task.task_type !== "local_agent" && task.ambient !== true)
    .map((task) => ({
      id: task.task_id,
      kind: backgroundKinds[task.task_type] ?? "other",
      label: task.description,
      startedAt: previous.find((known) => known.id === task.task_id)?.startedAt ?? now,
    }))
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export interface WakeupCall {
  readonly id: string
  readonly reason: string
}

export function wakeupCallOf(message: SDKMessage): WakeupCall | null {
  if (message.type !== "assistant" || message.parent_tool_use_id !== null) return null
  for (const block of message.message.content) {
    if (block.type !== "tool_use" || block.name !== "ScheduleWakeup" || !isRecord(block.input)) continue
    const reason = block.input["reason"]
    return { id: block.id, reason: typeof reason === "string" ? reason : "" }
  }
  return null
}

export function wakeupOf(message: SDKMessage, call: WakeupCall, now: string): BackgroundTask | null | undefined {
  if (message.type !== "user" || !Array.isArray(message.message.content)) return undefined
  const answers = message.message.content.some((block) => block.type === "tool_result" && block.tool_use_id === call.id)
  if (!answers) return undefined
  const result = message.tool_use_result
  if (!isRecord(result) || result["stopped"] === true || typeof result["scheduledFor"] !== "number") return null
  return {
    id: call.id,
    kind: "wakeup",
    label: call.reason,
    startedAt: now,
    firesAt: new Date(result["scheduledFor"]).toISOString(),
  }
}

const limitErrorText =
  /^(?:error:\s*)?(?:you['’]ve hit your (?:(?:usage )?limit|org['’]s monthly spend limit)|usage limit reached|(?:claude(?: api)? )?rate limit reached|api error:\s*429\b)/i
const orgSpendLimitText = /^(?:error:\s*)?you['’]ve hit your org['’]s monthly spend limit/i
const lostSessionText = /^No conversation found with session ID: /m
const apiErrorLine = /^(API Error: \d{3}) (\{.*\})$/gm

function apiErrorMessage(body: string): string | null {
  try {
    const parsed: unknown = JSON.parse(body)
    const error: unknown = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "error") : null
    const message: unknown = typeof error === "object" && error !== null ? Reflect.get(error, "message") : null
    return typeof message === "string" && message !== "" ? message : null
  } catch {
    return null
  }
}

const withReadableApiErrors = (reason: string) =>
  reason.replace(apiErrorLine, (line, status: string, body: string) => {
    const message = apiErrorMessage(body)
    return message === null ? line : `${status} ${message}`
  })

function mapResult(result: SDKResultMessage, state: MapState): AgentEvent {
  const { limitMessage, limitResetAt: resetAt } = state
  if (result.subtype !== "success" || result.is_error) {
    const reason = withReadableApiErrors(result.subtype === "success" ? result.result : result.errors.join("\n"))
    const limited =
      limitMessage !== null ||
      ("api_error_status" in result && result.api_error_status === 429) ||
      limitErrorText.test(reason)
    const message =
      limitMessage && limitMessage !== "Claude usage limit reached"
        ? limitMessage
        : reason || limitMessage || (result.subtype === "success" ? "Claude returned an error" : result.subtype)
    if (limited) {
      const kind = orgSpendLimitText.test(reason) || orgSpendLimitText.test(limitMessage ?? "") ? "org_spend" : "usage"
      return {
        type: "turn_limited",
        limit: { kind, message, reset: resetAt === null ? null : { at: resetAt, autoResume: false } },
      }
    }
    if (lostSessionText.test(reason)) {
      return {
        type: "turn_failed",
        message: `${reason}\n\nYour next message starts a new Claude session that gets this thread's transcript, without tool output.`,
        sessionLost: true,
      }
    }
    return {
      type: "turn_failed",
      message,
      ...(state.signedOut &&
        (state.provider === "claude" ? signedOutFailure("claude", state.home, state.model) : { signedOut: true })),
    }
  }
  return { type: "turn_completed", usage: toUsage(result, state) }
}

function toUsage(result: SDKResultMessage, state: MapState): TokenUsage {
  const usage = result.usage
  const request = state.lastRequest
  const maxTokens = request === null ? undefined : result.modelUsage[request.model]?.contextWindow
  return {
    inputTokens: usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens,
    outputTokens: usage.output_tokens,
    costUsd: result.total_cost_usd,
    ...(request !== null && maxTokens !== undefined && { context: { usedTokens: request.usedTokens, maxTokens } }),
  }
}

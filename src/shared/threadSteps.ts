import type { PushEvent } from "./contract.ts"
import type { ThreadTodo } from "./domain.ts"
import { isTodoTool } from "./todos.ts"

const MAX_DOTS = 5

export const isStepDone = ({ status }: ThreadTodo) => status === "completed" || status === "cancelled"

export const currentStep = (steps: ReadonlyArray<ThreadTodo>) =>
  steps.find(({ status }) => status === "in_progress") ?? steps.find(({ status }) => status === "pending")

export function stepProgress(steps: ReadonlyArray<ThreadTodo>) {
  const done = steps.filter(isStepDone).length
  const dots = Math.min(steps.length, MAX_DOTS)
  return { done, dots, solid: steps.length === 0 ? 0 : Math.floor((done * dots) / steps.length) }
}

export function changesSteps(threadId: string, event: PushEvent): boolean {
  switch (event.type) {
    case "transcript.truncated":
      return event.threadId === threadId
    case "message.created":
      return event.message.threadId === threadId && event.message.role === "user"
    case "thread.event":
      return (
        event.threadId === threadId &&
        event.event.type === "tool_call_started" &&
        event.event.parentCallId === undefined &&
        isTodoTool(event.event.name)
      )
    default:
      return false
  }
}

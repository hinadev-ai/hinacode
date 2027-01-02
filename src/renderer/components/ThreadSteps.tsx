import { useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { isThreadBusy, type Thread, type ThreadTodo } from "../../shared/domain.ts"
import { useThreadEnvironment } from "../lib/environments.ts"
import { observeVisibleAnimation } from "../lib/visibleAnimation.ts"
import { threadTodosAtom } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { TodoRow } from "./TodoActivity.tsx"

const SEPARATE_TICKS = 12
const DONE_SHOWN = 2
const noTodos: ReadonlyArray<ThreadTodo> = []

const isDone = ({ status }: ThreadTodo) => status === "completed" || status === "cancelled"

export function useThreadSteps(threadId: string) {
  const environment = useThreadEnvironment(threadId)
  return AsyncResult.getOrElse(useAtomValue(threadTodosAtom(environment, threadId)), () => noTodos)
}

export const currentStep = (steps: ReadonlyArray<ThreadTodo>) =>
  steps.find(({ status }) => status === "in_progress") ?? steps.find(({ status }) => status === "pending")

export function StepTicks({ steps, live }: { steps: ReadonlyArray<ThreadTodo>; live: boolean }) {
  const current = currentStep(steps)
  return (
    <span className={cn("relative inline-flex h-1 w-14 shrink-0", steps.length <= SEPARATE_TICKS && "gap-0.5")}>
      <span className="sr-only">
        {m.project_threads_progress({ done: steps.filter(isDone).length, total: steps.length })}
      </span>
      {steps.map((step, index) => (
        <span
          key={index}
          ref={step === current && live && !isDone(step) ? observeVisibleAnimation : undefined}
          aria-hidden
          className={cn(
            "h-full min-w-0 flex-1 transition-colors duration-200 ease-out motion-reduce:transition-none",
            steps.length <= SEPARATE_TICKS && "rounded-full",
            isDone(step)
              ? "bg-foreground/45"
              : step === current && live
                ? "animate-pulse bg-working motion-reduce:animate-none"
                : "bg-foreground/12",
          )}
        />
      ))}
    </span>
  )
}

const dialTone = {
  live: "text-working",
  unread: "text-success",
  resting: "text-muted-foreground",
  past: "text-muted-foreground/60",
}

export function StepDial({ steps, tone }: { steps: ReadonlyArray<ThreadTodo>; tone: keyof typeof dialTone }) {
  const done = steps.filter(isDone).length
  const share = tone === "unread" || tone === "past" ? 1 : steps.length === 0 ? 0 : done / steps.length
  return (
    <>
      {steps.length > 0 && <span className="sr-only">{m.project_threads_progress({ done, total: steps.length })}</span>}
      <svg
        aria-hidden
        viewBox="0 0 12 12"
        className={cn("-rotate-90", tone === "past" ? "size-2" : "size-3", dialTone[tone])}
      >
        <circle cx="6" cy="6" r="5" className="fill-background stroke-current" strokeWidth="1.5" />
        <circle
          cx="6"
          cy="6"
          r="2.5"
          pathLength="1"
          fill="none"
          stroke="currentColor"
          strokeWidth="5"
          strokeDasharray={`${share} 1`}
          className="transition-[stroke-dasharray] duration-200 ease-out motion-reduce:transition-none"
        />
      </svg>
    </>
  )
}

export function StepList({ thread, steps }: { thread: Thread; steps: ReadonlyArray<ThreadTodo> }) {
  const firstOpen = steps.findIndex((step) => !isDone(step))
  const folded = Math.max(0, (firstOpen === -1 ? steps.length : firstOpen) - DONE_SHOWN)
  return (
    <ul className="flex max-h-64 flex-col gap-1.5 overflow-y-auto text-xs leading-relaxed wrap-anywhere">
      {folded > 0 && (
        <li className="ps-5 text-muted-foreground tabular-nums">
          {m.project_threads_earlier_steps({ count: folded })}
        </li>
      )}
      {steps.slice(folded).map((step, index) => (
        <TodoRow key={`${index}-${step.text}`} todo={step} busy={isThreadBusy(thread.status)} />
      ))}
    </ul>
  )
}

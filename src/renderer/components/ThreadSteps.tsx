import { useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { isThreadBusy, type Thread, type ThreadTodo } from "../../shared/domain.ts"
import { useThreadEnvironment } from "../lib/environments.ts"
import { observeVisibleAnimation } from "../lib/visibleAnimation.ts"
import { threadTodosAtom } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { TodoRow } from "./TodoActivity.tsx"

const MAX_DOTS = 5
const DONE_SHOWN = 2
const noTodos: ReadonlyArray<ThreadTodo> = []

const isDone = ({ status }: ThreadTodo) => status === "completed" || status === "cancelled"

export function useThreadSteps(threadId: string) {
  const environment = useThreadEnvironment(threadId)
  return AsyncResult.getOrElse(useAtomValue(threadTodosAtom(environment, threadId)), () => noTodos)
}

export const currentStep = (steps: ReadonlyArray<ThreadTodo>) =>
  steps.find(({ status }) => status === "in_progress") ?? steps.find(({ status }) => status === "pending")

export function StepDots({ steps, live }: { steps: ReadonlyArray<ThreadTodo>; live: boolean }) {
  if (steps.length === 0) return null
  const done = steps.filter(isDone).length
  const shown = Math.min(steps.length, MAX_DOTS)
  const solid = Math.floor((done * shown) / steps.length)
  const progress = m.project_threads_progress({ done, total: steps.length })
  return (
    <span data-slot="step-dots" title={progress} className="ms-1 inline-flex shrink-0 items-center gap-1">
      <span className="sr-only">{progress}</span>
      {Array.from({ length: shown }, (_, index) => {
        const current = live && index === solid
        return (
          <span
            key={index}
            ref={current ? observeVisibleAnimation : undefined}
            aria-hidden
            className={cn(
              "size-1.5 rounded-full transition-colors duration-200 ease-out motion-reduce:transition-none",
              index < solid
                ? "bg-foreground"
                : current
                  ? "animate-pulse bg-working motion-reduce:animate-none"
                  : "bg-input",
            )}
          />
        )
      })}
    </span>
  )
}

const dialTone = {
  live: "text-working",
  unread: "text-success",
  resting: "text-muted-foreground",
  past: "text-muted-foreground",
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

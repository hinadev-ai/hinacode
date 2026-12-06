import { useState } from "react"
import type { Message, Thread } from "../../shared/domain.ts"
import { type Todo, type TodoStatus, visibleTodos } from "../../shared/todos.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { useMessages } from "../stores/messages.ts"
import { ActivityRow } from "./ActivityRow.tsx"
import {
  CheckCircleIcon,
  ChevronDownIcon,
  CircleIcon,
  type IconComponent,
  SpinnerIcon,
  XCircleIcon,
} from "@hinacode/icons"

const NO_MESSAGES: ReadonlyArray<Message> = []

const statusIcon: Record<TodoStatus, { readonly icon: IconComponent; readonly className: string }> = {
  pending: { icon: CircleIcon, className: "text-muted-foreground" },
  in_progress: { icon: SpinnerIcon, className: "animate-spin motion-reduce:animate-none" },
  completed: { icon: CheckCircleIcon, className: "text-muted-foreground" },
  cancelled: { icon: XCircleIcon, className: "text-muted-foreground" },
}

const pausedIcon = { icon: CircleIcon, className: "" }

function TodoIcon({ status, busy, className }: { status: TodoStatus; busy: boolean; className?: string }) {
  const { icon: Icon, className: statusClassName } = status === "in_progress" && !busy ? pausedIcon : statusIcon[status]
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", statusClassName, className)} />
}

export function TodoRow({ todo, busy = false }: { todo: Todo; busy?: boolean }) {
  return (
    <li className="flex min-w-0 items-start gap-1.5">
      <TodoIcon status={todo.status} busy={busy} className="mt-px" />
      <span
        className={cn(
          "min-w-0",
          todo.status === "completed" && "text-muted-foreground line-through",
          todo.status === "cancelled" && "text-muted-foreground",
        )}
      >
        {todo.text}
      </span>
    </li>
  )
}

export function TodoActivity({ thread }: { thread: Thread }) {
  const messages = useMessages((state) => {
    const history = state.byThread[thread.id]
    return history?.status === "ready" ? history.messages : NO_MESSAGES
  })
  const busy = thread.status === "running" || thread.status === "awaiting_approval"
  const todos = visibleTodos(messages, busy)
  const [expanded, setExpanded] = useState(false)

  const done = todos.filter((todo) => todo.status === "completed").length
  if (todos.length === 0) return null

  const current = todos.find((todo) => todo.status === "in_progress") ?? todos.find((todo) => todo.status === "pending")

  return (
    <div>
      <ActivityRow label={m.composer_todos_label()} expanded={expanded} onClick={() => setExpanded((open) => !open)}>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {m.composer_todos_progress({ done: String(done), total: String(todos.length) })}
        </span>
        {!expanded && current && (
          <span className="flex min-w-0 items-center gap-1.5">
            <TodoIcon status={current.status} busy={busy} />
            <span className="truncate">{current.text}</span>
          </span>
        )}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
            expanded && "rotate-180",
          )}
        />
      </ActivityRow>
      {expanded && (
        <ul
          aria-label={m.composer_todos_label()}
          className="flex max-h-[20cqh] scrollbar-gutter-stable flex-col gap-1 overflow-y-auto px-1 pt-1 pb-1.5 text-xs"
        >
          {todos.map((todo, index) => (
            <TodoRow key={`${index}-${todo.text}`} todo={todo} busy={busy} />
          ))}
        </ul>
      )}
    </div>
  )
}

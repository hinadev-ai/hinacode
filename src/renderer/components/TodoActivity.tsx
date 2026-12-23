import { useId, useState } from "react"
import { useShallow } from "zustand/react/shallow"
import { isThreadBusy, type MessagePart, type Thread } from "../../shared/domain.ts"
import { isLeadTodoCall, type Todo, type TodoStatus, visibleTodosFromParts } from "../../shared/todos.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { useMessages } from "../stores/messages.ts"
import { ActivityRow } from "./ActivityRow.tsx"
import { Collapsible, CollapsibleContent } from "./ui/collapsible.tsx"
import {
  CheckCircleIcon,
  ChevronDownIcon,
  CircleIcon,
  type IconComponent,
  SpinnerIcon,
  XCircleIcon,
} from "@hinacode/icons"

type ToolPart = Extract<MessagePart, { type: "tool_call" }>
type TodoSnapshot = ReadonlyArray<ToolPart | boolean>
const NO_TODOS: TodoSnapshot = []

const statusIcon: Record<TodoStatus, { readonly icon: IconComponent; readonly className: string }> = {
  pending: { icon: CircleIcon, className: "text-muted-foreground" },
  in_progress: { icon: SpinnerIcon, className: "animate-spin motion-reduce:animate-none" },
  completed: { icon: CheckCircleIcon, className: "text-muted-foreground" },
  cancelled: { icon: XCircleIcon, className: "text-muted-foreground" },
}

const pausedIcon = { icon: CircleIcon, className: "" }

export function TodoIcon({ status, busy, className }: { status: TodoStatus; busy: boolean; className?: string }) {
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
  const snapshot = useMessages(
    useShallow((state): TodoSnapshot => {
      const history = state.byThread[thread.id]
      if (history?.status !== "ready") return NO_TODOS
      const parts: Array<ToolPart | boolean> = []
      let lastTodoMessage = -1
      for (let index = 0; index < history.messages.length; index++) {
        const message = history.messages[index]!
        if (message.role !== "assistant") continue
        for (const part of message.parts) {
          if (isLeadTodoCall(part)) {
            parts.push(part)
            lastTodoMessage = index
          }
        }
      }
      if (parts.length === 0) return NO_TODOS
      let hasNewerUser = false
      for (let index = lastTodoMessage + 1; index < history.messages.length; index++) {
        if (history.messages[index]?.role === "user") {
          hasNewerUser = true
          break
        }
      }
      parts.push(hasNewerUser)
      return parts
    }),
  )
  const busy = isThreadBusy(thread.status)
  const hasNewerUser = snapshot.length > 0 && snapshot.at(-1) === true
  const todoParts = snapshot.slice(0, -1) as ReadonlyArray<ToolPart>
  const todos = visibleTodosFromParts(todoParts, hasNewerUser, thread)
  const [expanded, setExpanded] = useState(false)
  const panelId = useId()

  const done = todos.filter((todo) => todo.status === "completed").length
  if (todos.length === 0) return null

  const current = todos.find((todo) => todo.status === "in_progress") ?? todos.find((todo) => todo.status === "pending")

  return (
    <Collapsible open={expanded} onOpenChange={setExpanded}>
      <ActivityRow
        label={m.composer_todos_label()}
        expanded={expanded}
        controlsId={panelId}
        onClick={() => setExpanded((open) => !open)}
      >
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
      <CollapsibleContent id={panelId}>
        <ul
          aria-label={m.composer_todos_label()}
          className="flex max-h-[20cqh] scrollbar-gutter-stable flex-col gap-1 overflow-y-auto px-1 pt-1 pb-1.5 text-xs"
        >
          {todos.map((todo, index) => (
            <TodoRow key={`${index}-${todo.text}`} todo={todo} busy={busy} />
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

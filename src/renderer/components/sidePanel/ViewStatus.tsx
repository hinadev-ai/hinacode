import { cn } from "cn"
import { m } from "../../paraglide/messages.js"
import type { SidePanelView } from "./views.ts"

interface ViewStatusProps {
  readonly view: SidePanelView
  readonly threadId: string
  readonly id: string
  readonly floating?: boolean
}

export function ViewStatus({ view, threadId, id, floating = false }: ViewStatusProps) {
  return (
    <>
      {view.badge && <ViewBadge useCount={view.badge} threadId={threadId} id={`${id}-badge`} floating={floating} />}
      {view.dot && <ViewDot useLabel={view.dot} threadId={threadId} id={`${id}-dot`} floating={floating} />}
    </>
  )
}

function ViewDot({
  useLabel,
  threadId,
  id,
  floating,
}: {
  useLabel: (threadId: string) => string | null
  threadId: string
  id: string
  floating: boolean
}) {
  // oxlint-disable-next-line react/rules-of-hooks -- the registry is a module constant, so each keyed dot always gets the same hook.
  const label = useLabel(threadId)
  if (label === null) return null
  return (
    <span
      className={cn(
        "size-1.5 shrink-0 rounded-full bg-pr-open",
        floating && "absolute top-1.5 right-1.5 ring-2 ring-background",
      )}
    >
      <span id={id} className="sr-only">
        {label}
      </span>
    </span>
  )
}

function ViewBadge({
  useCount,
  threadId,
  id,
  floating,
}: {
  useCount: (threadId: string) => number
  threadId: string
  id: string
  floating: boolean
}) {
  // oxlint-disable-next-line react/rules-of-hooks -- the registry is a module constant, so each keyed badge always gets the same hook.
  const count = useCount(threadId)
  if (count === 0) return null
  return (
    <span
      className={cn(
        "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-working px-1 text-2xs font-medium text-background tabular-nums",
        floating && "absolute -top-0.5 -right-0.5",
      )}
    >
      <span aria-hidden>{count}</span>
      <span id={id} className="sr-only">
        {m.agents_running_count({ count })}
      </span>
    </span>
  )
}

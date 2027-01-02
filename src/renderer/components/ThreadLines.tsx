import { ChatIcon, ChevronRightIcon } from "@hinacode/icons"
import { cn } from "cn"
import { type ReactNode, startTransition, useState } from "react"
import { type WorkerEvent, type WorkerStop, workerStopState } from "../../shared/coordinatorEvents.ts"
import { isThreadBusy, type Message } from "../../shared/domain.ts"
import { ownParts } from "../lib/assistantPresentation.ts"
import { type ThreadContact, threadContacts } from "../lib/threadContacts.ts"
import { m } from "../paraglide/messages.js"
import { useThreads } from "../stores/threads.ts"
import { FindPartContext, Highlighted } from "./FindHighlight.tsx"
import { ActivityTime } from "./SidebarThreadList.tsx"
import { ThreadGlyph, ThreadPeekLink } from "./ThreadPeek.tsx"
import { StepDots, useThreadSteps } from "./ThreadSteps.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx"

const line = "relative flex min-h-7 min-w-0 items-center gap-2 ps-5 text-sm text-muted-foreground"

const curveDown =
  "before:absolute before:start-1 before:top-0 before:h-1/2 before:w-3 before:rounded-es-lg before:border-s before:border-b before:border-border not-last:after:absolute not-last:after:start-1 not-last:after:inset-y-0 not-last:after:border-s not-last:after:border-border"

const curveUp =
  "before:absolute before:start-1 before:top-1/2 before:-bottom-2 before:w-3 before:rounded-ss-lg before:border-s before:border-t before:border-border"

const target =
  "min-w-0 truncate rounded-sm underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring"

const bubble = <ChatIcon aria-hidden className="size-3.5 shrink-0" />

const stopLabels: Record<WorkerStop, () => string> = {
  finished: m.bot_event_worker_finished,
  waiting: m.bot_event_worker_waiting,
  limited: m.bot_event_worker_limited,
  failed: m.bot_event_worker_failed,
  interrupted: m.bot_event_worker_interrupted,
}

const stopCounts: ReadonlyArray<readonly [WorkerStop, (inputs: { count: number }) => string]> = [
  ["waiting", m.thread_line_waiting],
  ["failed", m.thread_line_failed],
  ["interrupted", m.thread_line_interrupted],
  ["limited", m.thread_line_limited],
]

const unfinished = (events: ReadonlyArray<WorkerEvent>) =>
  stopCounts
    .map(([stop, label]) => ({ count: events.filter((event) => event.stop === stop).length, label }))
    .filter(({ count }) => count > 0)
    .map(({ count, label }) => label({ count }))
    .join(" · ")

const stopWords = ({ stop, words }: WorkerEvent) => (stop === null ? words : stopLabels[stop]())

function ThreadTitle({
  threadId,
  title,
  searched = false,
  onOpen,
}: {
  threadId: string | null
  title: string | null
  searched?: boolean
  onOpen?: () => void
}) {
  const thread = useThreads((state) => (threadId === null ? undefined : state.byId[threadId]))
  const name = thread?.title ?? title ?? m.thread_line_unavailable()
  const text = searched ? <Highlighted text={name} /> : name
  if (thread === undefined)
    return (
      <span dir="auto" className="min-w-0 truncate">
        {text}
      </span>
    )
  return (
    <ThreadPeekLink
      thread={thread}
      label={m.thread_card_open({ title: thread.title })}
      className={target}
      {...(onOpen && { onClick: onOpen })}
    >
      <bdi>{text}</bdi>
    </ThreadPeekLink>
  )
}

function ContactSteps({ threadId }: { threadId: string }) {
  const steps = useThreadSteps(threadId)
  const live = useThreads((state) => {
    const thread = state.byId[threadId]
    return thread !== undefined && isThreadBusy(thread.status)
  })
  return <StepDots steps={steps} live={live} />
}

function ContactLine({ contact }: { contact: ThreadContact }) {
  return (
    <li className={cn(line, curveDown)}>
      {bubble}
      <FindPartContext value={contact.partIndex}>
        <ThreadTitle threadId={contact.threadId} title={contact.title} searched={contact.title !== null} />
      </FindPartContext>
      {contact.threadId !== null && <ContactSteps threadId={contact.threadId} />}
      {contact.starting && <span className="shrink-0 text-xs">{m.thread_line_starting()}</span>}
    </li>
  )
}

export function ContactedThreads({ message }: { message: Message }) {
  const contacts = threadContacts(ownParts(message))
  if (contacts.length === 0) return null
  return (
    <ul aria-label={m.thread_lines_contacted()} data-slot="thread-lines" className="mb-2 flex flex-col">
      {contacts.map((contact) => (
        <ContactLine key={contact.partIndex} contact={contact} />
      ))}
    </ul>
  )
}

function ReportLine({ children }: { children: ReactNode }) {
  return <div className={cn(line, curveUp)}>{children}</div>
}

function ReportedThread({ event, reportedAt, onOpen }: { event: WorkerEvent; reportedAt: string; onOpen: () => void }) {
  return (
    <li className="flex min-h-7 min-w-0 items-center gap-2 text-sm">
      <ThreadGlyph state={workerStopState(event.stop)} settled={false} />
      <ThreadTitle threadId={event.threadId} title={event.title} onOpen={onOpen} />
      <span className="ms-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
        <span>{stopWords(event)}</span>
        {event.machine !== null && <span className="max-w-24 truncate">{event.machine}</span>}
        <ActivityTime updatedAt={reportedAt} snoozedUntil={null} />
      </span>
    </li>
  )
}

export function ThreadReports({ workers, reportedAt }: { workers: ReadonlyArray<WorkerEvent>; reportedAt: string }) {
  const [open, setOpen] = useState(false)
  const latest = [...new Map(workers.map((event) => [event.threadId, event])).values()]
  const [only] = latest
  const trouble = unfinished(latest)
  if (only !== undefined && latest.length === 1)
    return (
      <ReportLine>
        {bubble}
        <ThreadTitle threadId={only.threadId} title={only.title} />
        {only.stop !== "finished" && <span className="shrink-0 text-xs">{stopWords(only)}</span>}
      </ReportLine>
    )
  return (
    <ReportLine>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger className={cn(target, "group/trigger flex items-center gap-2")}>
          {bubble}
          <span className="shrink-0">{m.thread_line_reports({ count: latest.length })}</span>
          {trouble !== "" && <span className="truncate text-xs">{trouble}</span>}
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 shrink-0 transition-[rotate] duration-150 ease-out group-data-popup-open/trigger:rotate-90 motion-reduce:transition-none"
          />
        </PopoverTrigger>
        <PopoverContent
          aria-label={m.bot_event_worker_update()}
          align="start"
          className="w-96 max-w-(--available-width) gap-0"
        >
          <ul
            aria-label={m.bot_event_worker_update()}
            className="flex max-h-80 flex-col overflow-y-auto scrollbar-gutter-stable"
          >
            {latest.map((event) => (
              <ReportedThread
                key={event.threadId}
                event={event}
                reportedAt={reportedAt}
                onOpen={() => startTransition(() => setOpen(false))}
              />
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </ReportLine>
  )
}

export function ForwardedLine({ count }: { count: number }) {
  return (
    <p className="relative me-4 pe-4 pt-1 text-end text-xs text-muted-foreground before:absolute before:inset-e-0 before:-top-1.5 before:h-4 before:w-3 before:rounded-ee-lg before:border-e before:border-b before:border-border">
      {m.thread_line_forwarded({ count })}
    </p>
  )
}

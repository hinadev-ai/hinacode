import { CheckCircleIcon, ChevronDownIcon, SearchIcon } from "@hinacode/icons"
import { type ReactNode, useId, useState } from "react"
import { toast } from "sonner"
import type { PullRequest, PullRequestLink, Thread } from "../../../shared/domain.ts"
import type { ProjectGroup, RowState } from "../../../shared/threadStatus.ts"
import { useCloud, useThreadEnvironment } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { useProjectThreads } from "../../lib/projectThreads.ts"
import { rowDetail } from "../../lib/rowDetail.ts"
import { callPromise } from "../../lib/rpc.ts"
import { useNow } from "../../lib/useNow.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { getLocale } from "../../paraglide/runtime.js"
import { useActivity } from "../../stores/activity.ts"
import { usePullRequests } from "../../stores/pullRequests.ts"
import { lastActivity } from "../../stores/threads.ts"
import { useUi } from "../../stores/ui.ts"
import { CloudMark } from "../CloudMark.tsx"
import { checksIndicator, reviewLabel, StatusIcon } from "../pullRequest/indicators.tsx"
import { SidebarPullRequests } from "../SidebarPullRequests.tsx"
import { ActivityTime, StatusIndicator } from "../SidebarThreadList.tsx"
import { ThreadLink } from "../ThreadLink.tsx"
import { currentStep, StepDial, useThreadSteps } from "../ThreadSteps.tsx"
import { Button } from "../ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx"
import { Input } from "../ui/input.tsx"
import { ViewBody } from "./Section.tsx"

const PAGE = 8
const noLinks: ReadonlyArray<PullRequestLink> = []
const SEARCH_FROM = 10

const causes: ReadonlyArray<RowState> = [
  "awaiting_approval",
  "unseen_failed",
  "pr_conflicting",
  "pr_checksFailing",
  "pr_changesRequested",
  "interrupted",
  "limited",
]

export const threadRowId = (threadId: string) => `project-thread-${threadId}`

type Row = ReturnType<ReturnType<typeof useProjectThreads>>[number]

interface Stop {
  readonly id: string
  readonly title: string
  readonly glyph: ReactNode
  readonly rows: ReadonlyArray<Row>
}

const causeTitle = ({ cause, attention, thread }: Row, now: number) =>
  rowDetail({
    state: cause,
    line: undefined,
    limit: thread.usageLimit,
    attention,
    showActivity: false,
    now,
    locale: getLocale(),
  })?.text ?? m.project_threads_needs_you()

const needsYouStops = (rows: ReadonlyArray<Row>, now: number): ReadonlyArray<Stop> =>
  causes.flatMap((cause) => {
    const byTitle = Map.groupBy(
      rows.filter((row) => row.cause === cause),
      (row) => causeTitle(row, now),
    )
    return Array.from(byTitle, ([title, stopRows]) => ({
      id: `${cause} ${title}`,
      title,
      glyph: <StatusIndicator state={cause} />,
      rows: stopRows,
    }))
  })

const groupStops: ReadonlyArray<{
  readonly id: ProjectGroup
  readonly title: () => string
  readonly glyph: ReactNode
}> = [
  { id: "review", title: m.project_threads_review, glyph: <StatusIcon status="open" colored /> },
  { id: "working", title: m.project_threads_working, glyph: <StatusIndicator state="running" /> },
  { id: "finished", title: m.project_threads_finished, glyph: <CheckCircleIcon className="size-3.5" /> },
  {
    id: "settled",
    title: m.sidebar_settled,
    glyph: <CheckCircleIcon className="size-3.5 text-muted-foreground" />,
  },
]

export function BotView({ thread }: { thread: Thread }) {
  const threadsIn = useProjectThreads(thread.projectId)
  const now = useNow()
  const [query, setQuery] = useState("")
  const stops: ReadonlyArray<Stop> = [
    ...needsYouStops(threadsIn("needsYou"), now),
    ...groupStops.map(({ id, title, glyph }) => ({ id, title: title(), glyph, rows: threadsIn(id) })),
  ]
  const total = stops.reduce((sum, { rows }) => sum + rows.length, 0)
  const wanted = total < SEARCH_FROM ? "" : query.trim().toLocaleLowerCase()
  const searching = wanted !== ""
  const shown = stops
    .map((stop) => ({
      ...stop,
      rows: stop.rows.filter(({ thread: { title } }) => title.toLocaleLowerCase().includes(wanted)),
    }))
    .filter(({ rows }) => rows.length > 0)

  return (
    <ViewBody>
      {total >= SEARCH_FROM && (
        <div className="relative">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute inset-y-0 start-2.5 my-auto size-3.5 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label={m.project_threads_search()}
            placeholder={m.project_threads_search()}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="ps-8"
          />
        </div>
      )}
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {total === 0 ? m.project_threads_empty() : m.project_threads_no_match()}
        </p>
      ) : (
        <div className="relative flex flex-col gap-4 before:absolute before:inset-y-3.5 before:start-[6.5px] before:w-px before:bg-foreground/20">
          {shown.map((stop) => (
            <StopSection key={`${stop.id} ${searching}`} stop={stop} defaultOpen={searching || stop.id !== "settled"} />
          ))}
        </div>
      )}
    </ViewBody>
  )
}

function StopSection({ stop: { id, title, glyph, rows }, defaultOpen }: { stop: Stop; defaultOpen: boolean }) {
  const headingId = useId()
  const [limit, setLimit] = useState(PAGE)
  const hidden = rows.length - limit
  const interrupted = rows.filter(({ cause, group }) => group === "needsYou" && cause === "interrupted")

  return (
    <Collapsible defaultOpen={defaultOpen} render={<section aria-labelledby={headingId} className="flex flex-col" />}>
      <div className="flex min-h-7 min-w-0 items-center gap-2.5">
        <span
          aria-hidden
          className="relative flex h-5 w-3.5 shrink-0 items-center justify-center bg-background [&_.sr-only]:hidden"
        >
          {glyph}
        </span>
        <CollapsibleTrigger className="group/trigger flex min-h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <h3 id={headingId} className="min-w-0 truncate font-medium">
            {title}{" "}
            <span className="ms-0.5 rounded-full bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground tabular-nums">
              {rows.length}
            </span>
          </h3>
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 shrink-0 -rotate-90 text-muted-foreground transition duration-150 ease-out group-data-panel-open/trigger:rotate-0 group-data-panel-open/trigger:opacity-0 group-hover/trigger:opacity-100 group-focus-visible/trigger:opacity-100 motion-reduce:transition-none"
          />
        </CollapsibleTrigger>
        {interrupted.length > 0 && <ContinueButton rows={interrupted} />}
      </div>
      <CollapsibleContent>
        <ul className="flex flex-col">
          {rows.slice(0, limit).map((row) => (
            <ThreadRow key={row.thread.id} row={row} settled={id === "settled"} />
          ))}
        </ul>
        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setLimit(rows.length)}
            className="ms-6 min-h-7 rounded-md text-xs text-muted-foreground transition-colors duration-150 ease-out outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
          >
            {m.sandboxes_show_more({ count: hidden })}
          </button>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}

function ContinueButton({ rows }: { rows: ReadonlyArray<Row> }) {
  const continueAll = async () => {
    const results = await Promise.allSettled(
      rows.map(({ thread }) => callPromise("threads.continue", { threadId: thread.id })),
    )
    const failed = results.find((result) => result.status === "rejected")
    if (failed !== undefined) toast.error(errorMessage(failed.reason))
  }
  return (
    <Button variant="outline" size="xs" action={continueAll}>
      {rows.length === 1 ? m.thread_interrupted_continue() : m.project_threads_continue_all()}
    </Button>
  )
}

function ThreadRow({ row, settled }: { row: Row; settled: boolean }) {
  const { thread, state } = row
  const environment = useThreadEnvironment(thread.id)
  const cloud = useCloud(environment)
  const links = usePullRequests((store) => store.byThreadId[thread.id]) ?? noLinks
  const steps = useThreadSteps(thread.id)
  const working = row.group === "working"
  const unread = !settled && state === "unseen_completed"
  const line = useThreadLine(row, currentStep(steps)?.text)

  return (
    <li className="group/row relative flex min-w-0 items-start gap-2.5">
      <span className="relative flex h-8 w-3.5 shrink-0 items-center justify-center">
        <StepDial steps={steps} tone={unread ? "unread" : working ? "live" : settled ? "past" : "resting"} />
        {unread && <span className="sr-only">{m.thread_status_unseen_completed()}</span>}
      </span>
      <div className="-me-2 flex min-w-0 flex-1 flex-col rounded-md py-1.5 pe-2 transition-colors duration-150 ease-out group-hover/row:bg-muted/50 motion-reduce:transition-none">
        <div className="flex min-w-0 items-center gap-2">
          <ThreadLink
            thread={thread}
            id={threadRowId(thread.id)}
            title={thread.title}
            onClick={() => useUi.getState().setSidePanelOverlayOpen(false)}
            className="min-w-0 flex-1 text-sm outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            <span dir="auto" className={cn("block truncate", settled && "text-muted-foreground")}>
              {thread.title}
            </span>
          </ThreadLink>
          <div className="flex h-5 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            {links.length > 0 && <SidebarPullRequests threadId={thread.id} links={links} environment={environment} />}
            {cloud && <CloudMark cloud={cloud} className="size-3" />}
            <ActivityTime updatedAt={lastActivity(thread)} snoozedUntil={null} />
          </div>
        </div>
        {line !== null && (
          <p
            dir="auto"
            className="line-clamp-2 text-xs leading-relaxed wrap-anywhere text-muted-foreground first-letter:uppercase"
          >
            {line}
          </p>
        )}
      </div>
    </li>
  )
}

const reviewSummary = (pullRequests: ReadonlyArray<PullRequest | undefined>) => {
  const open = pullRequests.filter((pullRequest) => pullRequest?.status === "open")
  if (open.some((pullRequest) => pullRequest?.checks === "pending")) return checksIndicator.pending.label()
  if (open.some((pullRequest) => pullRequest?.review === "reviewRequired")) return reviewLabel.reviewRequired()
  if (open.every((pullRequest) => pullRequest?.review === "approved")) return reviewLabel.approved()
  return open.some((pullRequest) => pullRequest?.checks === "passing") ? checksIndicator.passing.label() : null
}

function useThreadLine({ thread, cause, group, pullRequests }: Row, step: string | undefined) {
  const line = useActivity((activity) => activity.byThreadId[thread.id])
  if (group === "review") return reviewSummary(pullRequests)
  if (group === "working") return step ?? (line?.kind === "activity" ? line.text : null)
  if (cause === "awaiting_approval") return line?.kind === "ask" ? line.text : null
  if (cause === "unseen_failed") return line?.kind === "failure" ? line.text : null
  return null
}

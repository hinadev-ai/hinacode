import { useAtomValue } from "@effect/atom-react"
import { CloseIcon, FilterFillIcon, FilterIcon, SearchIcon } from "@hinacode/icons"
import { AsyncResult } from "effect/reactivity"
import { startTransition, useId, useRef, useState } from "react"
import type { Artifact } from "../../../shared/artifact.ts"
import type { Thread } from "../../../shared/domain.ts"
import type { ProjectGroup, RowState } from "../../../shared/threadStatus.ts"
import { useProjectThreads } from "../../lib/projectThreads.ts"
import { artifactsAtom } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { usePullRequests } from "../../stores/pullRequests.ts"
import { Button } from "../ui/button.tsx"
import { Collapsible, CollapsibleContent } from "../ui/collapsible.tsx"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx"
import { Input } from "../ui/input.tsx"
import { PanelSectionTrigger, ProjectArtifacts } from "./ProjectArtifacts.tsx"
import { continueThreads, isInterrupted, isUnread, type ProjectThread, ProjectThreadRow } from "./ProjectThreadRow.tsx"
import { ViewBody } from "./Section.tsx"

const PAGE = 8
const noArtifacts: ReadonlyArray<Artifact> = []

const causes: ReadonlyArray<RowState> = [
  "awaiting_approval",
  "unseen_failed",
  "pr_conflicting",
  "pr_checksFailing",
  "pr_changesRequested",
  "interrupted",
  "limited",
]

const groups: ReadonlyArray<{ readonly id: ProjectGroup; readonly title: () => string }> = [
  { id: "needsYou", title: m.project_threads_needs_you },
  { id: "review", title: m.project_threads_review },
  { id: "working", title: m.project_threads_working },
  { id: "finished", title: m.project_threads_idle },
  { id: "settled", title: m.sidebar_settled },
]

const filters = [
  { id: "unread", label: m.project_threads_filter_unread },
  { id: "artifacts", label: m.project_threads_filter_artifacts },
  { id: "pullRequests", label: m.project_threads_filter_pull_requests },
] as const

type Filter = (typeof filters)[number]["id"]

export function BotView({ thread: host }: { thread: Thread }) {
  const threadsIn = useProjectThreads(host.projectId)
  const allArtifacts = AsyncResult.getOrElse(useAtomValue(artifactsAtom), () => noArtifacts)
  const linksByThread = usePullRequests((store) => store.byThreadId)
  const [query, setQuery] = useState("")
  const [active, setActive] = useState<ReadonlySet<Filter>>(new Set())
  const searchRef = useRef<HTMLInputElement>(null)
  const clearSearch = () => {
    startTransition(() => setQuery(""))
    searchRef.current?.focus()
  }
  const clearAll = () => {
    startTransition(() => setActive(new Set()))
    clearSearch()
  }

  const grouped = groups.map(({ id, title }) => ({
    id,
    title: title(),
    rows: threadsIn(id).toSorted((a, b) => causes.indexOf(a.cause) - causes.indexOf(b.cause)),
  }))
  const members = new Set([host.id, ...grouped.flatMap(({ rows }) => rows.map(({ thread }) => thread.id))])
  const artifacts = allArtifacts.filter(({ threadId }) => threadId !== undefined && members.has(threadId))
  const latestArtifact = new Map(artifacts.toReversed().map((artifact) => [artifact.threadId, artifact]))

  const wanted = query.trim().toLocaleLowerCase()
  const matches = ({ title }: { readonly title: string }) => title.toLocaleLowerCase().includes(wanted)
  const passes: Record<Filter, (row: ProjectThread) => boolean> = {
    unread: isUnread,
    artifacts: ({ thread }) => latestArtifact.has(thread.id),
    pullRequests: ({ thread }) => (linksByThread[thread.id] ?? []).length > 0,
  }
  const narrowed = wanted !== "" || active.size > 0
  const shown = grouped
    .map((group) => ({
      ...group,
      rows: group.rows.filter((row) => matches(row.thread) && [...active].every((filter) => passes[filter](row))),
    }))
    .filter(({ rows }) => rows.length > 0)
  const shownArtifacts = artifacts.filter(matches)
  const hasThreads = members.size > 1

  return (
    <ViewBody>
      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute inset-y-0 start-2.5 my-auto size-3.5 text-muted-foreground"
          />
          <Input
            ref={searchRef}
            type="search"
            aria-label={m.project_threads_search()}
            placeholder={m.project_threads_search()}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="px-8 [&::-webkit-search-cancel-button]:hidden"
          />
          {query !== "" && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={m.search_clear()}
              title={m.search_clear()}
              onClick={clearSearch}
              className="absolute inset-y-0 end-1 my-auto text-muted-foreground"
            >
              <CloseIcon aria-hidden />
            </Button>
          )}
        </div>
        <FilterMenu active={active} onChange={setActive} />
      </div>
      <ProjectArtifacts hostId={host.id} artifacts={shownArtifacts} />
      {shown.length === 0 && (shownArtifacts.length === 0 || active.size > 0 || !narrowed) && (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-muted-foreground">
            {hasThreads || narrowed ? m.project_threads_no_match() : m.project_threads_empty()}
          </p>
          {narrowed && (
            <Button variant="outline" size="xs" onClick={clearAll}>
              {active.size > 0 ? m.pr_page_clear_filters() : m.search_clear()}
            </Button>
          )}
        </div>
      )}
      {shown.map(({ id, title, rows }) => (
        <ThreadGroup
          key={`${id} ${narrowed}`}
          hostId={host.id}
          title={title}
          rows={rows}
          latestArtifact={latestArtifact}
          defaultOpen={narrowed || id !== "settled"}
        />
      ))}
    </ViewBody>
  )
}

function FilterMenu({
  active,
  onChange,
}: {
  active: ReadonlySet<Filter>
  onChange: (active: ReadonlySet<Filter>) => void
}) {
  const label = active.size === 0 ? m.project_threads_filter() : m.project_threads_filter_active({ count: active.size })
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} title={label} />}>
        {active.size === 0 ? <FilterIcon aria-hidden /> : <FilterFillIcon aria-hidden className="text-working" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {filters.map((filter) => (
          <DropdownMenuCheckboxItem
            key={filter.id}
            checked={active.has(filter.id)}
            onCheckedChange={(checked) =>
              onChange(
                checked ? new Set([...active, filter.id]) : new Set([...active].filter((id) => id !== filter.id)),
              )
            }
          >
            {filter.label()}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ThreadGroup({
  hostId,
  title,
  rows,
  latestArtifact,
  defaultOpen,
}: {
  hostId: string
  title: string
  rows: ReadonlyArray<ProjectThread>
  latestArtifact: ReadonlyMap<string | undefined, Artifact>
  defaultOpen: boolean
}) {
  const headingId = useId()
  const [limit, setLimit] = useState(PAGE)
  const hidden = rows.length - limit
  const interrupted = rows.filter(isInterrupted)

  return (
    <Collapsible
      defaultOpen={defaultOpen}
      render={<section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-1" />}
    >
      <div className="flex min-w-0 items-center gap-2">
        <PanelSectionTrigger id={headingId} title={title} count={rows.length} />
        {interrupted.length > 1 && (
          <Button variant="outline" size="xs" action={() => continueThreads(interrupted)}>
            {m.project_threads_continue_all()}
          </Button>
        )}
      </div>
      <CollapsibleContent>
        <ul className="flex flex-col">
          {rows.slice(0, limit).map((row) => (
            <ProjectThreadRow
              key={row.thread.id}
              hostId={hostId}
              row={row}
              artifact={latestArtifact.get(row.thread.id)}
            />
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

import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { Cause } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useEffectEvent, useRef, useState } from "react"
import type { Project, PullRequestListItem, RepositoryPullRequests } from "../../../shared/domain.ts"
import { groupProjects } from "../../../shared/projectGroups.ts"
import { environmentOf } from "../../lib/environments.ts"
import { usePanelLayout } from "../../lib/panelLayout.ts"
import { clampSize, PULL_REQUEST_LIST_BOUNDS, SIDE_PANEL_BOUNDS, type SizeBounds } from "../../lib/panelSize.ts"
import {
  defaultPullRequestFilters,
  filterPullRequests,
  matchesProjectRepositories,
  matchesRepository,
  type PullRequestFilters,
  type PullRequestGroupMode,
  type PullRequestLens,
  type PullRequestRepositoryOption,
  type PullRequestTriageBucket,
  repositoryFilterKey,
  triageBucketOf,
} from "../../lib/pullRequestFilters.ts"
import { pullRequestStacks, type StackNode } from "../../lib/pullRequestStack.ts"
import { familyOf, projectsAtom, repositoryPullRequestsAtom } from "../../lib/rpc.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { usePullRequestPage } from "../../stores/pullRequestPage.ts"
import { loadAllPullRequestsAtom, usePullRequests } from "../../stores/pullRequests.ts"
import { recordPullRequestMeta } from "../../stores/pullRequestViews.ts"
import { ErrorNotice } from "../ErrorNotice.tsx"
import { ResizeHandle } from "../ResizeHandle.tsx"
import { ViewBody } from "../sidePanel/Section.tsx"
import { Button } from "../ui/button.tsx"
import { SkeletonList } from "../ui/skeleton.tsx"
import { PullRequestPanel } from "./PullRequestPanel.tsx"
import { PullRequestsPageRow, ROW_ATTRIBUTE } from "./PullRequestsPageRow.tsx"
import { computeToolbarStats, PullRequestsPageActions, PullRequestsPageFilters } from "./PullRequestsPageToolbar.tsx"
import { ArrowLeftIcon, CheckCircleIcon, WarningIcon } from "@hinacode/icons"
import { isEditableTarget } from "../../lib/editableTarget.ts"

interface PullRequestsPageProps {
  readonly url: string | undefined
  readonly onSelect: (url: string | undefined) => void
}

type ProjectPullRequests = AsyncResult.AsyncResult<ReadonlyArray<RepositoryPullRequests>, unknown>

const projectPullRequestsAtom = familyOf((projectIds: ReadonlyArray<string>) =>
  Atom.make((get): ReadonlyArray<ProjectPullRequests> => projectIds.map((id) => get(repositoryPullRequestsAtom(id)))),
)

const sourceProjects = (projects: ReadonlyArray<Project>) =>
  groupProjects(projects)
    .map((group) => group.projects[0])
    .filter((project) => project.kind === "folder")

const focusRow = (url: string) =>
  document.querySelector<HTMLElement>(`[${ROW_ATTRIBUTE}="${CSS.escape(url)}"]`)?.focus()

const collectRepositoryOptions = (
  projects: ReadonlyArray<Project>,
  results: ReadonlyArray<ProjectPullRequests>,
): ReadonlyArray<PullRequestRepositoryOption> =>
  projects.flatMap((project, index): ReadonlyArray<PullRequestRepositoryOption> => {
    const result = results[index]
    if (!result || !AsyncResult.isSuccess(result)) return []
    if (result.value.length === 0) {
      return [{ key: project.id, label: project.name, count: 0 }]
    }
    return result.value.map((repository) => ({
      key: repositoryFilterKey(project.id, repository.folder),
      label: repository.folder === null ? project.name : `${project.name}/${repository.folder}`,
      count: repository.pullRequests.length,
    }))
  })

const MIN_SPLIT_WIDTH = PULL_REQUEST_LIST_BOUNDS.min + SIDE_PANEL_BOUNDS.min

function useContainerWidth(ref: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState<number | null>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => setWidth(Math.floor(element.getBoundingClientRect().width))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return width
}

export function PullRequestsPage({ url, onSelect }: PullRequestsPageProps) {
  const projects = useAtomValue(projectsAtom)
  const refreshProjects = useAtomRefresh(projectsAtom)
  useAtomValue(loadAllPullRequestsAtom)
  const filters = usePullRequestPage((state) => state.filters)
  const sources = sourceProjects(AsyncResult.getOrElse(projects, (): ReadonlyArray<Project> => []))
  const projectIds = sources.map((project) => project.id)
  const results = useAtomValue(projectPullRequestsAtom(projectIds))
  const linkedThreads = useLinkedThreads()
  const repositories = collectRepositoryOptions(sources, results)

  const loadedItems = sources.flatMap((project, index) => {
    const result = results[index]
    if (!result || !AsyncResult.isSuccess(result)) return []
    return result.value
      .filter((repository) => matchesRepository(project.id, repository.folder, filters.repositories))
      .flatMap((repository) => repository.pullRequests)
  })
  const anySucceeded = results.some(AsyncResult.isSuccess)
  const stats = anySucceeded ? computeToolbarStats(loadedItems, linkedThreads) : null

  useEffect(() => {
    const items = results
      .filter(AsyncResult.isSuccess)
      .flatMap((result) => result.value.flatMap((repository) => repository.pullRequests))
    if (items.length === 0) return
    recordPullRequestMeta(
      items.map((item) => [item.url, { status: item.status, title: item.title, checks: item.checks }] as const),
    )
  }, [results])

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-3 px-4 pt-5 pb-4 window-drag @sm:px-6">
        <div className="flex items-center gap-3">
          <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">{m.pr_page_title()}</h1>
          <PullRequestsPageActions projectIds={projectIds} />
        </div>
        <PullRequestsPageFilters stats={stats} repositories={repositories} />
      </header>
      {AsyncResult.builder(projects)
        .onInitial(() => <SkeletonList label={m.pr_page_loading()} className="p-6" rowClassName="h-12" />)
        .onFailure((cause) => (
          <div className="flex flex-col items-start gap-2 p-6">
            <ErrorNotice cause={Cause.squash(cause)} describe={(message) => m.pr_page_load_failed({ message })} />
            <Button variant="outline" size="sm" onClick={refreshProjects}>
              {m.common_retry()}
            </Button>
          </div>
        ))
        .onSuccess(() => (
          <PullRequestsBody
            projects={sources}
            results={results}
            linkedThreads={linkedThreads}
            url={url}
            onSelect={onSelect}
          />
        ))
        .orNull()}
    </div>
  )
}

interface ScopedPullRequest {
  readonly project: Project
  readonly repository: RepositoryPullRequests
  readonly pullRequest: PullRequestListItem
}

function PullRequestsBody({
  projects,
  results,
  linkedThreads,
  url,
  onSelect,
}: {
  projects: ReadonlyArray<Project>
  results: ReadonlyArray<ProjectPullRequests>
  linkedThreads: ReadonlyMap<string, string>
  url: string | undefined
  onSelect: (url: string | undefined) => void
}) {
  const filters = usePullRequestPage((state) => state.filters)
  const groupBy = usePullRequestPage((state) => state.groupBy)
  const lens = usePullRequestPage((state) => state.lens)
  const listWidth = usePullRequestPage((state) => state.listWidth)
  const setListWidth = usePullRequestPage((state) => state.setListWidth)
  const bodyRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const containerWidth = useContainerWidth(bodyRef)
  const compact = usePanelLayout() === "compact"
  const singlePane = compact || (containerWidth !== null && containerWidth < MIN_SPLIT_WIDTH)
  const listBounds: SizeBounds = {
    min: PULL_REQUEST_LIST_BOUNDS.min,
    max:
      containerWidth === null
        ? PULL_REQUEST_LIST_BOUNDS.max
        : Math.max(
            PULL_REQUEST_LIST_BOUNDS.min,
            Math.min(PULL_REQUEST_LIST_BOUNDS.max, containerWidth - SIDE_PANEL_BOUNDS.min),
          ),
  }

  const visibleEntries = collectVisibleEntries(projects, results, filters, lens, groupBy, linkedThreads)
  const owner = url === undefined ? undefined : findEntry(projects, results, url)?.project

  const handleGlobalKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || isEditableTarget(event.target)) return
    if (event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key !== "j" && event.key !== "k") return
    if (visibleEntries.length === 0) return
    event.preventDefault()
    const currentIndex = visibleEntries.findIndex((entry) => entry.pullRequest.url === url)
    const nextIndex =
      currentIndex === -1
        ? 0
        : Math.max(0, Math.min(visibleEntries.length - 1, currentIndex + (event.key === "j" ? 1 : -1)))
    const target = visibleEntries[nextIndex]
    if (target) onSelect(target.pullRequest.url)
  })

  useEffect(() => {
    window.addEventListener("keydown", handleGlobalKeyDown)
    return () => window.removeEventListener("keydown", handleGlobalKeyDown)
  }, [])

  const list = (
    <PullRequestList
      projects={projects}
      results={results}
      filters={filters}
      groupBy={groupBy}
      lens={lens}
      selected={url}
      linkedThreads={linkedThreads}
      onSelect={onSelect}
    />
  )

  const detail =
    url === undefined ? (
      <QuickJump entries={visibleEntries} onSelect={onSelect} />
    ) : (
      // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Escape bubbles up from the panel.
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return
          if (!event.currentTarget.contains(event.target as Node)) return
          focusRow(url)
        }}
      >
        {singlePane && (
          <div className="shrink-0 px-4 pb-2">
            <Button variant="ghost" size="sm" onClick={() => onSelect(undefined)}>
              <ArrowLeftIcon aria-hidden />
              {m.pr_page_back()}
            </Button>
          </div>
        )}
        <ViewBody>
          <PullRequestPanel key={url} url={url} environment={environmentOf(owner)} threadId={null} />
        </ViewBody>
      </div>
    )

  return (
    <div ref={bodyRef} className={cn("flex min-h-0 min-w-0 flex-1", !singlePane && "border-t border-border")}>
      {singlePane ? (
        url === undefined ? (
          list
        ) : (
          detail
        )
      ) : (
        <>
          <div
            ref={listRef}
            style={{
              width: listWidth === null ? "clamp(20rem, 40%, 36rem)" : clampSize(listBounds, listWidth),
              minWidth: listBounds.min,
              maxWidth: listBounds.max,
            }}
            className="relative flex min-h-0 shrink-0 flex-col border-r border-border"
          >
            {list}
            <ResizeHandle
              label={m.pr_page_list_resize()}
              edge="right"
              targetRef={listRef}
              bounds={listBounds}
              onResize={setListWidth}
              onReset={() => setListWidth(null)}
            />
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">{detail}</div>
        </>
      )}
    </div>
  )
}

function QuickJump({
  entries,
  onSelect,
}: {
  entries: ReadonlyArray<ScopedPullRequest>
  onSelect: (url: string) => void
}) {
  const topAttention = entries.find((entry) => triageBucketOf(entry.pullRequest) === "attention")
  const topReady = entries.find((entry) => triageBucketOf(entry.pullRequest) === "ready")

  return (
    <div className="m-auto flex max-w-md flex-col items-center gap-4 p-6 text-center">
      <p className="text-sm text-muted-foreground">{m.pr_page_pick()}</p>
      {(topAttention !== undefined || topReady !== undefined) && (
        <div className="flex flex-wrap justify-center gap-2">
          {topAttention && (
            <Button variant="outline" size="xs" onClick={() => onSelect(topAttention.pullRequest.url)}>
              <WarningIcon aria-hidden className="size-3.5 text-attention" />
              {`${m.pr_page_triage_attention()} · #${topAttention.pullRequest.number}`}
            </Button>
          )}
          {topReady && (
            <Button variant="outline" size="xs" onClick={() => onSelect(topReady.pullRequest.url)}>
              <CheckCircleIcon aria-hidden className="size-3.5 text-success" />
              {`${m.pr_page_triage_ready()} · #${topReady.pullRequest.number}`}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

const findEntry = (
  projects: ReadonlyArray<Project>,
  results: ReadonlyArray<ProjectPullRequests>,
  url: string,
): ScopedPullRequest | undefined => {
  for (let index = 0; index < projects.length; index++) {
    const result = results[index]
    if (!result || !AsyncResult.isSuccess(result)) continue
    for (const repository of result.value) {
      const pullRequest = repository.pullRequests.find((item) => item.url === url)
      if (pullRequest) return { project: projects[index]!, repository, pullRequest }
    }
  }
  return undefined
}

const triageBuckets: ReadonlyArray<{ key: PullRequestTriageBucket; label: () => string }> = [
  { key: "attention", label: m.pr_page_triage_attention },
  { key: "ready", label: m.pr_page_triage_ready },
  { key: "active", label: m.pr_page_triage_active },
  { key: "drafts", label: m.pr_page_triage_drafts },
]

const collectVisibleEntries = (
  projects: ReadonlyArray<Project>,
  results: ReadonlyArray<ProjectPullRequests>,
  filters: PullRequestFilters,
  lens: PullRequestLens,
  groupBy: PullRequestGroupMode,
  linkedThreads: ReadonlyMap<string, string>,
): ReadonlyArray<ScopedPullRequest> => {
  const entries: Array<ScopedPullRequest> = []
  projects.forEach((project, index) => {
    const result = results[index]
    if (!result || !AsyncResult.isSuccess(result)) return
    for (const repository of result.value) {
      if (!matchesRepository(project.id, repository.folder, filters.repositories)) continue
      const matching = filterPullRequests(repository.pullRequests, filters, { lens, linkedThreads })
      for (const pullRequest of matching) entries.push({ project, repository, pullRequest })
    }
  })
  if (groupBy === "repository") return entries
  return triageBuckets.flatMap(({ key }) => entries.filter((entry) => triageBucketOf(entry.pullRequest) === key))
}

const useLinkedThreads = () => {
  const byThreadId = usePullRequests((state) => state.byThreadId)
  const linked = new Map<string, string>()
  for (const [threadId, links] of Object.entries(byThreadId)) {
    for (const link of links) if (!linked.has(link.url)) linked.set(link.url, threadId)
  }
  return linked
}

const moveFocus = (event: KeyboardEvent<HTMLElement>) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(`[${ROW_ATTRIBUTE}]`)]
  const index = rows.indexOf(event.target as HTMLElement)
  if (index === -1) return
  event.preventDefault()
  rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus()
}

interface PullRequestListProps {
  readonly projects: ReadonlyArray<Project>
  readonly results: ReadonlyArray<ProjectPullRequests>
  readonly filters: PullRequestFilters
  readonly groupBy: PullRequestGroupMode
  readonly lens: PullRequestLens
  readonly selected: string | undefined
  readonly linkedThreads: ReadonlyMap<string, string>
  readonly onSelect: (url: string) => void
}

function PullRequestList({
  projects,
  results,
  filters,
  groupBy,
  lens,
  selected,
  linkedThreads,
  onSelect,
}: PullRequestListProps) {
  const setFilters = usePullRequestPage((state) => state.setFilters)
  const clearLens = usePullRequestPage((state) => state.clearLens)
  const visibleProjects = projects
    .map((project, index) => ({ project, result: results[index]! }))
    .filter(({ project }) => matchesProjectRepositories(project.id, filters.repositories))
  const loaded = results.filter(AsyncResult.isSuccess).flatMap((result) => result.value)
  const total = loaded.reduce((sum, repository) => sum + repository.pullRequests.length, 0)
  const shown = visibleProjects.reduce((sum, { project, result }) => {
    if (!AsyncResult.isSuccess(result)) return sum
    return (
      sum +
      result.value
        .filter((repository) => matchesRepository(project.id, repository.folder, filters.repositories))
        .reduce(
          (repoSum, repository) =>
            repoSum + filterPullRequests(repository.pullRequests, filters, { lens, linkedThreads }).length,
          0,
        )
    )
  }, 0)
  const settled = visibleProjects.every(({ result }) => AsyncResult.isSuccess(result))

  if (projects.length === 0) return <EmptyState title={m.pr_page_no_projects()} hint={m.pr_page_no_projects_hint()} />
  if (visibleProjects.length === 0 || (settled && total > 0 && shown === 0))
    return (
      <EmptyState title={m.pr_page_none_match()}>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setFilters(defaultPullRequestFilters)
            clearLens()
          }}
        >
          {m.pr_page_clear_filters()}
        </Button>
      </EmptyState>
    )
  if (settled && total === 0) return <EmptyState title={m.pr_page_none_open()} />

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Arrow keys bubble up from the rows.
    <section
      aria-label={m.pr_page_title()}
      className="min-h-0 min-w-0 flex-1 scrollbar-gutter-stable overflow-y-auto"
      onKeyDown={moveFocus}
    >
      <div className="flex flex-col gap-4 px-2.5 py-3">
        {groupBy === "triage" ? (
          <TriageSections
            projects={projects}
            results={results}
            filters={filters}
            lens={lens}
            selected={selected}
            linkedThreads={linkedThreads}
            onSelect={onSelect}
          />
        ) : (
          visibleProjects.map(({ project, result }) => (
            <ProjectSection
              key={project.id}
              project={project}
              result={result}
              filters={filters}
              lens={lens}
              selected={selected}
              linkedThreads={linkedThreads}
              onSelect={onSelect}
            />
          ))
        )}
      </div>
    </section>
  )
}

function TriageSections({
  projects,
  results,
  filters,
  lens,
  selected,
  linkedThreads,
  onSelect,
}: Omit<PullRequestListProps, "groupBy">) {
  const entries = collectVisibleEntries(projects, results, filters, lens, "repository", linkedThreads)
  const multipleRepos = new Set(entries.map((entry) => `${entry.project.id}:${entry.repository.folder ?? ""}`)).size > 1

  return (
    <>
      {triageBuckets.map(({ key, label }) => {
        const bucketEntries = entries.filter((entry) => triageBucketOf(entry.pullRequest) === key)
        if (bucketEntries.length === 0) return null
        const headingId = `pull-requests-triage-${key}`
        return (
          <section key={key} aria-labelledby={headingId} className="flex flex-col gap-1">
            <div className="flex items-center gap-2 px-2.5">
              <h2 id={headingId} className="truncate text-sm font-medium">
                {label()}
              </h2>
              <span className="font-mono text-xs text-muted-foreground tabular-nums">{bucketEntries.length}</span>
            </div>
            <ul aria-label={label()} className="flex flex-col gap-0.5">
              {bucketEntries.map(({ project, repository, pullRequest }) => (
                <PullRequestsPageRow
                  key={pullRequest.url}
                  project={project}
                  repository={repository}
                  pullRequest={pullRequest}
                  selected={pullRequest.url === selected}
                  linkedThreadId={linkedThreads.get(pullRequest.url)}
                  repositoryBadge={
                    multipleRepos
                      ? repository.folder
                        ? `${project.name}/${repository.folder}`
                        : project.name
                      : undefined
                  }
                  onSelect={onSelect}
                />
              ))}
            </ul>
          </section>
        )
      })}
      {projects.map((project, index) => {
        if (!matchesProjectRepositories(project.id, filters.repositories)) return null
        const result = results[index]!
        if (AsyncResult.isSuccess(result)) return null
        return (
          <ProjectSection
            key={project.id}
            project={project}
            result={result}
            filters={filters}
            lens={lens}
            selected={selected}
            linkedThreads={linkedThreads}
            onSelect={onSelect}
          />
        )
      })}
    </>
  )
}

function EmptyState({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <p className="text-sm font-medium">{title}</p>
      {hint && <p className="max-w-sm text-sm text-pretty text-muted-foreground">{hint}</p>}
      {children}
    </div>
  )
}

function ProjectSection({
  project,
  result,
  filters,
  lens,
  selected,
  linkedThreads,
  onSelect,
}: Omit<PullRequestListProps, "projects" | "results" | "groupBy"> & { project: Project; result: ProjectPullRequests }) {
  const retry = useAtomRefresh(repositoryPullRequestsAtom(project.id))
  const headingId = `pull-requests-${project.id}`

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <h2 id={headingId} className="truncate px-2.5 text-sm font-medium" title={project.name}>
        {project.name}
      </h2>
      {AsyncResult.builder(result)
        .onInitial(() => <SkeletonList label={m.pr_page_loading()} rows={2} className="px-2.5" rowClassName="h-10" />)
        .onFailure((cause) => (
          <div className="flex flex-col items-start gap-2 px-2.5 py-1">
            <ErrorNotice cause={Cause.squash(cause)} describe={(message) => m.pr_page_load_failed({ message })} />
            <Button variant="outline" size="xs" onClick={retry}>
              {m.common_retry()}
            </Button>
          </div>
        ))
        .onSuccess((repositories) => {
          const visible = repositories.filter((repository) =>
            matchesRepository(project.id, repository.folder, filters.repositories),
          )
          return visible.every((repository) => repository.pullRequests.length === 0) ? (
            <p className="px-2.5 py-1 text-xs text-muted-foreground">{m.pr_page_none_open()}</p>
          ) : (
            visible.map((repository) => (
              <RepositoryRows
                key={`${repository.repository}:${repository.folder ?? ""}`}
                project={project}
                repository={repository}
                filters={filters}
                lens={lens}
                selected={selected}
                linkedThreads={linkedThreads}
                onSelect={onSelect}
              />
            ))
          )
        })
        .orNull()}
    </section>
  )
}

function RepositoryRows({
  project,
  repository,
  filters,
  lens,
  selected,
  linkedThreads,
  onSelect,
}: Omit<PullRequestListProps, "projects" | "results" | "groupBy"> & {
  project: Project
  repository: RepositoryPullRequests
}) {
  const rows = filterPullRequests(repository.pullRequests, filters, { lens, linkedThreads })
  const label = repository.folder ?? repository.repository
  const byUrl = new Map(rows.map((row) => [row.url, row]))
  const stacks = pullRequestStacks(
    rows.map((row) => row.url),
    rows,
  )

  return (
    <div className="flex flex-col gap-0.5">
      {repository.folder !== null && (
        <h3 className="truncate px-2.5 pt-1 font-mono text-xs text-muted-foreground" title={repository.repository}>
          {repository.folder}
        </h3>
      )}
      {rows.length === 0 ? (
        <p className="px-2.5 py-1 text-xs text-muted-foreground">
          {repository.pullRequests.length === 0 ? m.pr_page_none_open() : m.pr_page_group_filtered()}
        </p>
      ) : (
        <StackRows
          stacks={stacks}
          byUrl={byUrl}
          project={project}
          repository={repository}
          selected={selected}
          linkedThreads={linkedThreads}
          onSelect={onSelect}
          ariaLabel={label}
        />
      )}
    </div>
  )
}

const MAX_INDENT_DEPTH = 3

function StackRows({
  stacks,
  byUrl,
  project,
  repository,
  selected,
  linkedThreads,
  onSelect,
  ariaLabel,
  depth = 0,
}: {
  stacks: ReadonlyArray<StackNode>
  byUrl: ReadonlyMap<string, PullRequestListItem>
  project: Project
  repository: RepositoryPullRequests
  selected: string | undefined
  linkedThreads: ReadonlyMap<string, string>
  onSelect: (url: string) => void
  ariaLabel?: string | undefined
  depth?: number | undefined
}) {
  return (
    <ul
      aria-label={ariaLabel}
      className={cn(
        "flex flex-col gap-0.5",
        depth > 0 && depth <= MAX_INDENT_DEPTH && "ms-3.5 border-s border-border ps-1.5",
      )}
    >
      {stacks.map((node) => {
        const pullRequest = byUrl.get(node.url)
        if (!pullRequest) return null
        return (
          <PullRequestsPageRow
            key={pullRequest.url}
            project={project}
            repository={repository}
            pullRequest={pullRequest}
            selected={pullRequest.url === selected}
            linkedThreadId={linkedThreads.get(pullRequest.url)}
            stacked={depth > 0}
            onSelect={onSelect}
          >
            {node.children.length > 0 && (
              <StackRows
                stacks={node.children}
                byUrl={byUrl}
                project={project}
                repository={repository}
                selected={selected}
                linkedThreads={linkedThreads}
                onSelect={onSelect}
                depth={depth + 1}
              />
            )}
          </PullRequestsPageRow>
        )
      })}
    </ul>
  )
}

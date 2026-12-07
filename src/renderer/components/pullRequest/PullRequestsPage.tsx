import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { Cause } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import type { KeyboardEvent, ReactNode } from "react"
import type { Project, RepositoryPullRequests } from "../../../shared/domain.ts"
import { groupProjects } from "../../../shared/projectGroups.ts"
import { environmentOf } from "../../lib/environments.ts"
import { usePanelLayout } from "../../lib/panelLayout.ts"
import { defaultPullRequestFilters, filterPullRequests, type PullRequestFilters } from "../../lib/pullRequestFilters.ts"
import { familyOf, projectsAtom, repositoryPullRequestsAtom } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { usePullRequestPage } from "../../stores/pullRequestPage.ts"
import { loadAllPullRequestsAtom, usePullRequests } from "../../stores/pullRequests.ts"
import { ErrorNotice } from "../ErrorNotice.tsx"
import { Button } from "../ui/button.tsx"
import { SkeletonList } from "../ui/skeleton.tsx"
import { ViewBody } from "../sidePanel/Section.tsx"
import { PullRequestPanel } from "./PullRequestPanel.tsx"
import { PullRequestsPageActions, PullRequestsPageFilters } from "./PullRequestsPageToolbar.tsx"
import { PullRequestsPageRow, ROW_ATTRIBUTE } from "./PullRequestsPageRow.tsx"
import { ArrowLeftIcon } from "@hinacode/icons"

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
    .filter((project) => project.kind !== "chats")

const focusRow = (url: string) =>
  document.querySelector<HTMLElement>(`[${ROW_ATTRIBUTE}="${CSS.escape(url)}"]`)?.focus()

export function PullRequestsPage({ url, onSelect }: PullRequestsPageProps) {
  const projects = useAtomValue(projectsAtom)
  const refreshProjects = useAtomRefresh(projectsAtom)
  useAtomValue(loadAllPullRequestsAtom)
  const sources = sourceProjects(AsyncResult.getOrElse(projects, (): ReadonlyArray<Project> => []))

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-3 px-6 pt-5 pb-4 window-drag">
        <div className="flex items-center gap-3">
          <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">{m.pr_page_title()}</h1>
          <PullRequestsPageActions projectIds={sources.map((project) => project.id)} />
        </div>
        <PullRequestsPageFilters />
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
        .onSuccess(() => <PullRequestsBody projects={sources} url={url} onSelect={onSelect} />)
        .orNull()}
    </div>
  )
}

function PullRequestsBody({
  projects,
  url,
  onSelect,
}: {
  projects: ReadonlyArray<Project>
  url: string | undefined
  onSelect: (url: string | undefined) => void
}) {
  const projectIds = projects.map((project) => project.id)
  const results = useAtomValue(projectPullRequestsAtom(projectIds))
  const filters = usePullRequestPage((state) => state.filters)
  const compact = usePanelLayout() === "compact"
  const linkedThreads = useLinkedThreads()
  const owner = url === undefined ? undefined : projects[results.findIndex((result) => contains(result, url))]

  const list = (
    <PullRequestList
      projects={projects}
      results={results}
      filters={filters}
      selected={url}
      linkedThreads={linkedThreads}
      onSelect={onSelect}
    />
  )

  const detail =
    url === undefined ? (
      <p className="m-auto p-6 text-sm text-muted-foreground">{m.pr_page_pick()}</p>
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
        {compact && (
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

  if (compact) return url === undefined ? list : detail
  return (
    <div className="flex min-h-0 flex-1 border-t border-border">
      <div className="flex min-h-0 w-2/5 max-w-xl min-w-80 shrink-0 flex-col border-r border-border">{list}</div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{detail}</div>
    </div>
  )
}

const contains = (result: ProjectPullRequests, url: string) =>
  AsyncResult.isSuccess(result) &&
  result.value.some((repository) => repository.pullRequests.some((pullRequest) => pullRequest.url === url))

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
  readonly selected: string | undefined
  readonly linkedThreads: ReadonlyMap<string, string>
  readonly onSelect: (url: string) => void
}

function PullRequestList({ projects, results, filters, selected, linkedThreads, onSelect }: PullRequestListProps) {
  const setFilters = usePullRequestPage((state) => state.setFilters)
  const loaded = results.filter(AsyncResult.isSuccess).flatMap((result) => result.value)
  const total = loaded.reduce((sum, repository) => sum + repository.pullRequests.length, 0)
  const shown = loaded.reduce((sum, repository) => sum + filterPullRequests(repository.pullRequests, filters).length, 0)
  const settled = results.every(AsyncResult.isSuccess)

  if (projects.length === 0) return <EmptyState title={m.pr_page_no_projects()} hint={m.pr_page_no_projects_hint()} />
  if (settled && total === 0) return <EmptyState title={m.pr_page_none_open()} />
  if (settled && shown === 0)
    return (
      <EmptyState title={m.pr_page_none_match()}>
        <Button variant="outline" size="sm" onClick={() => setFilters(defaultPullRequestFilters)}>
          {m.pr_page_clear_filters()}
        </Button>
      </EmptyState>
    )

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Arrow keys bubble up from the rows.
    <section
      aria-label={m.pr_page_title()}
      className="min-h-0 flex-1 scrollbar-gutter-both overflow-y-auto"
      onKeyDown={moveFocus}
    >
      <div className="flex flex-col gap-5 p-4">
        {projects.map((project, index) => (
          <ProjectSection
            key={project.id}
            project={project}
            result={results[index]!}
            filters={filters}
            selected={selected}
            linkedThreads={linkedThreads}
            onSelect={onSelect}
          />
        ))}
      </div>
    </section>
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
  selected,
  linkedThreads,
  onSelect,
}: Omit<PullRequestListProps, "projects" | "results"> & { project: Project; result: ProjectPullRequests }) {
  const retry = useAtomRefresh(repositoryPullRequestsAtom(project.id))
  const headingId = `pull-requests-${project.id}`

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <h2 id={headingId} className="truncate px-2 text-sm font-medium" title={project.name}>
        {project.name}
      </h2>
      {AsyncResult.builder(result)
        .onInitial(() => <SkeletonList label={m.pr_page_loading()} rows={2} className="px-2" rowClassName="h-10" />)
        .onFailure((cause) => (
          <div className="flex flex-col items-start gap-2 px-2 py-1">
            <ErrorNotice cause={Cause.squash(cause)} describe={(message) => m.pr_page_load_failed({ message })} />
            <Button variant="outline" size="xs" onClick={retry}>
              {m.common_retry()}
            </Button>
          </div>
        ))
        .onSuccess((repositories) =>
          repositories.every((repository) => repository.pullRequests.length === 0) ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">{m.pr_page_none_open()}</p>
          ) : (
            repositories.map((repository) => (
              <RepositoryRows
                key={`${repository.repository}:${repository.folder ?? ""}`}
                project={project}
                repository={repository}
                filters={filters}
                selected={selected}
                linkedThreads={linkedThreads}
                onSelect={onSelect}
              />
            ))
          ),
        )
        .orNull()}
    </section>
  )
}

function RepositoryRows({
  project,
  repository,
  filters,
  selected,
  linkedThreads,
  onSelect,
}: Omit<PullRequestListProps, "projects" | "results"> & { project: Project; repository: RepositoryPullRequests }) {
  const rows = filterPullRequests(repository.pullRequests, filters)
  const label = repository.folder ?? repository.repository

  return (
    <div className="flex flex-col gap-0.5">
      {repository.folder !== null && (
        <h3 className="truncate px-2 pt-1 font-mono text-xs text-muted-foreground" title={repository.repository}>
          {repository.folder}
        </h3>
      )}
      {rows.length === 0 ? (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          {repository.pullRequests.length === 0 ? m.pr_page_none_open() : m.pr_page_group_filtered()}
        </p>
      ) : (
        <ul aria-label={label} className="flex flex-col gap-0.5">
          {rows.map((pullRequest) => (
            <PullRequestsPageRow
              key={pullRequest.url}
              project={project}
              repository={repository}
              pullRequest={pullRequest}
              selected={pullRequest.url === selected}
              linkedThreadId={linkedThreads.get(pullRequest.url)}
              onSelect={onSelect}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

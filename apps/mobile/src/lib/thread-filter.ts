import { isProjectArchived, type Project, type Thread, type ThreadSearchHit } from "@shared/domain.ts"
import { type EnvironmentFilter, shownEnvironmentIds } from "@shared/environmentFilter.ts"
import { filterPickedProjects, groupProjects, type ProjectGroup } from "@shared/projectGroups.ts"
import type { ConnectionStatus } from "./connection"

export function shownServers(
  filter: EnvironmentFilter,
  servers: readonly { readonly id: string; readonly status: ConnectionStatus }[],
): ReadonlySet<string> | null {
  const shown = shownEnvironmentIds(
    filter,
    servers.map((server) => ({ id: server.id, offline: server.status === "offline" })),
  )
  return shown.size === servers.length ? null : shown
}

export interface ThreadFilter {
  readonly servers: ReadonlySet<string> | null
  readonly projectIds: readonly string[]
}

const onShown = (servers: ReadonlySet<string> | null, project: Project | undefined) =>
  servers === null || (project?.environmentId !== undefined && servers.has(project.environmentId))

const shownProjects = (filter: ThreadFilter, projects: readonly Project[]): readonly Project[] =>
  filterPickedProjects(
    projects.filter((project) => !isProjectArchived(project) && onShown(filter.servers, project)),
    filter.projectIds,
  )

type ProjectPlaces = ReadonlyMap<string, Project>

function threadsShown(
  { servers }: ThreadFilter,
  projects: readonly Project[],
  shown: readonly Project[],
  places: ProjectPlaces,
) {
  const ids = new Set(shown.map(({ id }) => id))
  const reachable = new Set(projects.filter((project) => onShown(servers, project)).map(({ id }) => id))
  return (threadId: string, projectId: string) => {
    const project = places.get(threadId)
    if (project !== undefined && isProjectArchived(project)) return false
    return ids.has(projectId) || (project !== undefined && ids.has(project.id) && reachable.has(projectId))
  }
}

export function withinFilter(
  filter: ThreadFilter,
  projects: readonly Project[],
  threads: readonly Thread[],
  places: ProjectPlaces = new Map(),
): { readonly projects: readonly Project[]; readonly threads: readonly Thread[] } {
  const shown = shownProjects(filter, projects)
  if (shown.length === projects.length) return { projects, threads }
  const shows = threadsShown(filter, projects, shown, places)
  return { projects: shown, threads: threads.filter(({ id, projectId }) => shows(id, projectId)) }
}

export function threadsOnServers(
  servers: ReadonlySet<string> | null,
  projects: readonly Project[],
  threads: readonly Thread[],
): readonly Thread[] {
  if (servers === null) return threads
  const reachable = new Set(projects.filter((project) => onShown(servers, project)).map(({ id }) => id))
  return threads.filter(({ projectId }) => reachable.has(projectId))
}

export function hitsWithinFilter(
  filter: ThreadFilter,
  projects: readonly Project[],
  hits: readonly ThreadSearchHit[],
  places: ProjectPlaces = new Map(),
): readonly ThreadSearchHit[] {
  const shown = shownProjects(filter, projects)
  if (shown.length === projects.length) return hits
  const shows = threadsShown(filter, projects, shown, places)
  return hits.filter(({ threadId, projectId }) => shows(threadId, projectId))
}

export const projectChoices = (servers: ReadonlySet<string> | null, projects: readonly Project[]) =>
  groupProjects(projects).filter((group) => group.projects.some((project) => onShown(servers, project)))

export const pickedGroups = (filter: ThreadFilter, projects: readonly Project[]): readonly ProjectGroup[] =>
  projectChoices(filter.servers, projects).filter((group) =>
    group.projects.some((project) => onShown(filter.servers, project) && filter.projectIds.includes(project.id)),
  )

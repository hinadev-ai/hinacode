import { isProjectArchived, type Project, type Thread } from "../../shared/domain.ts"
import { filterPickedProjects } from "../../shared/projectGroups.ts"
import {
  type EnvironmentFilter,
  type FilterableEnvironment,
  shownEnvironmentIds,
} from "../../shared/environmentFilter.ts"
import {
  earliestPinFirst,
  isProjectPinned,
  isStartedByBot,
  selectPinnedThreads,
  selectProjectChat,
  type ThreadsState,
} from "../stores/threads.ts"
import type { Cloud } from "./environments.ts"
import type { EnvironmentId } from "./rpc.ts"

const environmentOf = (project: Project): EnvironmentId => project.environmentId ?? null

export interface SidebarEnvironment extends FilterableEnvironment<EnvironmentId> {
  readonly cloud: Cloud | undefined
}

export const sidebarEnvironments = (
  projects: ReadonlyArray<Project>,
  clouds: ReadonlyArray<Cloud>,
): ReadonlyArray<SidebarEnvironment> => [
  ...(projects.some((project) => environmentOf(project) === null)
    ? [{ id: null, offline: false, cloud: undefined }]
    : []),
  ...clouds.map((cloud) => ({ id: cloud.id, offline: cloud.status === "offline", cloud })),
]

export const hiddenEnvironmentIds = (
  environments: ReadonlyArray<SidebarEnvironment>,
  filter: EnvironmentFilter,
): ReadonlySet<EnvironmentId> => {
  const shown = shownEnvironmentIds(filter, environments)
  return new Set(environments.map(({ id }) => id).filter((id) => !shown.has(id)))
}

export function filterSidebarProjects(
  projects: ReadonlyArray<Project>,
  hidden: ReadonlySet<EnvironmentId>,
  projectIds: ReadonlyArray<string>,
): ReadonlyArray<Project> {
  const shown = projects.filter((project) => project.kind !== "bot" && !hidden.has(environmentOf(project)))
  const picked = new Set(
    filterPickedProjects(
      shown.filter((project) => project.kind !== "chats"),
      projectIds,
    ),
  )
  return shown.filter((project) => project.kind === "chats" || picked.has(project))
}

export const selectSidebarPinned =
  (projects: ReadonlyArray<Project>, hidden: ReadonlySet<EnvironmentId>, projectIds: ReadonlyArray<string>) =>
  (state: Pick<ThreadsState, "byId" | "drafts" | "sidechats">): ReadonlyArray<Thread> => {
    const folderIds = new Set(filterSidebarProjects(projects, hidden, projectIds).map(({ id }) => id))
    const archivedIds = new Set(projects.filter(isProjectArchived).map(({ id }) => id))
    const threads = selectPinnedThreads(state).filter(
      (thread) =>
        folderIds.has(thread.projectId) &&
        !archivedIds.has(thread.projectId) &&
        !isStartedByBot(state, archivedIds, thread),
    )
    const chats = projects
      .filter(
        (project) => project.kind === "bot" && !archivedIds.has(project.id) && !hidden.has(environmentOf(project)),
      )
      .flatMap(({ id }) => selectProjectChat(id)(state) ?? [])
      .filter(isProjectPinned)
    return [...threads, ...chats].toSorted(earliestPinFirst)
  }

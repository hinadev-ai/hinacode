import { authorThreadIdOf, isProjectArchived, type Project, type PullRequest, type Thread } from "@shared/domain.ts"
import { startingProjectId } from "@shared/projectThreads.ts"
import { projectGroup, type ProjectGroup } from "@shared/threadStatus.ts"
import { copy } from "@/lib/copy"
import { isWorking, needsYou } from "@/lib/home-groups"
import { projectsByActivity } from "@/lib/projects"
import { type RowSignals, rowStatus } from "@/lib/row-reason"
import { newestFirst } from "@/stores/threads"

export type ProjectPlaces = ReadonlyMap<string, Project>

export function projectOfThread(
  thread: Thread,
  projects: readonly Project[],
  threadOf: (id: string) => Thread | undefined,
): Project | undefined {
  const isBot = (id: string) => (project: Project) => project.id === id && project.kind === "bot"
  const own = projects.find(isBot(thread.projectId))
  if (own !== undefined) return own
  const starter = startingProjectId(thread, (id) => threadOf(id)?.projectId)
  return starter === null ? undefined : projects.find(isBot(starter))
}

export function projectPlaces(projects: readonly Project[], threads: readonly Thread[]): ProjectPlaces {
  if (!projects.some(({ kind }) => kind === "bot")) return new Map()
  const byId = new Map(threads.map((thread) => [thread.id, thread]))
  return new Map(
    threads.flatMap((thread) => {
      const project = projectOfThread(thread, projects, (id) => byId.get(id))
      return project === undefined ? [] : [[thread.id, project] as const]
    }),
  )
}

export const placeLabel = (thread: Thread, project: Project | undefined, folder: string | undefined) => {
  if (project === undefined) return folder
  return project.id === thread.projectId
    ? copy("mobile_project")
    : [project.name, folder].filter((part) => part !== undefined).join(" · ")
}

export const projectMembers = (projectId: string, threads: readonly Thread[], places: ProjectPlaces) =>
  threads.filter(({ id, status }) => status !== "archived" && places.get(id)?.id === projectId)

const latestConversation = (projectId: string, members: readonly Thread[]) =>
  members
    .filter((thread) => thread.projectId === projectId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]

export function conversationOf(thread: Thread, projectId: string, threads: readonly Thread[], places: ProjectPlaces) {
  const members = projectMembers(projectId, threads, places)
  const byId = new Map(members.map((member) => [member.id, member]))
  const passed = new Set<string>()
  let starter: Thread | undefined = thread
  while (starter !== undefined && starter.projectId !== projectId && !passed.has(starter.id)) {
    passed.add(starter.id)
    starter = byId.get(authorThreadIdOf(starter) ?? "")
  }
  return starter?.projectId === projectId ? starter : latestConversation(projectId, members)
}

export interface ProjectSignals extends RowSignals {
  readonly inReview: ReadonlySet<string>
}

export interface ProjectSummary {
  readonly project: Project
  readonly conversation: Thread | undefined
  readonly unsettled: readonly Thread[]
  readonly waiting: number
  readonly working: number
  readonly review: number
  readonly finished: number
}

export function projectSummaries(
  projects: readonly Project[],
  threads: readonly Thread[],
  places: ProjectPlaces,
  signals: ProjectSignals,
): readonly ProjectSummary[] {
  const shown = projects.filter((project) => project.kind === "bot" && !isProjectArchived(project))
  const summaries = projectsByActivity(shown, threads).map((project): ProjectSummary => {
    const members = projectMembers(project.id, threads, places)
    const unsettled = members.filter(({ settledAt }) => settledAt === null)
    const done = unsettled.filter(
      (thread) => thread.projectId !== project.id && !needsYou(thread, signals) && !isWorking(thread, signals),
    )
    return {
      project,
      conversation: latestConversation(project.id, members),
      unsettled,
      waiting: members.filter((thread) => needsYou(thread, signals)).length,
      working: members.filter((thread) => isWorking(thread, signals)).length,
      review: done.filter(({ id }) => signals.inReview.has(id)).length,
      finished: done.filter(({ id }) => !signals.inReview.has(id)).length,
    }
  })
  return [...summaries.filter(({ waiting }) => waiting > 0), ...summaries.filter(({ waiting }) => waiting === 0)]
}

export function placesWithTile(
  places: ProjectPlaces,
  summaries: readonly ProjectSummary[],
  pickedIds: readonly string[],
): ProjectPlaces {
  const tiled = new Set(
    summaries.flatMap(({ project: { id }, conversation }) =>
      conversation === undefined || pickedIds.includes(id) ? [] : [id],
    ),
  )
  return new Map([...places].filter(([, { id }]) => tiled.has(id)))
}

type PullRequestState = Pick<PullRequest, "status" | "checks" | "review" | "mergeable">

export type ProjectThreadGroup = ProjectGroup | "conversations"

const groupOrder: readonly ProjectThreadGroup[] = [
  "needsYou",
  "review",
  "working",
  "finished",
  "conversations",
  "settled",
]

export function projectThreadGroups(
  projectId: string,
  openId: string,
  threads: readonly Thread[],
  places: ProjectPlaces,
  signals: RowSignals,
  pullRequestsOf: (thread: Thread) => readonly (PullRequestState | undefined)[],
) {
  const groupOf = (thread: Thread): ProjectThreadGroup => {
    if (needsYou(thread, signals)) return "needsYou"
    if (thread.projectId === projectId) return "conversations"
    return projectGroup(rowStatus(thread, signals).state, thread.settledAt, pullRequestsOf(thread))
  }
  const members = projectMembers(projectId, threads, places)
    .filter(({ id }) => id !== openId)
    .sort(newestFirst)
  return groupOrder
    .map((id) => ({ id, threads: members.filter((thread) => groupOf(thread) === id) }))
    .filter((group) => group.threads.length > 0)
}

export function nextWaiting(
  projectId: string,
  openId: string,
  threads: readonly Thread[],
  places: ProjectPlaces,
  signals: RowSignals,
): { readonly next: Thread | undefined; readonly count: number } {
  const members = projectMembers(projectId, threads, places).sort(newestFirst)
  const open = members.findIndex(({ id }) => id === openId)
  const others = [...members.slice(open + 1), ...members.slice(0, Math.max(open, 0))]
  const waiting = others.filter((thread) => needsYou(thread, signals))
  return { next: waiting[0], count: waiting.length }
}

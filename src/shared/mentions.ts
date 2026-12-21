import type { Artifact } from "./artifact.ts"
import type { Project, Thread } from "./domain.ts"

export type MentionKind = "thread" | "terminal" | "artifact" | "secret"

export interface Mention {
  readonly kind: MentionKind
  readonly id: string
}

export const mentionToken = ({ kind, id }: Mention) => `@${kind}:${id}`

export const threadMention = (threadId: string) => mentionToken({ kind: "thread", id: threadId })

export const terminalMention = (terminalId: string) => mentionToken({ kind: "terminal", id: terminalId })

export const artifactMention = (artifactId: string) => mentionToken({ kind: "artifact", id: artifactId })

export const secretMention = (name: string) => mentionToken({ kind: "secret", id: name })

export const SECRET_NAME = /^[A-Za-z0-9][\w-]{0,63}$/

export const MENTION = /@(thread|terminal|artifact|secret):([\w-]+)/g

const WHOLE_MENTION = /^@(thread|terminal|artifact|secret):([\w-]+)$/

export const parseMention = (token: string): Mention | null => {
  const match = WHOLE_MENTION.exec(token)
  return match === null ? null : { kind: match[1] as MentionKind, id: match[2]! }
}

type MentionThread = Pick<Thread, "id" | "projectId" | "status" | "sortIndex">

export interface MentionableThreads<T> {
  readonly sameMachine: ReadonlyArray<T>
  readonly otherMachines: ReadonlyArray<T>
}

export function mentionableThreads<T extends MentionThread>(
  thread: MentionThread,
  threads: ReadonlyArray<T>,
  projects: ReadonlyArray<Pick<Project, "id" | "environmentId" | "repository">>,
): MentionableThreads<T> {
  const projectsById = new Map(projects.map((project) => [project.id, project]))
  const home = projectsById.get(thread.projectId)
  const isSameProject = (other: T) => other.projectId === thread.projectId
  const isSameRepositoryElsewhere = (other: T) => {
    const project = projectsById.get(other.projectId)
    return (
      home?.repository !== undefined &&
      project?.repository === home.repository &&
      project.environmentId !== home.environmentId
    )
  }
  const candidates = threads.filter(
    (other) =>
      other.id !== thread.id &&
      other.status !== "archived" &&
      other.status !== "draft" &&
      (isSameProject(other) || isSameRepositoryElsewhere(other)),
  )
  // oxlint-disable-next-line unicorn/no-array-sort -- the phone runs this on Hermes, which has no `toSorted`; `filter` made a copy.
  candidates.sort((a, b) => a.sortIndex - b.sortIndex)
  return {
    sameMachine: candidates.filter(isSameProject),
    otherMachines: candidates.filter((other) => !isSameProject(other)),
  }
}

export function mentionableArtifacts<T extends Pick<Artifact, "threadId" | "environmentId">>(
  thread: Pick<Thread, "id" | "projectId">,
  artifacts: ReadonlyArray<T>,
  projects: ReadonlyArray<Pick<Project, "id" | "environmentId">>,
): ReadonlyArray<T> {
  const home = projects.find((project) => project.id === thread.projectId)
  if (home === undefined) return []
  const readable = artifacts.filter((artifact) => artifact.environmentId === home.environmentId)
  return [
    ...readable.filter((artifact) => artifact.threadId === thread.id),
    ...readable.filter((artifact) => artifact.threadId !== thread.id),
  ]
}

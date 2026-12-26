import type { Artifact } from "@shared/artifact.ts"
import type { Project, Thread } from "@shared/domain.ts"
import { rpcFamily } from "./remote"

export const artifactsAtom = rpcFamily("artifacts.list", {
  refreshOn: (event) => event.type === "artifact.updated" || event.type === "artifact.removed",
})

export function threadShowing(
  { byId, projects }: { readonly byId: Readonly<Record<string, Thread>>; readonly projects: readonly Project[] },
  { threadId, environmentId }: Pick<Artifact, "threadId" | "environmentId">,
  mentionedIn: string,
) {
  if (threadId !== undefined && threadId !== null && byId[threadId] !== undefined) return threadId
  const projectId = byId[mentionedIn]?.projectId
  const project = projects.find(({ id }) => id === projectId)
  return project !== undefined && project.environmentId === environmentId ? mentionedIn : undefined
}

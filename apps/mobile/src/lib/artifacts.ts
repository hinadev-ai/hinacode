import type { Artifact } from "@shared/artifact.ts"
import { useThreads } from "@/stores/threads"
import { rpcFamily } from "./remote"

export const artifactsAtom = rpcFamily("artifacts.list", {
  refreshOn: (event) => event.type === "artifact.updated" || event.type === "artifact.removed",
})

export function threadShowing(
  { threadId, environmentId }: Pick<Artifact, "threadId" | "environmentId">,
  mentionedIn: string,
) {
  const { byId, projects } = useThreads.getState()
  if (threadId !== undefined && threadId !== null && byId[threadId] !== undefined) return threadId
  const projectId = byId[mentionedIn]?.projectId
  const project = projects.find(({ id }) => id === projectId)
  return project !== undefined && project.environmentId === environmentId ? mentionedIn : undefined
}

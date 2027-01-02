import type { Project, RunsOn, Thread, ThreadPlacement } from "../../shared/domain.ts"
import { useDrafts } from "../stores/drafts.ts"
import { useSettings } from "./settings.ts"

export type Place = RunsOn | "auto"

const defaultPlace: Record<ThreadPlacement, Place> = { local: "here", cloud: "cloud", auto: "auto" }

export function useDraftPlacement(thread: Thread, projects: ReadonlyArray<Project>): ThreadPlacement {
  const { placement } = useSettings(null).sandboxes
  return projects.find(({ id }) => id === thread.ownerProjectId)?.placement ?? placement
}

export function useDraftPlace(thread: Thread, projects: ReadonlyArray<Project>): Place {
  const placement = useDraftPlacement(thread, projects)
  const chosen = useDrafts((state) => (state.placing[thread.id] ?? state.byThreadId[thread.id])?.runOn)
  const project = projects.find(({ id }) => id === thread.projectId)
  if (thread.status !== "draft") return "here"
  if (chosen !== undefined) return chosen
  if (project?.kind !== "folder" || project.repository === undefined) return "here"
  return defaultPlace[placement]
}

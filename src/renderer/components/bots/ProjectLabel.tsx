import { RiPauseLine } from "react-icons/ri"
import type { Project } from "../../../shared/domain.ts"
import { projectIconId } from "../../../shared/projectIcons.ts"
import { environmentOf, useCloud } from "../../lib/environments.ts"
import type { ProjectStatus } from "../../lib/projectOverviews.ts"
import { m } from "../../paraglide/messages.js"
import { CloudMark } from "../CloudMark.tsx"
import { ProjectMark } from "../ProjectMark.tsx"
import { rowStateLabel } from "../SidebarThreadList.tsx"

export const projectStatusLabel = ({ state, threads }: ProjectStatus) => {
  if (threads === 0) return rowStateLabel(state)
  return state === "running"
    ? m.projects_threads_running({ count: threads })
    : m.projects_threads_waiting({ count: threads })
}

export function ProjectLeadingMark({ project }: { project: Project }) {
  const cloud = useCloud(environmentOf(project))
  if (cloud && projectIconId(project) === null) return <CloudMark cloud={cloud} className="size-4" />
  return <ProjectMark project={project} className="size-4 text-muted-foreground" />
}

export function ProjectNameLine({ project }: { project: Project }) {
  const cloud = useCloud(environmentOf(project))
  const paused = project.paused === true
  return (
    <>
      <span
        dir="auto"
        data-paused={paused}
        className="min-w-0 truncate text-start font-medium data-[paused=true]:text-muted-foreground"
        title={project.name}
      >
        {project.name}
      </span>
      {cloud && projectIconId(project) !== null && <CloudMark cloud={cloud} className="size-3.5" />}
      {paused && (
        <span title={m.bot_paused_badge()} className="inline-flex shrink-0 items-center text-muted-foreground">
          <RiPauseLine aria-hidden className="size-3.5" />
          <span className="sr-only">{m.bot_paused_badge()}</span>
        </span>
      )}
    </>
  )
}

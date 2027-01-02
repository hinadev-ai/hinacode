import { useAtomValue } from "@effect/atom-react"
import { ArchiveIcon } from "@hinacode/icons"
import { AsyncResult } from "effect/reactivity"
import { RiPauseLine } from "react-icons/ri"
import { isProjectArchived, type Project, type Thread } from "../../../shared/domain.ts"
import { isStopped } from "../../../shared/threadLifecycle.ts"
import { projectsAtom } from "../../lib/rpc.ts"
import { useArchiveProject } from "../../lib/useArchiveProject.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"

const noProjects: ReadonlyArray<Project> = []

function RestoreButton({ project }: { project: Project }) {
  const { restore } = useArchiveProject()
  return (
    <Button size="xs" action={() => restore(project)}>
      {m.bot_restore()}
    </Button>
  )
}

export function ProjectBar({ thread }: { thread: Thread }) {
  const project = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => noProjects).find(
    ({ id, kind }) => id === thread.projectId && kind === "bot",
  )
  if (project === undefined) return null
  const archived = isProjectArchived(project)
  if (!archived && !(thread.status === "idle" && isStopped(thread))) return null

  return (
    <section
      aria-label={m.bot_bar_label()}
      className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-border bg-muted/25 px-3 py-1.5 text-xs font-medium"
    >
      {archived ? (
        <>
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <ArchiveIcon aria-hidden className="size-3.5 shrink-0" />
            {m.bot_archived_badge()}
          </span>
          <RestoreButton project={project} />
        </>
      ) : (
        <span className="flex items-center gap-1.5 text-attention">
          <RiPauseLine aria-hidden className="size-3.5 shrink-0" />
          {m.bot_reports_held()}
        </span>
      )}
    </section>
  )
}

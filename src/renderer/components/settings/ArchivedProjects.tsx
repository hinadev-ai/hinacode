import { useAtomValue } from "@effect/atom-react"
import { UnarchiveIcon } from "@hinacode/icons"
import { isProjectArchived } from "../../../shared/domain.ts"
import { environmentOf, useSettingsEnvironment } from "../../lib/environments.ts"
import { botProjectsAtom } from "../../lib/rpc.ts"
import { useArchiveProject } from "../../lib/useArchiveProject.ts"
import { m } from "../../paraglide/messages.js"
import { ProjectMark } from "../ProjectMark.tsx"
import { Button } from "../ui/button.tsx"
import { SettingsGroup, SettingsSection } from "./SettingsSection.tsx"

export function ArchivedProjects() {
  const environment = useSettingsEnvironment()
  const { restore } = useArchiveProject()
  const archived = useAtomValue(botProjectsAtom).filter(
    (project) => isProjectArchived(project) && environmentOf(project) === environment,
  )
  if (archived.length === 0) return null

  return (
    <SettingsSection title={m.bot_archived_title()} description={m.bot_archive_hint()}>
      <SettingsGroup>
        {archived.map((project) => (
          <div key={project.id} className="flex items-center gap-2">
            <ProjectMark project={project} className="size-4 text-muted-foreground" />
            <span dir="auto" className="min-w-0 flex-1 truncate text-sm" title={project.name}>
              {project.name}
            </span>
            <Button
              variant="outline"
              size="sm"
              aria-label={m.bot_restore_named({ project: project.name })}
              action={() => restore(project)}
            >
              <UnarchiveIcon aria-hidden />
              {m.bot_restore_confirm()}
            </Button>
          </div>
        ))}
      </SettingsGroup>
    </SettingsSection>
  )
}

import { SettingsIcon } from "@hinacode/icons"
import { useRef, useState } from "react"
import { isProjectArchived, type Project, type Thread } from "../../../shared/domain.ts"
import { windowRole } from "../../lib/windowEntry.ts"
import { m } from "../../paraglide/messages.js"
import { DeleteProjectDialog } from "../DeleteProjectDialog.tsx"
import { Button } from "../ui/button.tsx"
import { BotMenu } from "./BotMenu.tsx"
import { openProjectSettings } from "./ProjectSettingsDialog.tsx"

export function ProjectMenu({ project, chat }: { project: Project; chat: Thread }) {
  const [open, setOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const titleRef = useRef<HTMLSpanElement>(null)
  if (windowRole.kind !== "main" || isProjectArchived(project)) return null
  return (
    <span ref={titleRef} tabIndex={-1} className="flex shrink-0 outline-none">
      <BotMenu
        bot={project}
        chat={chat}
        open={open}
        onOpenChange={setOpen}
        onDelete={() => setDeleting(true)}
        removedOnPinChange={false}
        focusAfterRemoval={titleRef}
      />
      {deleting && (
        <DeleteProjectDialog project={project} open onOpenChange={setDeleting} focusAfterDelete={titleRef} />
      )}
    </span>
  )
}

export function ProjectSettingsButton({ project }: { project: Project }) {
  if (windowRole.kind !== "main") return null
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={m.bot_settings_title()}
      title={m.bot_settings_title()}
      action={() => openProjectSettings(project)}
    >
      <SettingsIcon aria-hidden />
    </Button>
  )
}

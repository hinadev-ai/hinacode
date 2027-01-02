import { useAtomValue } from "@effect/atom-react"
import { FolderIcon, PlusIcon } from "@hinacode/icons"
import { useNavigate } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import { type RefObject, useState } from "react"
import type { Project, Thread } from "../../../shared/domain.ts"
import { linkedFolders } from "../../lib/linkedFolders.ts"
import { projectsAtom } from "../../lib/rpc.ts"
import { startThread } from "../../lib/startThread.ts"
import { m } from "../../paraglide/messages.js"
import { DeleteProjectDialog } from "../DeleteProjectDialog.tsx"
import { Button } from "../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"
import { BotMenu } from "./BotMenu.tsx"

interface ProjectRowActionsProps {
  readonly project: Project
  readonly chat: Thread | undefined
  readonly menuOpen: boolean
  readonly onMenuOpenChange: (open: boolean) => void
  readonly removedOnPinChange: boolean
  readonly focusAfterRemoval: RefObject<HTMLElement | null>
}

export function ProjectRowActions({
  project,
  chat,
  menuOpen,
  onMenuOpenChange,
  removedOnPinChange,
  focusAfterRemoval,
}: ProjectRowActionsProps) {
  const navigate = useNavigate()
  const folders = linkedFolders(
    project,
    AsyncResult.getOrElse(useAtomValue(projectsAtom), () => []),
  )
  const [deleting, setDeleting] = useState(false)
  const [onlyFolder] = folders
  const newThreadButton = (
    <Button
      variant="ghost"
      size="icon-xs"
      className="opacity-0 group-hover/project:opacity-100 group-data-[menu-open=true]/project:opacity-100 focus:opacity-100 data-popup-open:opacity-100"
      aria-label={m.sidebar_new_thread_in({ project: project.name })}
      {...(folders.length === 1 && onlyFolder
        ? { action: () => startThread(onlyFolder, navigate, undefined, project.id) }
        : {})}
    >
      <PlusIcon aria-hidden />
    </Button>
  )

  return (
    <>
      {folders.length === 1 && newThreadButton}
      {folders.length > 1 && (
        <DropdownMenu>
          <DropdownMenuTrigger render={newThreadButton} />
          <DropdownMenuContent align="end" className="w-52">
            {folders.map((folder) => (
              <DropdownMenuItem
                key={folder.id}
                onClick={() => void startThread(folder, navigate, undefined, project.id)}
              >
                <FolderIcon aria-hidden />
                <span className="truncate">{folder.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <BotMenu
        bot={project}
        chat={chat}
        open={menuOpen}
        onOpenChange={onMenuOpenChange}
        onDelete={() => setDeleting(true)}
        removedOnPinChange={removedOnPinChange}
        focusAfterRemoval={focusAfterRemoval}
      />
      {deleting && (
        <DeleteProjectDialog project={project} open onOpenChange={setDeleting} focusAfterDelete={focusAfterRemoval} />
      )}
    </>
  )
}

import { useAtomSet } from "@effect/atom-react"
import { Fragment, type RefObject, useState } from "react"
import type { Project } from "../../shared/domain.ts"
import { environmentName, environmentOf, useClouds } from "../lib/environments.ts"
import { updateProjectAtom } from "../lib/rpc.ts"
import { assignGroup, createGroup } from "../lib/sidebarGroups.ts"
import { useSidebarGroups } from "../lib/useSidebarGroups.ts"
import { m } from "../paraglide/messages.js"
import { useThreads } from "../stores/threads.ts"
import { useUi } from "../stores/ui.ts"
import { DeleteProjectDialog } from "./DeleteProjectDialog.tsx"
import { GroupNameDialog } from "./GroupNameDialog.tsx"
import { OpenWithSubmenu } from "./OpenWith.tsx"
import { ProjectDialog } from "./ProjectDialog.tsx"
import { RenameDialog } from "./RenameDialog.tsx"
import { Button } from "./ui/button.tsx"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx"
import { CloseIcon, FolderMoveIcon, ImportIcon, MoreIcon, PencilIcon, PlusIcon, TrashIcon } from "@hinacode/icons"

type Action = "edit" | "rename" | "newThread" | "importSession" | "delete"

interface Picked {
  readonly action: Action
  readonly project: Project
}

type Choice = Picked | { readonly action: "newGroup" }

interface ProjectMenuProps {
  readonly rowKey: string
  readonly projects: readonly [Project, ...Array<Project>]
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onNewThread: (project: Project) => void
  readonly focusAfterDelete: RefObject<HTMLElement | null>
}

export function ProjectMenu({ rowKey, projects, open, onOpenChange, onNewThread, focusAfterDelete }: ProjectMenuProps) {
  const clouds = useClouds()
  const [, updateGroups] = useSidebarGroups()
  const [dialog, setDialog] = useState<Choice | null>(null)
  const updateProject = useAtomSet(updateProjectAtom, { mode: "promise" })

  const choose = (choice: Choice) => {
    if (choice.action === "newThread") onNewThread(choice.project)
    else if (choice.action === "importSession") useUi.getState().setImportSessionProjectId(choice.project.id)
    else setDialog(choice)
  }
  const closeDialog = (dialogOpen: boolean) => {
    if (!dialogOpen) setDialog(null)
  }
  const picked = dialog?.action === "newGroup" ? null : dialog
  const isOpen = (action: Action, project: Project) => picked?.action === action && picked.project.id === project.id
  const newGroup = (name: string) =>
    void updateGroups((state) => createGroup(state, { id: crypto.randomUUID(), name, collapsed: false }, rowKey))

  return (
    <>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              className="opacity-0 group-hover/project:opacity-100 group-data-[menu-open=true]/project:opacity-100 focus:opacity-100"
              aria-label={m.sidebar_project_actions({ project: projects[0].name })}
            />
          }
        >
          <MoreIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <MoveToGroupSubmenu rowKey={rowKey} onNewGroup={() => choose({ action: "newGroup" })} />
          <DropdownMenuSeparator />
          {projects.length === 1 ? (
            <ProjectMenuItems project={projects[0]} onPick={choose} />
          ) : (
            projects.map((project, index) => (
              <Fragment key={project.id}>
                {index > 0 && <DropdownMenuSeparator />}
                <DropdownMenuGroup>
                  <DropdownMenuLabel>{environmentName(environmentOf(project), clouds)}</DropdownMenuLabel>
                  <ProjectMenuItems project={project} onPick={choose} />
                </DropdownMenuGroup>
              </Fragment>
            ))
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {projects.map((project) => (
        <Fragment key={project.id}>
          <ProjectDialog project={project} open={isOpen("edit", project)} onOpenChange={closeDialog} />
          <RenameDialog
            name={project.name}
            onRename={async (name) => {
              await updateProject({ id: project.id, name })
            }}
            open={isOpen("rename", project)}
            onOpenChange={closeDialog}
          />
          <DeleteProjectDialog
            project={project}
            open={isOpen("delete", project)}
            onOpenChange={closeDialog}
            focusAfterDelete={focusAfterDelete}
          />
        </Fragment>
      ))}
      <GroupNameDialog open={dialog?.action === "newGroup"} onOpenChange={closeDialog} onSubmit={newGroup} />
    </>
  )
}

function MoveToGroupSubmenu({ rowKey, onNewGroup }: { rowKey: string; onNewGroup: () => void }) {
  const [state, update] = useSidebarGroups()
  const current = state.groups.find((group) => group.id === state.groupOf[rowKey])
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <FolderMoveIcon aria-hidden />
        {m.sidebar_project_move_to_group()}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-48">
        {state.groups.map((group) => (
          <DropdownMenuCheckboxItem
            key={group.id}
            checked={group.id === current?.id}
            disabled={group.id === current?.id}
            closeOnClick
            onCheckedChange={() => void update((next) => assignGroup(next, rowKey, group.id))}
          >
            <span className="truncate">{group.name}</span>
          </DropdownMenuCheckboxItem>
        ))}
        {state.groups.length > 0 && <DropdownMenuSeparator />}
        <DropdownMenuItem onClick={onNewGroup}>
          <PlusIcon aria-hidden />
          {m.sidebar_project_new_group()}
        </DropdownMenuItem>
        {current && (
          <DropdownMenuItem onClick={() => void update((next) => assignGroup(next, rowKey, null))}>
            <CloseIcon aria-hidden />
            {m.sidebar_project_remove_from_group()}
          </DropdownMenuItem>
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

function ProjectMenuItems({ project, onPick }: { project: Project; onPick: (picked: Picked) => void }) {
  const busy = useThreads((state) =>
    Object.values(state.byId).some(
      (thread) =>
        thread.projectId === project.id && (thread.status === "running" || thread.status === "awaiting_approval"),
    ),
  )
  return (
    <>
      {project.kind === "folder" && (
        <DropdownMenuItem onClick={() => onPick({ action: "edit", project })}>
          <PencilIcon aria-hidden />
          {m.sidebar_project_edit()}
        </DropdownMenuItem>
      )}
      {project.kind === "bot" && (
        <DropdownMenuItem onClick={() => onPick({ action: "rename", project })}>
          <PencilIcon aria-hidden />
          {m.sidebar_group_rename()}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onClick={() => onPick({ action: "newThread", project })}>
        <PlusIcon aria-hidden />
        {m.sidebar_project_new_thread()}
      </DropdownMenuItem>
      {project.kind === "folder" && (
        <DropdownMenuItem onClick={() => onPick({ action: "importSession", project })}>
          <ImportIcon aria-hidden />
          {m.sidebar_project_import_session()}
        </DropdownMenuItem>
      )}
      {environmentOf(project) === null && <OpenWithSubmenu path={project.rootPath} target="folder" />}
      <DropdownMenuItem variant="destructive" disabled={busy} onClick={() => onPick({ action: "delete", project })}>
        <TrashIcon aria-hidden />
        {m.sidebar_project_delete()}
      </DropdownMenuItem>
    </>
  )
}

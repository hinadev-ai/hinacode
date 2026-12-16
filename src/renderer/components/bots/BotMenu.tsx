import { useAtomSet } from "@effect/atom-react"
import { MoreIcon, PencilIcon, TrashIcon } from "@hinacode/icons"
import { startTransition, useState } from "react"
import type { Project } from "../../../shared/domain.ts"
import { environmentOf } from "../../lib/environments.ts"
import { updateProjectAtom } from "../../lib/rpc.ts"
import { useProjectBusy } from "../../lib/useProjectBusy.ts"
import { m } from "../../paraglide/messages.js"
import { OpenWithSubmenu } from "../OpenWith.tsx"
import { RenameDialog } from "../RenameDialog.tsx"
import { Button } from "../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"

interface BotMenuProps {
  readonly bot: Project
  readonly onDelete: () => void
}

export function BotMenu({ bot, onDelete }: BotMenuProps) {
  const [renaming, setRenaming] = useState(false)
  const updateProject = useAtomSet(updateProjectAtom, { mode: "promise" })
  const busy = useProjectBusy(bot.id)

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="ghost" size="icon-sm" aria-label={m.sidebar_project_actions({ project: bot.name })} />
          }
        >
          <MoreIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem onClick={() => startTransition(() => setRenaming(true))}>
            <PencilIcon aria-hidden />
            {m.sidebar_group_rename()}
          </DropdownMenuItem>
          {environmentOf(bot) === null && <OpenWithSubmenu path={bot.rootPath} target="folder" />}
          <DropdownMenuItem variant="destructive" disabled={busy} onClick={onDelete}>
            <TrashIcon aria-hidden />
            {m.sidebar_project_delete()}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <RenameDialog
        name={bot.name}
        onRename={async (name) => {
          await updateProject({ id: bot.id, name })
        }}
        open={renaming}
        onOpenChange={setRenaming}
      />
    </>
  )
}

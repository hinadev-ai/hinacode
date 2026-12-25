import { useAtomSet } from "@effect/atom-react"
import { ArchiveIcon, MoreIcon, PencilIcon, PlayIcon, RefreshIcon, SettingsIcon, TrashIcon } from "@hinacode/icons"
import { startTransition, useState } from "react"
import { RiPauseLine } from "react-icons/ri"
import { toast } from "sonner"
import type { Project, Thread } from "../../../shared/domain.ts"
import { environmentOf } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { updateProjectAtom } from "../../lib/rpc.ts"
import { useArchiveProject } from "../../lib/useArchiveProject.ts"
import { useProjectBusy } from "../../lib/useProjectBusy.ts"
import { m } from "../../paraglide/messages.js"
import { OpenWithSubmenu } from "../OpenWith.tsx"
import { RenameDialog } from "../RenameDialog.tsx"
import { ResetDialog } from "../ResetDialog.tsx"
import { Button } from "../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"
import { openProjectSettings } from "./ProjectSettingsDialog.tsx"

interface BotMenuProps {
  readonly bot: Project
  readonly chat: Thread | undefined
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onDelete: () => void
}

export function BotMenu({ bot, chat, open, onOpenChange, onDelete }: BotMenuProps) {
  const [renaming, setRenaming] = useState(false)
  const [resetting, setResetting] = useState(false)
  const updateProject = useAtomSet(updateProjectAtom, { mode: "promise" })
  const busy = useProjectBusy(bot.id)
  const paused = bot.paused === true
  const { archive } = useArchiveProject()

  const togglePaused = async () => {
    try {
      await updateProject({ id: bot.id, paused: !paused })
    } catch (cause) {
      toast.error(m.bot_pause_failed({ message: errorMessage(cause) }))
    }
  }

  return (
    <>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger
          render={
            <Button variant="ghost" size="icon-xs" aria-label={m.sidebar_project_actions({ project: bot.name })} />
          }
        >
          <MoreIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem onClick={() => void openProjectSettings(bot)}>
            <SettingsIcon aria-hidden />
            {m.bot_settings_title()}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => startTransition(() => setRenaming(true))}>
            <PencilIcon aria-hidden />
            {m.sidebar_group_rename()}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void togglePaused()}>
            {paused ? <PlayIcon aria-hidden /> : <RiPauseLine aria-hidden className="size-4 shrink-0" />}
            {paused ? m.bot_resume() : m.bot_pause()}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={chat === undefined} onClick={() => startTransition(() => setResetting(true))}>
            <RefreshIcon aria-hidden />
            {m.reset_action()}
          </DropdownMenuItem>
          <OpenWithSubmenu target={{ path: bot.rootPath, kind: "folder", environmentId: environmentOf(bot) }} />
          <DropdownMenuItem onClick={() => void archive(bot)}>
            <ArchiveIcon aria-hidden />
            {m.sidebar_thread_archive()}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" disabled={busy} onClick={onDelete}>
            <TrashIcon aria-hidden />
            {m.sidebar_project_delete()}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {chat && <ResetDialog thread={chat} open={resetting} onOpenChange={setResetting} />}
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

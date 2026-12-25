import { useAtomSet } from "@effect/atom-react"
import { ArchiveIcon, MoreIcon, PencilIcon, PlayIcon, RefreshIcon, SettingsIcon, TrashIcon } from "@hinacode/icons"
import { useNavigate } from "@tanstack/react-router"
import { startTransition, useState } from "react"
import { RiPauseLine } from "react-icons/ri"
import { toast } from "sonner"
import type { Project, Thread } from "../../../shared/domain.ts"
import { environmentOf } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise, updateProjectAtom } from "../../lib/rpc.ts"
import { useArchiveProject } from "../../lib/useArchiveProject.ts"
import { useProjectBusy } from "../../lib/useProjectBusy.ts"
import { m } from "../../paraglide/messages.js"
import { useThreads } from "../../stores/threads.ts"
import { useUi } from "../../stores/ui.ts"
import { useWorkspaceTabs } from "../../stores/workspaceTabs.ts"
import { OpenWithSubmenu } from "../OpenWith.tsx"
import { RenameDialog } from "../RenameDialog.tsx"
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
  const navigate = useNavigate()
  const [renaming, setRenaming] = useState(false)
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

  const restore = async (chatId: string, draftId: string) => {
    try {
      useWorkspaceTabs.getState().replaceThread(draftId, chatId)
      await navigate({ to: "/thread/$threadId", params: { threadId: chatId } })
      useThreads.getState().upsert(await callPromise("threads.unarchive", { threadId: chatId }))
    } catch (cause) {
      toast.error(m.bots_reset_failed({ message: errorMessage(cause) }))
    }
  }
  const reset = async (chatId: string) => {
    try {
      useThreads.getState().upsert(await callPromise("threads.archive", { threadId: chatId }))
      const draft = await callPromise("threads.draft", { projectId: bot.id })
      useThreads.getState().upsert(draft)
      useWorkspaceTabs.getState().replaceThread(chatId, draft.id)
      await navigate({ to: "/thread/$threadId", params: { threadId: draft.id } })
      useUi.getState().requestComposerFocus()
      toast(m.bots_reset_done({ bot: bot.name }), {
        action: { label: m.common_undo(), onClick: () => void restore(chatId, draft.id) },
      })
    } catch (cause) {
      toast.error(m.bots_reset_failed({ message: errorMessage(cause) }))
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
          <DropdownMenuItem disabled={busy || chat === undefined} onClick={() => chat && void reset(chat.id)}>
            <RefreshIcon aria-hidden />
            {m.bots_reset()}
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

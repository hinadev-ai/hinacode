import { useAtomSet } from "@effect/atom-react"
import { MoreIcon, PencilIcon, RefreshIcon, TrashIcon } from "@hinacode/icons"
import { useNavigate } from "@tanstack/react-router"
import { startTransition, useState } from "react"
import { toast } from "sonner"
import type { Project, Thread } from "../../../shared/domain.ts"
import { environmentOf } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise, updateProjectAtom } from "../../lib/rpc.ts"
import { startThread } from "../../lib/startThread.ts"
import { useProjectBusy } from "../../lib/useProjectBusy.ts"
import { m } from "../../paraglide/messages.js"
import { useThreads } from "../../stores/threads.ts"
import { OpenWithSubmenu } from "../OpenWith.tsx"
import { RenameDialog } from "../RenameDialog.tsx"
import { Button } from "../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"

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

  const restore = async (threadId: string) => {
    try {
      useThreads.getState().upsert(await callPromise("threads.unarchive", { threadId }))
      await startThread(bot, navigate)
    } catch (cause) {
      toast.error(m.bots_reset_failed({ message: errorMessage(cause) }))
    }
  }
  const reset = async (threadId: string) => {
    try {
      useThreads.getState().upsert(await callPromise("threads.archive", { threadId }))
      await startThread(bot, navigate)
      toast(m.bots_reset_done({ bot: bot.name }), {
        action: { label: m.common_undo(), onClick: () => void restore(threadId) },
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
          <DropdownMenuItem onClick={() => startTransition(() => setRenaming(true))}>
            <PencilIcon aria-hidden />
            {m.sidebar_group_rename()}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={busy || chat === undefined} onClick={() => chat && void reset(chat.id)}>
            <RefreshIcon aria-hidden />
            {m.bots_reset()}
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

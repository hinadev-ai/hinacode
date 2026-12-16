import { CheckIcon, CloseIcon, FolderMoveIcon, PinIcon, PlusIcon } from "@hinacode/icons"
import { startTransition, useEffect, useEffectEvent, useState } from "react"
import { toast } from "sonner"
import { isThreadBusy, type Thread } from "../../shared/domain.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { callPromise } from "../lib/rpc.ts"
import { assignThreadGroup, createThreadGroup, threadGroupColorVar } from "../lib/threadGroups.ts"
import { useThreadGroups } from "../lib/useThreadGroups.ts"
import { m } from "../paraglide/messages.js"
import { useThreads } from "../stores/threads.ts"
import { ThreadGroupDialog } from "./ThreadGroupDialog.tsx"
import { Button } from "./ui/button.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx"

interface SidebarSelectionBarProps {
  readonly selectedThreads: ReadonlyArray<Thread>
  readonly onClear: () => void
}

export function SidebarSelectionBar({ selectedThreads, onClear }: SidebarSelectionBarProps) {
  const [threadGroups, updateThreadGroups] = useThreadGroups()
  const [newGroupOpen, setNewGroupOpen] = useState(false)
  const handleClear = useEffectEvent(onClear)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      event.preventDefault()
      handleClear()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  const selectedIds = selectedThreads.map((thread) => thread.id)
  const pinnable = selectedThreads.filter((thread) => thread.pinnedAt === null && thread.status !== "archived")
  const settleable = selectedThreads.filter((thread) => !isThreadBusy(thread.status) && thread.settledAt === null)
  const anyGrouped = selectedIds.some((id) => threadGroups.groupOf[id] !== undefined)

  const moveToGroup = async (groupId: string | null) => {
    await updateThreadGroups((state) =>
      selectedIds.reduce((next, threadId) => assignThreadGroup(next, threadId, groupId), state),
    )
    onClear()
  }

  const pinAll = async () => {
    try {
      const updated = await Promise.all(
        pinnable.map((thread) => callPromise("threads.update", { id: thread.id, pinned: true })),
      )
      updated.forEach(useThreads.getState().upsert)
      onClear()
    } catch (cause) {
      toast.error(m.sidebar_pin_failed({ message: errorMessage(cause) }))
    }
  }

  const settleAll = async () => {
    try {
      const updated = await Promise.all(
        settleable.map((thread) => callPromise("threads.settle", { threadId: thread.id })),
      )
      updated.forEach(useThreads.getState().upsert)
      onClear()
    } catch (cause) {
      toast.error(m.sidebar_settle_failed({ message: errorMessage(cause) }))
    }
  }

  return (
    <>
      <section
        aria-label={m.inbox_selection_count({ count: String(selectedThreads.length) })}
        className="flex shrink-0 animate-fade-in flex-col gap-1.5 border-t border-border bg-popover/95 px-2.5 py-2 shadow-lg backdrop-blur-sm"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-popover-foreground tabular-nums">
            {m.inbox_selection_count({ count: String(selectedThreads.length) })}
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.inbox_selection_clear()}
            title={m.inbox_selection_clear()}
            onClick={() => startTransition(onClear)}
          >
            <CloseIcon aria-hidden />
          </Button>
        </div>
        <div className="flex items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" size="xs" className="min-w-0 flex-1" />}>
              <FolderMoveIcon aria-hidden />
              <span className="truncate">{m.inbox_selection_group()}</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-48">
              {threadGroups.groups.map((group) => (
                <DropdownMenuItem key={group.id} onClick={() => void moveToGroup(group.id)}>
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: threadGroupColorVar[group.color] }}
                  />
                  <span className="truncate">{group.name}</span>
                </DropdownMenuItem>
              ))}
              {threadGroups.groups.length > 0 && <DropdownMenuSeparator />}
              <DropdownMenuItem onClick={() => startTransition(() => setNewGroupOpen(true))}>
                <PlusIcon aria-hidden />
                {m.thread_group_new()}
              </DropdownMenuItem>
              {anyGrouped && (
                <DropdownMenuItem onClick={() => void moveToGroup(null)}>
                  <CloseIcon aria-hidden />
                  {m.thread_group_remove()}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="outline"
            size="xs"
            className="min-w-0 flex-1"
            disabled={pinnable.length === 0}
            action={pinAll}
          >
            <PinIcon aria-hidden />
            <span className="truncate">{m.inbox_selection_pin()}</span>
          </Button>
          <Button
            variant="outline"
            size="xs"
            className="min-w-0 flex-1"
            disabled={settleable.length === 0}
            action={settleAll}
          >
            <CheckIcon aria-hidden />
            <span className="truncate">{m.inbox_selection_settle()}</span>
          </Button>
        </div>
      </section>
      <ThreadGroupDialog
        open={newGroupOpen}
        onOpenChange={setNewGroupOpen}
        onSubmit={({ name, color }) =>
          void updateThreadGroups((state) =>
            createThreadGroup(state, { id: crypto.randomUUID(), name, color, collapsed: false }, selectedIds),
          ).then(onClear)
        }
      />
    </>
  )
}

import { useAtomRefresh } from "@effect/atom-react"
import { ChatIcon, ForkIcon, UndoIcon } from "@hinacode/icons"
import { useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { useState } from "react"
import { toast } from "sonner"
import { isThreadBusy, type Message, type RewindFilesMode } from "../../shared/domain.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { callPromise, threadChangesAtom } from "../lib/rpc.ts"
import { useBotName } from "../lib/useIsChat.ts"
import { m } from "../paraglide/messages.js"
import { useDrafts } from "../stores/drafts.ts"
import { useThreads } from "../stores/threads.ts"
import { useUi } from "../stores/ui.ts"
import { CopyButton } from "./CopyButton.tsx"
import { Button } from "./ui/button.tsx"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "./ui/popover.tsx"

const messageText = (message: Message) =>
  message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n")

export function MessageActions({ message, className }: { message: Message; className?: string }) {
  const navigate = useNavigate()
  const text = messageText(message)
  const thread = useThreads((state) => state.byId[message.threadId])
  const isBot = useBotName(thread?.projectId ?? "") !== null
  const busy = isThreadBusy(thread?.status ?? "idle")
  const forkPoint = message.completedAt === null || isBot ? null : message.forkPoint
  const canRewind = message.role === "user" && !isBot && thread !== undefined && thread.status !== "archived"
  const [rewindOpen, setRewindOpen] = useState(false)
  const refreshTurnChanges = useAtomRefresh(threadChangesAtom(`${message.threadId}\nturn`))
  const refreshWorktreeChanges = useAtomRefresh(threadChangesAtom(`${message.threadId}\nworktree`))

  const fork = async () => {
    try {
      const forked = await callPromise("threads.fork", { threadId: message.threadId, messageId: message.id })
      useThreads.getState().upsert(forked)
      await navigate({ to: "/thread/$threadId", params: { threadId: forked.id } })
      useUi.getState().requestComposerFocus()
    } catch (cause) {
      toast.error(m.sidebar_fork_failed({ message: errorMessage(cause) }))
    }
  }

  const rewind = async (files: RewindFilesMode) => {
    try {
      const result = await callPromise("threads.rewind", {
        threadId: message.threadId,
        messageId: message.id,
        files,
      })
      setRewindOpen(false)
      useThreads.getState().upsert(result.thread)
      refreshTurnChanges()
      refreshWorktreeChanges()
      if (result.restoredPrompt !== "") useDrafts.getState().setText(message.threadId, result.restoredPrompt)
      useUi.getState().requestComposerFocus()
      if (files === "restore" && result.restoredFiles.length > 0) {
        toast.success(m.message_rewind_restored({ count: result.restoredFiles.length }))
      }
    } catch (cause) {
      toast.error(m.message_rewind_failed({ message: errorMessage(cause) }))
    }
  }

  if (text === "" && forkPoint === null && !canRewind) return null
  return (
    <div
      className={cn(
        "flex gap-0.5 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/message:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100",
        rewindOpen && "opacity-100",
        className,
      )}
    >
      {text !== "" && <CopyButton value={text} label={m.message_copy()} />}
      {canRewind && (
        <Popover open={rewindOpen} onOpenChange={setRewindOpen}>
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={busy}
                aria-label={m.message_rewind()}
                title={m.message_rewind()}
              >
                <UndoIcon aria-hidden />
              </Button>
            }
          />
          <PopoverContent align="end" side="top" className="w-80 max-w-[calc(100vw-2rem)] p-3">
            <PopoverHeader>
              <PopoverTitle>{m.message_rewind_title()}</PopoverTitle>
              <PopoverDescription>
                {message.hasCheckpoint ? m.message_rewind_description_files() : m.message_rewind_description_chat()}
              </PopoverDescription>
            </PopoverHeader>
            <div className="flex flex-col gap-1.5">
              <Button
                variant="outline"
                className="h-auto w-full items-start justify-start gap-2 py-2 text-start whitespace-normal"
                disabled={busy}
                aria-label={m.message_rewind_chat_only()}
                aria-description={message.hasCheckpoint ? m.rewind_keep_files() : undefined}
                action={() => rewind("keep")}
              >
                <ChatIcon aria-hidden className="mt-0.5" />
                <span>
                  {m.message_rewind_chat_only()}
                  {message.hasCheckpoint && (
                    <span className="block text-xs font-normal text-muted-foreground">{m.rewind_keep_files()}</span>
                  )}
                </span>
              </Button>
              {message.hasCheckpoint && (
                <Button
                  variant="destructive"
                  className="h-auto w-full items-start justify-start gap-2 py-2 text-start whitespace-normal"
                  disabled={busy}
                  aria-label={m.message_rewind_chat_and_files()}
                  aria-description={m.rewind_file_warning()}
                  action={() => rewind("restore")}
                >
                  <UndoIcon aria-hidden className="mt-0.5" />
                  <span>
                    {m.message_rewind_chat_and_files()}
                    <span className="block text-xs font-normal text-foreground">{m.rewind_file_warning()}</span>
                  </span>
                </Button>
              )}
            </div>
          </PopoverContent>
        </Popover>
      )}
      {forkPoint !== null && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={m.message_fork()}
          title={m.message_fork()}
          action={fork}
        >
          <ForkIcon aria-hidden />
        </Button>
      )}
    </div>
  )
}

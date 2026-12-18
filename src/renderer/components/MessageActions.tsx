import { useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { toast } from "sonner"
import type { Message } from "../../shared/domain.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { callPromise } from "../lib/rpc.ts"
import { useBotName } from "../lib/useIsChat.ts"
import { m } from "../paraglide/messages.js"
import { useThreads } from "../stores/threads.ts"
import { useUi } from "../stores/ui.ts"
import { CopyButton } from "./CopyButton.tsx"
import { Button } from "./ui/button.tsx"
import { ForkIcon } from "@hinacode/icons"

const messageText = (message: Message) =>
  message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n")

export function MessageActions({ message, className }: { message: Message; className?: string }) {
  const navigate = useNavigate()
  const text = messageText(message)
  const projectId = useThreads((state) => state.byId[message.threadId]?.projectId ?? "")
  const isBot = useBotName(projectId) !== null
  const forkPoint = message.completedAt === null || isBot ? null : message.forkPoint

  const fork = async () => {
    try {
      const thread = await callPromise("threads.fork", { threadId: message.threadId, messageId: message.id })
      useThreads.getState().upsert(thread)
      await navigate({ to: "/thread/$threadId", params: { threadId: thread.id } })
      useUi.getState().requestComposerFocus()
    } catch (cause) {
      toast.error(m.sidebar_fork_failed({ message: errorMessage(cause) }))
    }
  }

  if (text === "" && forkPoint === null) return null
  return (
    <div
      className={cn(
        "flex gap-0.5 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/message:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100",
        className,
      )}
    >
      {text !== "" && <CopyButton value={text} label={m.message_copy()} />}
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

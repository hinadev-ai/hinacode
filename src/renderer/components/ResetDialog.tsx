import { useActionState } from "react"
import { toast } from "sonner"
import type { Thread } from "../../shared/domain.ts"
import { useCloud, useThreadEnvironment } from "../lib/environments.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { callPromise, RpcError } from "../lib/rpc.ts"
import { useBotName } from "../lib/useIsChat.ts"
import { m } from "../paraglide/messages.js"
import { useThreads } from "../stores/threads.ts"
import { useUi } from "../stores/ui.ts"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog.tsx"

interface ResetDialogProps {
  readonly thread: Thread
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onReset?: () => void
}

export function ResetDialog({ thread, open, onOpenChange, onReset }: ResetDialogProps) {
  const machine = useCloud(useThreadEnvironment(thread.id))
  const isProject = useBotName(thread.projectId) !== null
  const [error, reset, isPending] = useActionState(async () => {
    try {
      const { thread: emptied, archived } = await callPromise("threads.reset", { threadId: thread.id })
      useThreads.getState().upsert(emptied)
      if (archived !== null) useThreads.getState().upsert(archived)
    } catch (cause) {
      // FIXME: a machine from before threads.reset answers it as a payload outside its contract
      if (machine !== undefined && cause instanceof RpcError && cause.tag === "SchemaError")
        return m.reset_needs_update({ name: machine.name })
      return m.reset_failed({ message: errorMessage(cause) })
    }
    onReset?.()
    onOpenChange(false)
    useUi.getState().requestComposerFocus()
    toast(m.reset_done())
    return null
  }, null)

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.reset_title()}</AlertDialogTitle>
          <AlertDialogDescription>{m.reset_clears()}</AlertDialogDescription>
          <AlertDialogDescription>{isProject ? m.reset_keeps_project() : m.reset_keeps()}</AlertDialogDescription>
          <AlertDialogDescription>{m.reset_recovery()}</AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{m.common_cancel()}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={isPending} action={reset}>
            {m.reset_confirm()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

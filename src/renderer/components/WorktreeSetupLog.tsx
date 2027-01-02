import { RefreshIcon } from "@hinacode/icons"
import { useLayoutEffect, useRef } from "react"
import type { Worktree } from "../../shared/domain.ts"
import { toastError } from "../lib/errorMessage.ts"
import { callPromise } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { Button } from "./ui/button.tsx"

const STICK_THRESHOLD = 24

export function WorktreeSetupLog({ worktree }: { worktree: Worktree }) {
  const logRef = useRef<HTMLPreElement>(null)
  const pinnedRef = useRef(true)
  const { setupLog } = worktree

  useLayoutEffect(() => {
    const log = logRef.current
    if (log && setupLog && pinnedRef.current) log.scrollTop = log.scrollHeight
  }, [setupLog])

  const onScroll = () => {
    const log = logRef.current
    if (log) pinnedRef.current = log.scrollHeight - log.scrollTop - log.clientHeight < STICK_THRESHOLD
  }

  return (
    <div className="flex flex-col gap-2">
      {worktree.status === "failed" && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-destructive-tint p-2.5">
          <p role="alert" className="flex-1 basis-36 text-xs text-destructive">
            {m.panel_setup_failed()}
          </p>
          <Button
            variant="outline"
            size="xs"
            className="self-start"
            action={() => callPromise("worktrees.retrySetup", { id: worktree.id }).then(() => undefined, toastError)}
          >
            <RefreshIcon aria-hidden />
            {m.panel_setup_retry()}
          </Button>
        </div>
      )}
      {setupLog === "" ? (
        <p className="text-xs text-muted-foreground">
          {worktree.status === "preparing" ? m.panel_setup_waiting() : m.panel_setup_none()}
        </p>
      ) : (
        <pre
          ref={logRef}
          onScroll={onScroll}
          role="log"
          aria-label={m.panel_setup_log()}
          className="max-h-64 scrollbar-gutter-stable overflow-auto rounded-md bg-muted/50 p-2.5 font-mono text-xs/relaxed wrap-break-word whitespace-pre-wrap"
        >
          {setupLog}
        </pre>
      )}
      {worktree.status === "preparing" && (
        <Button
          variant="outline"
          size="xs"
          className="self-start"
          action={() => callPromise("worktrees.stopSetup", { id: worktree.id }).catch(toastError)}
        >
          {m.panel_setup_stop()}
        </Button>
      )}
    </div>
  )
}

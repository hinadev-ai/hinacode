import type { Thread } from "../../shared/domain.ts"
import { useKeymap } from "../keybindings/useKeybindings.ts"
import { callPromise } from "../lib/rpc.ts"
import { canOpenThreadWindow, openThreadWindow } from "../lib/threadWindow.ts"
import { m } from "../paraglide/messages.js"
import { ChordKeys } from "./ChordKeys.tsx"
import { Button } from "./ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"
import { PipExitIcon, PipIcon } from "@hinacode/icons"

export const opensInWindow = (thread: Thread) => canOpenThreadWindow() && thread.status !== "draft"

export function ThreadWindowButton({ thread }: { thread: Thread }) {
  const chord = useKeymap()["thread.openWindow"]
  if (!opensInWindow(thread)) return null
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={m.thread_open_window()}
            action={() => openThreadWindow(thread.id)}
          />
        }
      >
        <PipIcon aria-hidden />
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {m.thread_open_window()}
        {chord && <ChordKeys chord={chord} />}
      </TooltipContent>
    </Tooltip>
  )
}

export function ThreadInOtherWindow({ threadId }: { threadId: string }) {
  return (
    <div className="m-auto flex max-w-sm flex-col items-center gap-4 px-6 text-center">
      <p className="text-sm text-pretty text-muted-foreground">{m.thread_window_elsewhere()}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button size="sm" action={() => callPromise("windows.openThread", { threadId })}>
          <PipIcon aria-hidden />
          {m.thread_window_show()}
        </Button>
        <Button size="sm" variant="outline" action={() => callPromise("windows.closeThread", { threadId })}>
          <PipExitIcon aria-hidden />
          {m.thread_window_move_back()}
        </Button>
      </div>
    </div>
  )
}

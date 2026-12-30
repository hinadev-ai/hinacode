import { Link, useParams } from "@tanstack/react-router"
import { type ComponentProps, type MouseEvent, use } from "react"
import type { Thread } from "../../shared/domain.ts"
import { isModifiedClick } from "../lib/modifiedClick.ts"
import { openBeside, openInSplit } from "../lib/openBeside.ts"
import { InSplitPane } from "../lib/paneThread.ts"
import { focusShownThread } from "../lib/shownThreads.ts"
import { useBotName } from "../lib/useIsChat.ts"
import { useThreadTabActions } from "../lib/useThreadTabActions.ts"
import { windowRole } from "../lib/windowEntry.ts"
import { useUi } from "../stores/ui.ts"

interface ThreadLinkProps extends Omit<ComponentProps<"a">, "href"> {
  readonly thread: Thread
}

export function ThreadLink({ thread, onClick, ...props }: ThreadLinkProps) {
  const isProject = useBotName(thread.projectId) !== null
  const tabActions = useThreadTabActions(thread.id)
  const pageId = useParams({ strict: false }).threadId
  const inSplitPane = use(InSplitPane)
  const hasTabs = windowRole.kind === "main"
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (event.defaultPrevented) return
    if (hasTabs) tabActions.onClick(event)
    if (event.defaultPrevented || isModifiedClick(event)) return
    if (focusShownThread(thread.id)) return event.preventDefault()
    if (hasTabs) useUi.getState().setSidePanelOverlayOpen(false)
    if (inSplitPane && thread.id !== pageId) {
      event.preventDefault()
      return openInSplit(thread.id)
    }
    if (!isProject && openBeside(thread.id)) event.preventDefault()
  }
  return (
    <Link
      {...props}
      to="/thread/$threadId"
      params={{ threadId: thread.id }}
      onClick={open}
      {...(hasTabs && { onAuxClick: tabActions.onAuxClick })}
    />
  )
}

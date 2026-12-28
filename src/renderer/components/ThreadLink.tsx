import { Link } from "@tanstack/react-router"
import type { ComponentProps, MouseEvent } from "react"
import type { Thread } from "../../shared/domain.ts"
import { isModifiedClick } from "../lib/modifiedClick.ts"
import { openBeside } from "../lib/openBeside.ts"
import { useBotName } from "../lib/useIsChat.ts"
import { useThreadTabActions } from "../lib/useThreadTabActions.ts"
import { windowRole } from "../lib/windowEntry.ts"

interface ThreadLinkProps extends Omit<ComponentProps<"a">, "href"> {
  readonly thread: Thread
}

export function ThreadLink({ thread, onClick, ...props }: ThreadLinkProps) {
  const isProject = useBotName(thread.projectId) !== null
  const tabActions = useThreadTabActions(thread.id)
  const hasTabs = windowRole.kind === "main"
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (event.defaultPrevented) return
    if (hasTabs) tabActions.onClick(event)
    if (event.defaultPrevented || isProject || isModifiedClick(event)) return
    if (openBeside(thread.id)) event.preventDefault()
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

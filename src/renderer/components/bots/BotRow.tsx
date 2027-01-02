import { useNavigate, useParams } from "@tanstack/react-router"
import { type RefObject, useState } from "react"
import type { ProjectOverview } from "../../lib/projectOverviews.ts"
import { startThread } from "../../lib/startThread.ts"
import { isStartedByBot, selectOpenableThread, useThreads } from "../../stores/threads.ts"
import { StatusIndicator } from "../SidebarThreadList.tsx"
import { Button } from "../ui/button.tsx"
import { ProjectLeadingMark, ProjectNameLine, projectStatusLabel } from "./ProjectLabel.tsx"
import { ProjectRowActions } from "./ProjectRowActions.tsx"

interface BotRowProps {
  readonly overview: ProjectOverview
  readonly focusAfterRemoval: RefObject<HTMLElement | null>
}

export function BotRow({ overview: { project, chat, status }, focusAfterRemoval }: BotRowProps) {
  const navigate = useNavigate()
  const { threadId } = useParams({ strict: false })
  const current = useThreads((state) => {
    const thread = threadId === undefined ? undefined : selectOpenableThread(threadId)(state)
    return (
      thread !== undefined && (thread.projectId === project.id || isStartedByBot(state, new Set([project.id]), thread))
    )
  })
  const [menuOpen, setMenuOpen] = useState(false)

  return (
    <div
      data-menu-open={menuOpen}
      data-current={current}
      onContextMenu={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) return
        event.preventDefault()
        setMenuOpen(true)
      }}
      className="group/project flex items-center gap-0.5 rounded-lg pe-1.5 hover:bg-sidebar-row-hover data-[current=true]:selected-bar data-[current=true]:bg-sidebar-row-selected data-[menu-open=true]:bg-sidebar-row-hover"
    >
      <Button
        variant="ghost"
        aria-current={current ? "page" : undefined}
        action={() => startThread(project, navigate)}
        className="h-8 min-w-0 flex-1 justify-start gap-2 ps-2.5 pe-0 text-sm hover:bg-transparent dark:hover:bg-transparent"
      >
        <ProjectLeadingMark project={project} />
        <ProjectNameLine project={project} />
        <span className="ms-auto flex shrink-0">
          <StatusIndicator state={status.state} label={projectStatusLabel(status)} />
        </span>
      </Button>
      <ProjectRowActions
        project={project}
        chat={chat}
        menuOpen={menuOpen}
        onMenuOpenChange={setMenuOpen}
        removedOnPinChange
        focusAfterRemoval={focusAfterRemoval}
      />
    </div>
  )
}

import { useAtomValue } from "@effect/atom-react"
import { CloseIcon, ExpandIcon } from "@hinacode/icons"
import { useNavigate } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import type { CSSProperties } from "react"
import { RiArrowLeftRightLine } from "react-icons/ri"
import type { Project, Thread } from "../../shared/domain.ts"
import type { RowState } from "../../shared/threadStatus.ts"
import { splitWith } from "../lib/openBeside.ts"
import { InSplitPane } from "../lib/paneThread.ts"
import { projectName as projectLabel } from "../lib/projectName.ts"
import { projectsAtom } from "../lib/rpc.ts"
import { threadTitle } from "../lib/threadTitle.ts"
import { useMarkSeen } from "../lib/useMarkSeen.ts"
import { cn } from "../lib/utils.ts"
import { observeVisibleAnimation } from "../lib/visibleAnimation.ts"
import { m } from "../paraglide/messages.js"
import { selectOpenableThread, useThreads } from "../stores/threads.ts"
import { useWorkspaceTabs } from "../stores/workspaceTabs.ts"
import { BotMark } from "./ProjectMark.tsx"
import { useThreadRowState } from "./SidebarThreadList.tsx"
import { ThreadView } from "./ThreadView.tsx"
import { Button } from "./ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"

const noProjects: ReadonlyArray<Project> = []

const closeSplitPane = () => {
  useWorkspaceTabs.getState().closeSplit()
}

const splitDotClass = (state: RowState): string => {
  switch (state) {
    case "running":
    case "background":
      return "animate-working-dot bg-working motion-reduce:animate-none"
    case "awaiting_approval":
    case "interrupted":
    case "limited":
    case "pr_conflicting":
    case "pr_checksFailing":
    case "pr_changesRequested":
      return "bg-attention"
    case "unseen_failed":
      return "bg-destructive"
    case "unseen_completed":
      return "bg-success"
    case "idle":
    case "draft":
    case "archived":
      return "bg-muted-foreground/40"
  }
}

function SplitStatusDot({ thread }: { readonly thread: Thread }) {
  const state = useThreadRowState(thread)
  const animated = state === "running" || state === "background"
  return (
    <span
      ref={animated ? observeVisibleAnimation : undefined}
      aria-hidden
      className={cn("size-2 shrink-0 rounded-full", splitDotClass(state))}
    />
  )
}

export interface SplitThreadPaneProps {
  readonly threadId: string
  readonly primaryThreadId: string
  readonly style?: CSSProperties
  readonly className?: string
}

export function SplitThreadPane({ threadId, primaryThreadId, style, className }: SplitThreadPaneProps) {
  const navigate = useNavigate()
  const splitThread = useThreads(selectOpenableThread(threadId))
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => noProjects)

  useMarkSeen(threadId)

  if (!splitThread) return null

  const project = projects.find((candidate) => candidate.id === splitThread.projectId)
  const projectName = project && project.kind !== "bot" ? projectLabel(project) : undefined
  const title = threadTitle(splitThread, project)

  const handleSwap = () => {
    const nextThreadId = useWorkspaceTabs.getState().swapSplit(primaryThreadId)
    if (nextThreadId === null) return
    splitWith(nextThreadId, primaryThreadId)
    return navigate({ to: "/thread/$threadId", params: { threadId: nextThreadId } })
  }

  const handlePromote = () => {
    useWorkspaceTabs.getState().closeSplit()
    return navigate({ to: "/thread/$threadId", params: { threadId: splitThread.id } })
  }

  return (
    <section
      aria-label={m.workspace_tab_split_label()}
      data-workspace-pane="split"
      style={style}
      className={cn("flex min-h-0 min-w-0 flex-col bg-background", className)}
    >
      <div className="sticky top-0 z-20 flex h-9 shrink-0 items-center gap-2 border-b border-border bg-sidebar/40 px-3">
        <SplitStatusDot thread={splitThread} />
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs">
          {projectName && (
            <span className="max-w-28 min-w-8 shrink-100 truncate text-muted-foreground" title={projectName}>
              {projectName}
            </span>
          )}
          <BotMark project={project} className="size-3.5 text-muted-foreground" />
          <span className="min-w-0 truncate font-medium text-foreground" title={title}>
            {title}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button variant="ghost" size="icon-xs" aria-label={m.workspace_tab_split_swap()} action={handleSwap} />
              }
            >
              <RiArrowLeftRightLine aria-hidden />
            </TooltipTrigger>
            <TooltipContent side="bottom">{m.workspace_tab_split_swap()}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.workspace_tab_split_promote()}
                  action={handlePromote}
                />
              }
            >
              <ExpandIcon aria-hidden />
            </TooltipTrigger>
            <TooltipContent side="bottom">{m.workspace_tab_split_promote()}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.workspace_tab_split_close()}
                  onClick={closeSplitPane}
                />
              }
            >
              <CloseIcon aria-hidden />
            </TooltipTrigger>
            <TooltipContent side="bottom">{m.workspace_tab_split_close()}</TooltipContent>
          </Tooltip>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <InSplitPane value>
          <ThreadView key={splitThread.id} thread={splitThread} />
        </InSplitPane>
      </div>
    </section>
  )
}

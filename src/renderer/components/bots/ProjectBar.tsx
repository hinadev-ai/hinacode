import { useAtomValue } from "@effect/atom-react"
import { ArchiveIcon, CloudIcon, LaptopIcon, MoonIcon, SettingsIcon } from "@hinacode/icons"
import { observeVisibleAnimation } from "../../lib/visibleAnimation.ts"
import { AsyncResult } from "effect/reactivity"
import { RiPauseLine } from "react-icons/ri"
import { useShallow } from "zustand/react/shallow"
import { isStopped } from "../../../shared/threadLifecycle.ts"
import { isProjectArchived, type Project, type ProjectPlacement, type Thread } from "../../../shared/domain.ts"
import { environmentOf, useClouds } from "../../lib/environments.ts"
import { projectsAtom } from "../../lib/rpc.ts"
import { useProjectThreads } from "../../lib/projectThreads.ts"
import { windowRole } from "../../lib/windowEntry.ts"
import { useArchiveProject } from "../../lib/useArchiveProject.ts"
import { m } from "../../paraglide/messages.js"
import { useProjectPanels } from "../../stores/projectPanels.ts"
import { selectThreadsStartedByBot, useThreads } from "../../stores/threads.ts"
import { useUi } from "../../stores/ui.ts"
import { Button } from "../ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip.tsx"
import { openProjectSettings } from "./ProjectSettingsDialog.tsx"

const noProjects: ReadonlyArray<Project> = []

const placementLabel = (placement: ProjectPlacement | null | undefined) => {
  switch (placement) {
    case "cloud":
      return m.bot_placement_cloud()
    case "auto":
      return m.bot_placement_auto()
    case "local":
      return m.bot_placement_local()
    default:
      return m.bot_placement_default()
  }
}

export function ProjectBar({ thread }: { thread: Thread }) {
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => noProjects)
  const bot = projects.find((project) => project.id === thread.projectId && project.kind === "bot")
  if (bot === undefined) return null
  return <ProjectBarContent thread={thread} bot={bot} projects={projects} />
}

function ProjectBarContent({
  thread,
  bot,
  projects,
}: {
  thread: Thread
  bot: Project
  projects: ReadonlyArray<Project>
}) {
  const threadsIn = useProjectThreads(thread.projectId)
  const started = useThreads(useShallow(selectThreadsStartedByBot(thread.projectId)))
  const clouds = useClouds()
  const showView = useUi((state) => state.showView)

  const cloudStatusById = new Map(clouds.map((cloud) => [cloud.id, cloud.status]))
  const projectById = new Map(projects.map((project) => [project.id, project]))
  const runningCount = threadsIn("working").length
  const sleepingCount = started.filter((child) => {
    const childEnv = environmentOf(projectById.get(child.projectId))
    return childEnv !== null && cloudStatusById.get(childEnv) === "stopped"
  }).length
  const archived = isProjectArchived(bot)
  const holdsReports = !archived && thread.status === "idle" && isStopped(thread)
  const { restore } = useArchiveProject()

  const openPanel = (view: "bot" | "context") => {
    if (view === "bot") useProjectPanels.getState().closeThread(thread.id)
    showView(thread.id, view, { focus: true })
  }

  return (
    <section
      aria-label={m.bot_bar_label()}
      className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 bg-muted/25 px-3 py-1.5 text-xs"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {archived && (
          <span className="inline-flex h-6 items-center gap-1 rounded-md border border-border/70 bg-muted px-2 font-medium text-muted-foreground">
            <ArchiveIcon aria-hidden className="size-3.5 shrink-0" />
            {m.bot_archived_badge()}
          </span>
        )}
        {holdsReports && (
          <span className="inline-flex h-6 items-center gap-1 rounded-md border border-attention/35 bg-attention/10 px-2 font-medium text-attention">
            <RiPauseLine aria-hidden className="size-3.5 shrink-0" />
            {m.bot_reports_held()}
          </span>
        )}
        {runningCount > 0 && (
          <button
            type="button"
            onClick={() => openPanel("bot")}
            className="inline-flex h-6 items-center gap-1.5 rounded-md border border-border/70 bg-background/80 px-2 text-foreground tabular-nums transition-[background-color,transform] duration-150 ease-out outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] motion-reduce:transition-none"
          >
            <span
              ref={observeVisibleAnimation}
              aria-hidden
              className="size-1.5 animate-pulse rounded-full bg-working motion-reduce:animate-none"
            />
            {m.bot_bar_running({ count: runningCount })}
          </button>
        )}
        {sleepingCount > 0 && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={m.bot_bar_sleeping({ count: sleepingCount })}
                  onClick={() => openPanel("bot")}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-border/70 bg-background/70 px-2 text-muted-foreground tabular-nums transition-[background-color,color,transform] duration-150 ease-out outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] motion-reduce:transition-none"
                />
              }
            >
              <MoonIcon aria-hidden className="size-3.5 shrink-0" />
              {m.bot_bar_sleeping({ count: sleepingCount })}
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-64">
              {m.bot_bar_sleeping_tip()}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      <div className="ms-auto flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => openPanel("context")}
          title={m.bot_placement_label()}
          className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-muted-foreground transition-[background-color,color] duration-150 ease-out outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
        >
          {bot.placement === "cloud" || bot.placement === "auto" ? (
            <CloudIcon aria-hidden className="size-3.5 shrink-0" />
          ) : (
            <LaptopIcon aria-hidden className="size-3.5 shrink-0" />
          )}
          <span>{placementLabel(bot.placement)}</span>
        </button>
        {archived && (
          <Button size="xs" className="active:scale-[0.98]" action={() => restore(bot)}>
            {m.bot_restore()}
          </Button>
        )}
        {windowRole.kind === "main" && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.bot_settings_title()}
            title={m.bot_settings_title()}
            action={() => openProjectSettings(bot)}
          >
            <SettingsIcon aria-hidden />
          </Button>
        )}
      </div>
    </section>
  )
}

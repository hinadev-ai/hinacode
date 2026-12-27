import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  ArchiveIcon,
  CloudIcon,
  FolderIcon,
  LaptopIcon,
  MoonIcon,
  PlayIcon,
  PlusIcon,
  SettingsIcon,
} from "@hinacode/icons"
import { useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { RiGitPullRequestLine, RiPauseLine } from "react-icons/ri"
import { toast } from "sonner"
import { useShallow } from "zustand/react/shallow"
import { isStopped } from "../../../shared/threadLifecycle.ts"
import { isProjectArchived, type Project, type ProjectPlacement, type Thread } from "../../../shared/domain.ts"
import { environmentOf, useClouds, useThreadEnvironment } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { projectsAtom, updateProjectAtom } from "../../lib/rpc.ts"
import { useProjectThreads } from "../../lib/projectThreads.ts"
import { startThread } from "../../lib/startThread.ts"
import { windowRole } from "../../lib/windowEntry.ts"
import { useArchiveProject } from "../../lib/useArchiveProject.ts"
import { m } from "../../paraglide/messages.js"
import { useProjectPanels } from "../../stores/projectPanels.ts"
import { usePullRequests } from "../../stores/pullRequests.ts"
import { selectThreadsStartedByBot, useThreads } from "../../stores/threads.ts"
import { useUi } from "../../stores/ui.ts"
import { Button } from "../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"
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
  const navigate = useNavigate()
  const environment = useThreadEnvironment(thread.id)
  const threadsIn = useProjectThreads(thread.projectId)
  const started = useThreads(useShallow(selectThreadsStartedByBot(thread.projectId)))
  const pullRequestsByThread = usePullRequests((state) => state.byThreadId)
  const clouds = useClouds()
  const showView = useUi((state) => state.showView)
  const updateProject = useAtomSet(updateProjectAtom, { mode: "promise" })

  const cloudStatusById = new Map(clouds.map((cloud) => [cloud.id, cloud.status]))
  const projectById = new Map(projects.map((project) => [project.id, project]))
  const linkedFolders = projects.filter(
    (project) =>
      project.kind === "folder" && environmentOf(project) === environment && bot.folderIds.includes(project.id),
  )

  const runningCount = threadsIn("working").length
  const sleepingCount = started.filter((child) => {
    const childEnv = environmentOf(projectById.get(child.projectId))
    return childEnv !== null && cloudStatusById.get(childEnv) === "stopped"
  }).length
  const needsYouCount = threadsIn("needsYou").length
  const prUrls = new Set<string>()
  for (const candidate of [thread, ...started]) {
    for (const link of pullRequestsByThread[candidate.id] ?? []) prUrls.add(link.url)
  }
  const prCount = prUrls.size
  const archived = isProjectArchived(bot)
  const paused = !archived && bot.paused === true
  const holdsReports = !archived && !paused && thread.status === "idle" && isStopped(thread)
  const { restore } = useArchiveProject()

  const togglePaused = async () => {
    try {
      await updateProject({ id: bot.id, paused: !paused })
    } catch (cause) {
      toast.error(m.bot_pause_failed({ message: errorMessage(cause) }))
    }
  }

  const openPanel = (view: "bot" | "context") => {
    if (view === "bot") useProjectPanels.getState().closeThread(thread.id)
    showView(thread.id, view, { focus: true })
  }

  return (
    <section
      aria-label={m.bot_bar_label()}
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-1.5 text-xs transition-colors duration-150 ease-out motion-reduce:transition-none",
        paused ? "border-attention/30 bg-attention/5" : "border-border/60 bg-muted/25",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {archived && (
          <span className="inline-flex h-6 items-center gap-1 rounded-md border border-border/70 bg-muted px-2 font-medium text-muted-foreground">
            <ArchiveIcon aria-hidden className="size-3.5 shrink-0" />
            {m.bot_archived_badge()}
          </span>
        )}
        {paused && (
          <span className="inline-flex h-6 items-center gap-1 rounded-md border border-attention/35 bg-attention/10 px-2 font-medium text-attention">
            <RiPauseLine aria-hidden className="size-3.5 shrink-0" />
            {m.bot_paused_badge()}
          </span>
        )}
        {holdsReports && (
          <span className="inline-flex h-6 items-center gap-1 rounded-md border border-attention/35 bg-attention/10 px-2 font-medium text-attention">
            <RiPauseLine aria-hidden className="size-3.5 shrink-0" />
            {m.bot_reports_held()}
          </span>
        )}
        {needsYouCount > 0 && (
          <button
            type="button"
            onClick={() => openPanel("bot")}
            className="inline-flex h-6 items-center gap-1.5 rounded-md border border-attention/35 bg-attention/10 px-2 font-medium text-attention tabular-nums transition-[background-color,transform] duration-150 ease-out outline-none hover:bg-attention/15 focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] motion-reduce:transition-none"
          >
            <span aria-hidden className="size-1.5 rounded-full bg-attention" />
            {m.bot_bar_needs_you({ count: needsYouCount })}
          </button>
        )}
        {runningCount > 0 && (
          <button
            type="button"
            onClick={() => openPanel("bot")}
            className="inline-flex h-6 items-center gap-1.5 rounded-md border border-border/70 bg-background/80 px-2 text-foreground tabular-nums transition-[background-color,transform] duration-150 ease-out outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] motion-reduce:transition-none"
          >
            <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-working motion-reduce:animate-none" />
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
        {prCount > 0 && (
          <button
            type="button"
            onClick={() => openPanel("bot")}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2 text-foreground tabular-nums transition-[background-color,transform] duration-150 ease-out outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] motion-reduce:transition-none"
          >
            <RiGitPullRequestLine aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            {m.bot_bar_prs({ count: prCount })}
          </button>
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
        {linkedFolders.length === 1 ? (
          <Button
            variant="outline"
            size="xs"
            className="active:scale-[0.98]"
            action={() => startThread(linkedFolders[0]!, navigate, undefined, bot.id)}
          >
            <PlusIcon aria-hidden />
            {m.bot_bar_new_thread()}
          </Button>
        ) : linkedFolders.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" size="xs" className="active:scale-[0.98]" />}>
              <PlusIcon aria-hidden />
              {m.bot_bar_new_thread()}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {linkedFolders.map((folder) => (
                <DropdownMenuItem key={folder.id} onClick={() => void startThread(folder, navigate, undefined, bot.id)}>
                  <FolderIcon aria-hidden />
                  <span className="truncate">{folder.name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {archived ? (
          <Button size="xs" className="active:scale-[0.98]" action={() => restore(bot)}>
            {m.bot_restore()}
          </Button>
        ) : (
          <Button
            variant={paused ? "default" : "ghost"}
            size="xs"
            className="active:scale-[0.98]"
            action={togglePaused}
          >
            {paused ? <PlayIcon aria-hidden /> : <RiPauseLine aria-hidden className="size-3.5" />}
            {paused ? m.bot_resume() : m.bot_pause()}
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

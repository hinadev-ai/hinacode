import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  CloudIcon,
  ComputerIcon,
  FolderIcon,
  LaptopIcon,
  PlayIcon,
  PlusIcon,
  SpinnerIcon,
} from "@hinacode/icons"
import { Link } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import { RiPauseLine } from "react-icons/ri"
import { toast } from "sonner"
import type { Project, ProjectPlacement, Routine, Thread, ThreadVm } from "../../../shared/domain.ts"
import { environmentOf, useThreadEnvironment } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import {
  callPromise,
  type EnvironmentId,
  projectsAtom,
  routinesAtom,
  threadVmAtom,
  updateProjectAtom,
} from "../../lib/rpc.ts"
import { useSettings } from "../../lib/settings.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { useUi } from "../../stores/ui.ts"
import { routineTiming } from "../settings/routines/shared.tsx"
import { Button, buttonVariants } from "../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"
import { BotConnections } from "./BotConnections.tsx"
import { BotFiles } from "./BotFileSection.tsx"
import { Section, ViewBody } from "./Section.tsx"

const noProjects: ReadonlyArray<Project> = []
const noRoutines: ReadonlyArray<Routine> = []
const noVm: ThreadVm = { status: "none" }

export function BotContextView({ thread }: { thread: Thread }) {
  const environment = useThreadEnvironment(thread.id)
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => noProjects)
  const bot = projects.find((project) => project.id === thread.projectId)
  if (bot === undefined) return null

  return (
    <ViewBody>
      <BotExecution bot={bot} />
      <BotFolders
        bot={bot}
        folders={projects.filter((project) => project.kind === "folder" && environmentOf(project) === environment)}
      />
      <BotFiles root={bot.rootPath} status={thread.status} />
      <BotRoutines projectId={bot.id} />
      <BotConnections projectId={bot.id} botName={bot.name} environment={environment} />
      <BotVmSection threadId={thread.id} environment={environment} />
    </ViewBody>
  )
}

const placementChoices: ReadonlyArray<{
  readonly value: ProjectPlacement | null
  readonly label: () => string
}> = [
  { value: null, label: m.bot_placement_default },
  { value: "cloud", label: m.bot_placement_cloud },
  { value: "auto", label: m.bot_placement_auto },
  { value: "local", label: m.bot_placement_local },
]

function BotExecution({ bot }: { bot: Project }) {
  const updateProject = useAtomSet(updateProjectAtom, { mode: "promise" })
  const current = bot.placement ?? null
  const paused = bot.paused === true

  const setPlacement = async (placement: ProjectPlacement | null) => {
    try {
      await updateProject({ id: bot.id, placement })
    } catch (cause) {
      toast.error(m.bot_placement_failed({ message: errorMessage(cause) }))
    }
  }

  const togglePaused = async () => {
    try {
      await updateProject({ id: bot.id, paused: !paused })
    } catch (cause) {
      toast.error(m.bot_pause_failed({ message: errorMessage(cause) }))
    }
  }

  return (
    <Section
      title={m.bot_execution_title()}
      action={
        <Button variant={paused ? "default" : "ghost"} size="xs" action={togglePaused}>
          {paused ? <PlayIcon aria-hidden /> : <RiPauseLine aria-hidden className="size-3.5" />}
          {paused ? m.bot_resume() : m.bot_pause()}
        </Button>
      }
    >
      <div className="flex flex-col gap-2">
        <fieldset aria-label={m.bot_placement_label()} className="grid grid-cols-4 gap-1 rounded-lg bg-muted p-1">
          {placementChoices.map((choice) => {
            const selected = current === choice.value
            return (
              <Button
                key={choice.value ?? "default"}
                variant="ghost"
                size="xs"
                aria-pressed={selected}
                action={() => setPlacement(choice.value)}
                className={cn(
                  "h-7 gap-1 px-1.5 text-xs transition-[background-color,color,box-shadow] duration-150 ease-out motion-reduce:transition-none",
                  selected
                    ? "bg-background font-medium text-foreground shadow-xs ring-1 ring-border hover:bg-background"
                    : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                )}
              >
                {choice.value === "cloud" && <CloudIcon aria-hidden className="size-3 shrink-0" />}
                {choice.value === "local" && <LaptopIcon aria-hidden className="size-3 shrink-0" />}
                <span className="truncate">{choice.label()}</span>
              </Button>
            )
          })}
        </fieldset>
        <p className="text-[11px] text-muted-foreground">{m.bot_placement_hint()}</p>
        {paused && (
          <p className="rounded-lg border border-attention/30 bg-attention/5 px-2.5 py-1.5 text-xs text-attention">
            {m.bot_paused_hint()}
          </p>
        )}
      </div>
    </Section>
  )
}

function BotFolders({ bot, folders }: { bot: Project; folders: ReadonlyArray<Project> }) {
  const updateProject = useAtomSet(updateProjectAtom, { mode: "promise" })
  const linked = folders.filter(({ id }) => bot.folderIds.includes(id))
  const others = folders.filter(({ id }) => !bot.folderIds.includes(id))

  const link = async (folderIds: ReadonlyArray<string>) => {
    try {
      await updateProject({ id: bot.id, folderIds, seenFolderIds: bot.folderIds })
    } catch (cause) {
      toast.error(m.bot_folders_failed({ message: errorMessage(cause) }))
    }
  }

  return (
    <Section
      title={m.bot_folders_label()}
      action={
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button variant="ghost" size="icon-xs" aria-label={m.bot_folders_add()} />}
            disabled={others.length === 0}
          >
            <PlusIcon aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {others.map((folder) => (
              <DropdownMenuItem key={folder.id} onClick={() => void link([...bot.folderIds, folder.id])}>
                <FolderIcon aria-hidden />
                <span className="truncate">{folder.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      }
    >
      {linked.length === 0 ? (
        <p className="text-sm text-muted-foreground">{m.bot_folders_empty()}</p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {linked.map((folder) => (
            <li key={folder.id} className="flex min-w-0 items-center gap-2 text-sm">
              <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span dir="auto" className="min-w-0 flex-1 truncate" title={folder.rootPath}>
                {folder.name}
              </span>
              {folder.repository !== undefined && (
                <span
                  title={m.bot_folder_cloud_ready()}
                  className="inline-flex shrink-0 items-center text-muted-foreground"
                >
                  <CloudIcon aria-hidden className="size-3.5" />
                </span>
              )}
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.bot_folders_remove({ folder: folder.name })}
                action={() => link(bot.folderIds.filter((id) => id !== folder.id))}
              >
                <CloseIcon aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

function BotVmSection({ threadId, environment }: { threadId: string; environment: EnvironmentId }) {
  const { experimental } = useSettings(environment)
  if (!experimental.tinyVm) {
    return (
      <Section title={m.bot_vm_title()}>
        <div className="flex items-center gap-2 rounded-lg border border-border/60 px-2.5 py-2">
          <ComputerIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">{m.bot_vm_disabled_hint()}</p>
          <Link
            to="/settings"
            search={{ page: "experimental" }}
            className={cn(buttonVariants({ variant: "outline", size: "xs" }), "shrink-0")}
          >
            {m.bot_vm_settings()}
          </Link>
        </div>
      </Section>
    )
  }
  return <BotVmCard threadId={threadId} />
}

const vmStatusText = (vm: ThreadVm) => {
  switch (vm.status) {
    case "none":
      return m.bot_vm_status_none()
    case "starting":
      return m.bot_vm_status_starting()
    case "failed":
      return vm.message || m.bot_vm_status_failed()
    case "running":
      if (vm.control === "user" && vm.agentWaiting) return vm.request ?? m.bot_vm_status_waiting()
      return vm.control === "user" ? m.bot_vm_status_running_user() : m.bot_vm_status_running_agent()
  }
}

function BotVmCard({ threadId }: { threadId: string }) {
  const vm = AsyncResult.getOrElse(useAtomValue(threadVmAtom(threadId)), () => noVm)
  const showView = useUi((state) => state.showView)
  const waiting = vm.status === "running" && vm.control === "user" && vm.agentWaiting

  const startVm = async () => {
    try {
      await callPromise("vm.start", { threadId })
      showView(threadId, "tinyVm", { focus: true })
    } catch (cause) {
      toast.error(m.bot_vm_start_failed({ message: errorMessage(cause) }))
    }
  }

  return (
    <Section title={m.bot_vm_title()}>
      <div
        className={cn(
          "flex items-center gap-2.5 rounded-lg border px-2.5 py-2",
          waiting ? "border-attention/40 bg-attention/5" : "border-border/60",
        )}
      >
        {vm.status === "starting" ? (
          <SpinnerIcon
            aria-hidden
            className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
          />
        ) : (
          <span className="relative flex shrink-0">
            <ComputerIcon aria-hidden className={cn("size-4", waiting ? "text-attention" : "text-muted-foreground")} />
            {vm.status === "running" && (
              <span
                aria-hidden
                className={cn(
                  "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-2 ring-background",
                  waiting ? "bg-attention" : "bg-success",
                )}
              />
            )}
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className={cn("truncate text-xs font-medium", waiting && "text-attention")}>{vmStatusText(vm)}</span>
          {vm.status === "running" && <span className="truncate text-xs text-muted-foreground">{vm.template}</span>}
        </div>
        {vm.status === "none" ? (
          <Button size="xs" variant="outline" action={startVm}>
            {m.vm_start()}
          </Button>
        ) : (
          <Button size="xs" variant="outline" onClick={() => showView(threadId, "tinyVm", { focus: true })}>
            {m.bot_vm_open()}
          </Button>
        )}
      </div>
    </Section>
  )
}

function BotRoutines({ projectId }: { projectId: string }) {
  const routines = AsyncResult.getOrElse(useAtomValue(routinesAtom), () => noRoutines).filter(
    (routine) => routine.projectId === projectId,
  )
  if (routines.length === 0) return null

  return (
    <Section
      title={m.bot_conductor_routines()}
      action={
        <Link
          to="/settings"
          search={{ page: "routines" }}
          className={cn(buttonVariants({ variant: "ghost", size: "xs" }), "text-muted-foreground")}
        >
          {m.bot_conductor_routines_manage()}
          <ChevronRightIcon aria-hidden />
        </Link>
      }
    >
      <ul className="flex flex-col gap-1.5">
        {routines.map((routine) => (
          <BotRoutineRow key={routine.id} routine={routine} />
        ))}
      </ul>
    </Section>
  )
}

function BotRoutineRow({ routine }: { routine: Routine }) {
  const runNow = async () => {
    try {
      await callPromise("routines.run", { id: routine.id })
      toast.success(m.bot_conductor_routine_started({ name: routine.name }))
    } catch (cause) {
      toast.error(m.bot_conductor_routine_failed({ name: routine.name, message: errorMessage(cause) }))
    }
  }

  return (
    <li className="flex items-center gap-2 rounded-lg border border-border/60 px-2.5 py-2">
      <ClockIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span dir="auto" className="truncate text-sm font-medium" title={routine.name}>
          {routine.name}
        </span>
        <span className="truncate text-xs text-muted-foreground">{routineTiming(routine)}</span>
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={m.bot_conductor_routine_run({ name: routine.name })}
        title={m.bot_conductor_routine_run({ name: routine.name })}
        action={runNow}
      >
        <PlayIcon aria-hidden />
      </Button>
    </li>
  )
}

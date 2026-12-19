import { ProjectIcon } from "../components/ProjectIcon.tsx"
import { ProviderIcon } from "../components/ProviderIcon.tsx"
import { openFileTab } from "../components/sidePanel/surfaces.ts"
import { commands, isCommandAvailable } from "../keybindings/commands.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { callPromise } from "../lib/rpc.ts"
import { startThread } from "../lib/startThread.ts"
import { m } from "../paraglide/messages.js"
import { selectOpenableThread, selectProjectThreads, useThreads } from "../stores/threads.ts"
import { useUi } from "../stores/ui.ts"
import { useWorktrees } from "../stores/worktrees.ts"
import { type Project, threadFolder, Thread } from "../../shared/domain.ts"
import type { PaletteContext, PaletteItem, PaletteSource } from "./types.ts"
import { ChatIcon, FileTextIcon, FolderAddIcon, PlusIcon, RobotIcon } from "@hinacode/icons"
import { pickChats } from "../lib/chats.ts"
import { environmentOf } from "../lib/environments.ts"
import { projectName } from "../lib/projectName.ts"

const isNotBot = (project: Project) => project.kind !== "bot"

const folderPath = (project: Project) => (project.kind === "folder" ? { subtitle: project.rootPath } : {})

const currentProject = (ctx: PaletteContext) => {
  const thread =
    ctx.threadId && selectOpenableThread(ctx.threadId)({ byId: ctx.threads, drafts: useThreads.getState().drafts })
  return thread ? ctx.projects.find((project) => project.id === thread.projectId) : undefined
}

const startableProjects = (ctx: PaletteContext) => {
  const chats = pickChats(ctx.projects, ctx.clouds, environmentOf(currentProject(ctx)))
  const firstChats = ctx.projects.find((project) => project.kind === "chats")
  return ctx.projects.flatMap((project) => {
    if (project.kind !== "chats") return [project]
    return project === firstChats && chats ? [chats] : []
  })
}

const iconClass = "size-3.5 shrink-0 text-muted-foreground"

const cloudOf = (project: Project, ctx: PaletteContext): Pick<PaletteItem, "cloud" | "keywords"> => {
  const cloud = ctx.clouds.find((candidate) => candidate.id === project.environmentId)
  return cloud ? { cloud, keywords: [cloud.name] } : {}
}

export const threadsSource: PaletteSource = {
  group: "threads",
  items: (_query, ctx) =>
    ctx.projects.filter(isNotBot).flatMap((project) =>
      selectProjectThreads(project.id)({ byId: ctx.threads }).map((thread): PaletteItem => ({
        id: `thread:${thread.id}`,
        group: "threads",
        title: thread.title,
        subtitle: projectName(project),
        icon: <ProviderIcon provider={thread.provider} />,
        ...cloudOf(project, ctx),
        run: () => void ctx.navigate({ to: "/thread/$threadId", params: { threadId: thread.id } }),
      })),
    ),
}

export const projectsSource: PaletteSource = {
  group: "projects",
  items: (_query, ctx) =>
    startableProjects(ctx).map((project): PaletteItem => ({
      id: `project:${project.id}`,
      group: "projects",
      title: isNotBot(project) ? m.sidebar_new_thread_in({ project: projectName(project) }) : project.name,
      ...folderPath(project),
      icon: isNotBot(project) ? (
        <PlusIcon aria-hidden className={iconClass} />
      ) : (
        <RobotIcon aria-hidden className={iconClass} />
      ),
      ...cloudOf(project, ctx),
      run: () => void startThread(project, ctx.navigate),
    })),
}

export const newThreadSource: PaletteSource = {
  group: "projects",
  items: (_query, ctx) => {
    const projects = startableProjects(ctx).filter(isNotBot)
    const newest = Object.values(ctx.threads)
      .filter((thread) => thread.createdBy === "user")
      .reduce<Thread | undefined>(
        (latest, thread) => (latest && latest.createdAt > thread.createdAt ? latest : thread),
        undefined,
      )
    const preferred = ctx.threadId
      ? currentProject(ctx)
      : ctx.projects.find((project) => project.id === newest?.projectId)
    const isCurrent = (project: Project) =>
      project.id === preferred?.id || (project.kind === "chats" && preferred?.kind === "chats")
    const items = projects.map((project, index) => {
      const item: PaletteItem = {
        id: `new-thread:${project.id}`,
        group: "projects",
        title: projectName(project),
        ...folderPath(project),
        icon:
          project.kind === "chats" ? (
            <ChatIcon aria-hidden className={iconClass} />
          ) : (
            <ProjectIcon projectId={project.id} />
          ),
        ...cloudOf(project, ctx),
        ...(index < 9 ? { chord: `Mod+${index + 1}` } : {}),
        run: () => void startThread(project, ctx.navigate),
      }
      return { project, item }
    })
    const addProject: PaletteItem = {
      id: "new-thread:add-project",
      group: "commands",
      title: m.project_add_existing(),
      icon: <FolderAddIcon aria-hidden className={iconClass} />,
      run: () => useUi.getState().setAddProjectOpen(true),
    }
    return [...items.filter(({ project }) => isCurrent(project)), ...items.filter(({ project }) => !isCurrent(project))]
      .map(({ item }) => item)
      .concat(addProject)
  },
}

export const importSessionSource: PaletteSource = {
  group: "projects",
  items: (_query, ctx) => {
    const current = ctx.threadId ? ctx.threads[ctx.threadId]?.projectId : undefined
    return ctx.projects
      .filter((project) => project.kind === "folder")
      .toSorted((a, b) => Number(b.id === current) - Number(a.id === current))
      .map((project): PaletteItem => ({
        id: `import-session:${project.id}`,
        group: "projects",
        title: projectName(project),
        subtitle: project.rootPath,
        icon: <ProjectIcon projectId={project.id} />,
        ...cloudOf(project, ctx),
        run: () => useUi.getState().setImportSessionProjectId(project.id),
      }))
  },
}

export const commandsSource: PaletteSource = {
  group: "commands",
  items: (_query, ctx) =>
    commands
      .filter((command) => isCommandAvailable(command, ctx.experimental))
      .map((command) => {
        const chord = ctx.keymap[command.id]
        return {
          id: `command:${command.id}`,
          group: "commands",
          title: command.title(),
          ...(chord ? { chord } : {}),
          run: () => command.run({ ...ctx, fromPalette: true }),
        }
      }),
}

export const openFile = (ctx: PaletteContext, path: string) => {
  const thread = ctx.threadId ? ctx.threads[ctx.threadId] : undefined
  if (!thread) return
  const worktree = thread.worktreeId ? useWorktrees.getState().byId[thread.worktreeId] : undefined
  const live = worktree?.status === "removed" ? undefined : worktree
  const project = ctx.projects.find((candidate) => candidate.id === thread.projectId)
  const root = live?.path ?? (project && threadFolder(project, thread.sideOf ?? thread.id))
  if (root !== undefined) openFileTab(thread.id, { root, path, mode: "kept" })
}

const fileItem = (ctx: PaletteContext, path: string): PaletteItem => {
  const slash = path.lastIndexOf("/")
  return {
    id: `file:${path}`,
    group: "files",
    title: path.slice(slash + 1),
    ...(slash > 0 ? { subtitle: path.slice(0, slash) } : {}),
    keywords: [path],
    icon: <FileTextIcon aria-hidden className={iconClass} />,
    run: () => openFile(ctx, path),
  }
}

const FILES_TTL_MS = 5_000
let filesCache: { threadId: string; at: number; items: Promise<ReadonlyArray<PaletteItem>> } | null = null

const threadFiles = (threadId: string, ctx: PaletteContext) => {
  if (filesCache?.threadId === threadId && Date.now() - filesCache.at < FILES_TTL_MS) return filesCache.items
  const items = callPromise("files.list", { threadId }).then(
    (paths) => paths.map((path) => fileItem(ctx, path)),
    (cause: unknown) => {
      console.error(`Could not list files: ${errorMessage(cause)}`)
      return []
    },
  )
  filesCache = { threadId, at: Date.now(), items }
  return items
}

export const filesSource: PaletteSource = {
  group: "files",
  items: (query, ctx) => (ctx.threadId && query.trim() !== "" ? threadFiles(ctx.threadId, ctx) : []),
}

import { ProjectIcon } from "../components/ProjectIcon.tsx"
import { ProjectMark } from "../components/ProjectMark.tsx"
import { ProviderIcon } from "../components/ProviderIcon.tsx"
import { ThemeSwatch } from "../components/ThemeScope.tsx"
import { openFileTab } from "../components/sidePanel/surfaces.ts"
import { commands, isCommandAvailable } from "../keybindings/commands.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { callPromise } from "../lib/rpc.ts"
import { startThread } from "../lib/startThread.ts"
import { m } from "../paraglide/messages.js"
import { selectOpenableThread, selectProjectThreads, useThreads } from "../stores/threads.ts"
import { type ThreadAction, useUi } from "../stores/ui.ts"
import { useWorktrees } from "../stores/worktrees.ts"
import { isProjectArchived, isThreadBusy, type Project, ThemeId, threadFolder, Thread } from "../../shared/domain.ts"
import type { PaletteContext, PaletteItem, PaletteSource } from "./types.ts"
import {
  ArchiveIcon,
  ChatIcon,
  CheckIcon,
  CopyIcon,
  FileTextIcon,
  FolderAddIcon,
  ForkIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  RefreshIcon,
  UnarchiveIcon,
  UnpinIcon,
} from "@hinacode/icons"
import { toast } from "sonner"
import { forksSessions } from "../components/ThreadMenu.tsx"
import { visibleSettingsPages } from "../components/settings/SettingsNav.tsx"
import { themes } from "../lib/appearance.ts"
import { toastError } from "../lib/errorMessage.ts"
import { pickChats } from "../lib/chats.ts"
import { environmentOf } from "../lib/environments.ts"
import { projectName } from "../lib/projectName.ts"

const isNotBot = (project: Project) => project.kind !== "bot"

const currentProject = (ctx: PaletteContext) => {
  const thread =
    ctx.threadId && selectOpenableThread(ctx.threadId)({ byId: ctx.threads, drafts: useThreads.getState().drafts })
  return thread ? ctx.projects.find((project) => project.id === thread.projectId) : undefined
}

const startableProjects = (ctx: PaletteContext) => {
  const chats = pickChats(ctx.projects, ctx.clouds, environmentOf(currentProject(ctx)))
  const firstChats = ctx.projects.find((project) => project.kind === "chats")
  return ctx.projects.flatMap((project) => {
    if (project.kind !== "chats") return isProjectArchived(project) ? [] : [project]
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

const folderNames = (project: Project, ctx: PaletteContext) =>
  ctx.projects
    .filter(
      (folder) =>
        folder.kind === "folder" &&
        environmentOf(folder) === environmentOf(project) &&
        project.folderIds.includes(folder.id),
    )
    .map((folder) => folder.name)

function startItem(project: Project, ctx: PaletteContext, picker: boolean): PaletteItem {
  const base = {
    id: `${picker ? "new-thread" : "project"}:${project.id}`,
    run: () => void startThread(project, ctx.navigate, picker ? "new-tab" : undefined),
    ...cloudOf(project, ctx),
  }
  if (project.kind === "chats") {
    return {
      ...base,
      group: "commands",
      title: m.new_chat(),
      keywords: [m.sidebar_chats(), ...(base.keywords ?? [])],
      icon: <ChatIcon aria-hidden className={iconClass} />,
    }
  }
  if (project.kind === "bot")
    return {
      ...base,
      group: "projects",
      title: project.name,
      label: m.palette_project(),
      subtitle: folderNames(project, ctx).join(" · "),
      subtitleMatchesLast: true,
      icon: <ProjectMark project={project} className={iconClass} />,
    }
  return {
    ...base,
    group: "projects",
    title: picker ? project.name : m.sidebar_new_thread_in({ project: project.name }),
    subtitle: project.rootPath,
    icon: picker ? <ProjectIcon projectId={project.id} /> : <PlusIcon aria-hidden className={iconClass} />,
  }
}

export const projectsSource: PaletteSource = {
  group: "projects",
  items: (_query, ctx) => startableProjects(ctx).map((project) => startItem(project, ctx, false)),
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
    const items = projects.map((project, index) => ({
      project,
      item: { ...startItem(project, ctx, true), ...(index < 9 ? { chord: `Mod+${index + 1}` } : {}) },
    }))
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
      .map((command): PaletteItem => {
        const chord = ctx.keymap[command.id]
        return {
          id: `command:${command.id}`,
          group: command.section,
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
  if (project?.kind === "bot") {
    useUi.getState().showView(thread.id, "context", { focus: true })
    return
  }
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
  usesQuery: true,
  items: (query, ctx) => (ctx.threadId && query.trim() !== "" ? threadFiles(ctx.threadId, ctx) : []),
}

export const threadActionsSource: PaletteSource = {
  group: "thread",
  items: (_query, ctx) => {
    const thread = ctx.threadId ? ctx.threads[ctx.threadId] : undefined
    const project = thread && ctx.projects.find((candidate) => candidate.id === thread.projectId)
    if (!thread || !project || project.kind === "bot" || thread.status === "draft") return []
    const busy = isThreadBusy(thread.status)
    const archived = thread.status === "archived"
    const pinned = thread.pinnedAt !== null
    const action = (id: ThreadAction, title: string, Icon: typeof PencilIcon): PaletteItem => ({
      id: `thread-action:${id}`,
      group: "thread",
      title,
      icon: <Icon aria-hidden className={iconClass} />,
      run: () => useUi.getState().requestThreadAction(thread.id, id),
    })
    return [
      action("rename", m.sidebar_thread_rename(), PencilIcon),
      action("regenerateTitle", m.sidebar_thread_regenerate_title(), RefreshIcon),
      ...(forksSessions[thread.provider] && !busy ? [action("fork", m.sidebar_thread_fork(), ForkIcon)] : []),
      ...(archived
        ? []
        : [action("pin", pinned ? m.sidebar_thread_unpin() : m.sidebar_thread_pin(), pinned ? UnpinIcon : PinIcon)]),
      ...(archived || thread.settledAt !== null
        ? [action("reopen", m.sidebar_thread_unarchive(), UnarchiveIcon)]
        : busy
          ? []
          : [action("settle", m.sidebar_thread_settle(), CheckIcon)]),
      ...(archived || busy ? [] : [action("archive", m.sidebar_thread_archive(), ArchiveIcon)]),
      {
        id: "thread-action:copyId",
        group: "thread",
        title: m.sidebar_thread_copy_id(),
        icon: <CopyIcon aria-hidden className={iconClass} />,
        run: () =>
          void navigator.clipboard
            .writeText(thread.id)
            .then(() => toast.success(m.common_copied()))
            .catch(toastError),
      },
    ]
  },
}

export const settingsPagesSource: PaletteSource = {
  group: "settings",
  items: (_query, ctx) =>
    visibleSettingsPages().map((page): PaletteItem => ({
      id: `settings:${page.id}`,
      group: "settings",
      title: page.label(),
      keywords: [m.palette_group_settings(), ...page.keywords.map((keyword) => keyword())],
      icon: <page.icon aria-hidden className={iconClass} />,
      run: () => void ctx.navigate({ to: "/settings", search: { page: page.id } }),
    })),
}

export const themesSource: PaletteSource = {
  group: "appearance",
  items: (_query, ctx) =>
    ThemeId.literals.map((theme): PaletteItem => ({
      id: `theme:${theme}`,
      group: "appearance",
      title: themes[theme].label(),
      keywords: [m.settings_theme()],
      icon: <ThemeSwatch id={theme} />,
      checked: theme === ctx.theme,
      run: () => void ctx.updateClientSettings({ appearance: { theme } }).catch(toastError),
    })),
}

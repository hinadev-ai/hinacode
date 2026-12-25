import type { Project, ProjectKind, Thread } from "@shared/domain.ts"
import { type ProjectIconId, projectIconId } from "@shared/projectIcons.ts"
import type { IconName } from "@/components/icon"

export const projectKindIcon: Record<ProjectKind, IconName> = { folder: "Folder", chats: "Chat", bot: "Stack" }

const projectIconName: Record<ProjectIconId, IconName> = {
  code: "Code",
  terminal: "Terminal",
  branch: "Branch",
  bug: "Bug",
  package: "Package",
  globe: "Globe",
  layout: "Layout",
  phone: "Phone",
  tablet: "Tablet",
  laptop: "Laptop",
  computer: "Computer",
  server: "Server",
  cpu: "Cpu",
  database: "Database",
  plug: "Plug",
  table: "Table",
  chart: "Chart",
  gauge: "Gauge",
  flow: "Flow",
  link: "Link",
  search: "Search",
  flask: "Flask",
  brain: "Brain",
  robot: "Robot",
  palette: "Palette",
  image: "Image",
  camera: "Camera",
  video: "FileVideo",
  headphones: "Headphones",
  pencil: "Pencil",
  book: "Book",
  document: "FileText",
  translate: "Translate",
  chat: "Chat",
  megaphone: "Megaphone",
  calendar: "Calendar",
  tag: "Tag",
  coin: "Coin",
  cart: "Cart",
  briefcase: "Briefcase",
  game: "Game",
  rocket: "Rocket",
  heart: "Heart",
  home: "Home",
  shield: "Shield",
  key: "Key",
  tools: "Tools",
}

export const projectIcon = (project: Pick<Project, "kind" | "icon">): IconName => {
  const id = project.kind === "bot" ? projectIconId(project) : null
  return id === null ? projectKindIcon[project.kind] : projectIconName[id]
}

export const baseName = (path: string) => path.trim().split(/[\\/]/).filter(Boolean).at(-1) ?? ""

const parentOf = (path: string) =>
  path
    .trim()
    .replace(/[\\/]+$/, "")
    .replace(/[\\/][^\\/]*$/, "")

export function defaultCloneFolder(projects: readonly Project[], repositoryName: string) {
  const newest = projects
    .filter((project) => project.kind === "folder")
    .reduce<Project | null>(
      (latest, project) => (latest === null || project.createdAt > latest.createdAt ? project : latest),
      null,
    )
  const parent = newest === null ? "~/code" : parentOf(newest.rootPath)
  return `${parent}/${repositoryName}`
}

export function projectsByActivity(projects: readonly Project[], threads: readonly Thread[]) {
  const latest = new Map<string, string>()
  for (const thread of threads) {
    const current = latest.get(thread.projectId)
    if (current === undefined || thread.updatedAt > current) latest.set(thread.projectId, thread.updatedAt)
  }
  const activity = (project: Project) => latest.get(project.id) ?? project.createdAt
  return [...projects].sort((a, b) => activity(b).localeCompare(activity(a)))
}

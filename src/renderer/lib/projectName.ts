import type { Project } from "../../shared/domain.ts"
import { parseGitHubRepository } from "../../shared/github.ts"
import { m } from "../paraglide/messages.js"

export const suggestProjectName = (source: string) =>
  parseGitHubRepository(source)?.name ?? source.trim().split(/[\\/]/).filter(Boolean).at(-1) ?? ""

export const projectName = (project: Pick<Project, "kind" | "name">) =>
  project.kind === "chats" ? m.sidebar_chats() : project.name

export const projectNameOf = (projects: ReadonlyArray<Project>, id: string) => {
  const project = projects.find((candidate) => candidate.id === id)
  return project && projectName(project)
}

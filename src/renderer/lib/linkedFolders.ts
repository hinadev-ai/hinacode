import type { Project } from "../../shared/domain.ts"
import { environmentOf } from "./environments.ts"

export const linkedFolders = (project: Project, projects: ReadonlyArray<Project>) =>
  projects.filter(
    (folder) =>
      folder.kind === "folder" &&
      environmentOf(folder) === environmentOf(project) &&
      project.folderIds.includes(folder.id),
  )

import { Effect } from "effect"
import { ownToolName } from "../../shared/toolNames.ts"
import { type ApprovalRequest, toolArgument } from "../../shared/agent.ts"
import { type Project, type Thread, worksIn } from "../../shared/domain.ts"
import { Projects } from "./Projects.ts"

export const CREATE_PROJECT_TOOL = "create_project"

const FOLDER_TOOLS: ReadonlySet<string> = new Set([CREATE_PROJECT_TOOL])

export const foldersOutsideReach = (caller: Pick<Thread, "projectId">, folderIds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const all = yield* Projects.use(({ list }) => list)
    const own = all.find(({ id }) => id === caller.projectId)
    return all.filter(
      (project): project is Project =>
        project.kind === "folder" && folderIds.includes(project.id) && (own === undefined || !worksIn(own, project.id)),
    )
  })

export const asksUserAboutFolders = (caller: Pick<Thread, "projectId">, request: ApprovalRequest) => {
  const tool = request.sessionScope?.tool
  const folders = toolArgument(request.input, "folders")
  if (tool === undefined || !Array.isArray(folders)) return Effect.succeed(false)
  const name = ownToolName(tool)
  if (name === tool || !FOLDER_TOOLS.has(name)) return Effect.succeed(false)
  return Effect.map(foldersOutsideReach(caller, folders), (outside) => outside.length > 0)
}

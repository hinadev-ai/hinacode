import { Effect } from "effect"
import { ownToolName } from "../../shared/toolNames.ts"
import { type ApprovalRequest, toolArgument } from "../../shared/agent.ts"
import { type Thread, worksIn } from "../../shared/domain.ts"
import { Projects } from "./Projects.ts"

export const CREATE_PROJECT_TOOL = "create_project"

export const ADD_PROJECT_FOLDERS_TOOL = "add_project_folders"

const FOLDER_TOOLS: ReadonlySet<string> = new Set([CREATE_PROJECT_TOOL, ADD_PROJECT_FOLDERS_TOOL])

interface FolderLink {
  readonly folderIds: ReadonlyArray<string>
  readonly targetId?: string | undefined
}

export const foldersToApprove = (caller: Pick<Thread, "projectId">, { folderIds, targetId }: FolderLink) =>
  Effect.gen(function* () {
    const all = yield* Projects.use(({ list }) => list)
    const own = all.find(({ id }) => id === caller.projectId)
    const linked = all.find(({ id }) => id === targetId)?.folderIds ?? []
    return all.filter(
      ({ id, kind }) =>
        kind === "folder" && folderIds.includes(id) && !linked.includes(id) && (own === undefined || !worksIn(own, id)),
    )
  })

export const asksUserAboutFolders = (caller: Pick<Thread, "projectId">, request: ApprovalRequest) => {
  const tool = request.sessionScope?.tool
  const folderIds = toolArgument(request.input, "folders")
  if (tool === undefined || !Array.isArray(folderIds)) return Effect.succeed(false)
  const name = ownToolName(tool)
  if (name === tool || !FOLDER_TOOLS.has(name)) return Effect.succeed(false)
  const projectId = toolArgument(request.input, "projectId")
  const target = typeof projectId === "string" ? projectId : caller.projectId
  const targetId = name === ADD_PROJECT_FOLDERS_TOOL ? target : undefined
  return Effect.map(foldersToApprove(caller, { folderIds, targetId }), (asked) => asked.length > 0)
}

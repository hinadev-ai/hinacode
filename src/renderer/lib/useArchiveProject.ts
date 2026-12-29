import { useAtomSet } from "@effect/atom-react"
import { useNavigate, useParams } from "@tanstack/react-router"
import { toast } from "sonner"
import type { Project } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"
import { isStartedByBot, selectOpenableThread, useThreads } from "../stores/threads.ts"
import { errorMessage } from "./errorMessage.ts"
import { updateProjectAtom } from "./rpc.ts"

export function useArchiveProject() {
  const updateProject = useAtomSet(updateProjectAtom, { mode: "promise" })
  const navigate = useNavigate()
  const { threadId } = useParams({ strict: false })

  const restore = async (project: Project) => {
    try {
      await updateProject({ id: project.id, archived: false })
    } catch (cause) {
      toast.error(m.bot_restore_failed({ message: errorMessage(cause) }))
    }
  }

  const archive = async (project: Project) => {
    try {
      await updateProject({ id: project.id, archived: true })
    } catch (cause) {
      toast.error(m.bot_archive_failed({ message: errorMessage(cause) }))
      return false
    }
    const state = useThreads.getState()
    const open = threadId === undefined ? undefined : selectOpenableThread(threadId)(state)
    if (open && (open.projectId === project.id || isStartedByBot(state, new Set([project.id]), open)))
      await navigate({ to: "/" })
    toast(m.bot_archive_done({ project: project.name }), {
      action: { label: m.common_undo(), onClick: () => void restore(project) },
    })
    return true
  }

  return { archive, restore }
}

import { AsyncResult } from "effect/reactivity"
import { flushSync } from "react-dom"
import { openThread, selectProjectPanel, useProjectPanels } from "../stores/projectPanels.ts"
import { useThreads } from "../stores/threads.ts"
import { useThreadWindows } from "../stores/threadWindows.ts"
import { selectSidePanelShown, useUi } from "../stores/ui.ts"
import { useWorkspaceTabs } from "../stores/workspaceTabs.ts"
import { threadFitsBeside, useThreadFitsBeside } from "./panelLayout.ts"
import { registry } from "./registry.ts"
import { callPromise, projectsAtom } from "./rpc.ts"
import { windowRole } from "./windowEntry.ts"

export const openBeside = (threadId: string): boolean => {
  const { hostId, openThread: open } = useProjectPanels.getState()
  if (hostId === null || hostId === threadId || windowRole.kind !== "main" || !threadFitsBeside()) return false
  const alreadyOpen = selectProjectPanel(hostId)(useProjectPanels.getState()).threadId === threadId
  open(hostId, threadId)
  useUi.getState().showView(hostId, "bot")
  if (alreadyOpen) useUi.getState().requestComposerFocus()
  return true
}

export const openToSide = (threadId: string): boolean => {
  if (useProjectPanels.getState().hostId !== null) return openBeside(threadId)
  useWorkspaceTabs.getState().openSplit(threadId)
  return true
}

export const shownBeside = (hostId: string): string | null =>
  windowRole.kind === "main" && threadFitsBeside() && selectSidePanelShown(useUi.getState())
    ? selectProjectPanel(hostId)(useProjectPanels.getState()).threadId
    : null

export const openInSplit = (threadId: string) => {
  if (useThreadWindows.getState().threadIds.has(threadId)) return void callPromise("windows.openThread", { threadId })
  flushSync(() => useWorkspaceTabs.getState().openSplit(threadId))
  useUi.getState().focusThread(threadId)
}

export const toggleBeside = (hostId: string): boolean => {
  const panels = useProjectPanels.getState()
  const { threadId } = selectProjectPanel(hostId)(panels)
  if (threadId === null) return false
  if (shownBeside(hostId) === null) openBeside(threadId)
  else panels.closeThread(hostId)
  return true
}

const isProjectConversation = (threadId: string) => {
  const { byId, drafts } = useThreads.getState()
  const projectId = (byId[threadId] ?? drafts[threadId])?.projectId
  return AsyncResult.getOrElse(registry.get(projectsAtom), () => []).some(
    (project) => project.id === projectId && project.kind === "bot",
  )
}

export const splitWith = (primaryId: string, sideId: string) => {
  const workspace = useWorkspaceTabs.getState()
  if (!isProjectConversation(primaryId)) return workspace.openSplit(sideId)
  workspace.closeSplit()
  useProjectPanels.getState().change(primaryId, (panel) => openThread(panel, sideId))
  useUi.getState().showView(primaryId, "bot")
}

export const useThreadBeside = (hostId: string): string | null => {
  const threadId = useProjectPanels((state) => selectProjectPanel(hostId)(state).threadId)
  const fits = useThreadFitsBeside()
  return fits && windowRole.kind === "main" ? threadId : null
}

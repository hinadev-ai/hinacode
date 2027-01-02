import { useNavigate } from "@tanstack/react-router"
import { use } from "react"
import { useProjectPanels } from "../stores/projectPanels.ts"
import { useUi } from "../stores/ui.ts"
import { threadFitsBeside } from "./panelLayout.ts"
import { PaneThread } from "./paneThread.ts"
import { windowRole } from "./windowEntry.ts"

export function useOpenSubagent(threadId: string) {
  const navigate = useNavigate()
  const inPane = use(PaneThread) === threadId
  return (callId: string | undefined) => {
    const { hostId, floating, closeFloating } = useProjectPanels.getState()
    const fits = floating === null || (hostId !== threadId && windowRole.kind === "main" && threadFitsBeside())
    if (inPane && fits) return showInPane(threadId, callId)
    if (floating !== null) useUi.getState().setSidePanelOverlayOpen(false)
    closeFloating({ returnFocus: false })
    void navigate({
      to: "/thread/$threadId",
      params: { threadId },
      search: callId === undefined ? {} : { agent: callId },
    })
  }
}

const showInPane = (threadId: string, callId: string | undefined) => {
  const { hostId, openThread, showAgent } = useProjectPanels.getState()
  if (hostId === null) return
  openThread(hostId, threadId)
  showAgent(callId ?? null)
  useUi.getState().showView(hostId, "bot")
}

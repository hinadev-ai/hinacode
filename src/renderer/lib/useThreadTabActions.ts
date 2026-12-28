import { useNavigate } from "@tanstack/react-router"
import type { MouseEvent } from "react"
import { navigateToTab, threadTab, useWorkspaceTabs } from "../stores/workspaceTabs.ts"

export const useThreadTabActions = (threadId: string) => {
  const navigate = useNavigate()
  return {
    onClick(event: MouseEvent<HTMLAnchorElement>) {
      if (!event.metaKey && !event.ctrlKey) return
      event.preventDefault()
      const tab = threadTab(threadId)
      useWorkspaceTabs.getState().open(tab)
      navigateToTab(navigate, tab)
    },
    onAuxClick(event: MouseEvent<HTMLAnchorElement>) {
      if (event.button !== 1) return
      event.preventDefault()
      useWorkspaceTabs.getState().open(threadTab(threadId), "background")
    },
  }
}

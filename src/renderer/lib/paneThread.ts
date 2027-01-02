import { useParams } from "@tanstack/react-router"
import { createContext, use } from "react"
import { useProjectPanels } from "../stores/projectPanels.ts"

export const InSplitPane = createContext(false)

export const InFloatingPanel = createContext(false)

export const useIsReachable = () => {
  const inFloatingPanel = use(InFloatingPanel)
  return useProjectPanels((state) => (state.floating !== null) === inFloatingPanel)
}

export const PaneThread = createContext<string | null>(null)

export function useShownThreadId(): string | undefined {
  const { threadId } = useParams({ strict: false })
  return use(PaneThread) ?? threadId
}

import { useParams } from "@tanstack/react-router"
import { createContext, use } from "react"

export const InSplitPane = createContext(false)

export const InFloatingPanel = createContext(false)

export const PaneThread = createContext<string | null>(null)

export function useShownThreadId(): string | undefined {
  const { threadId } = useParams({ strict: false })
  return use(PaneThread) ?? threadId
}

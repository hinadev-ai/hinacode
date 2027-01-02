import { isThreadBusy } from "../../shared/domain.ts"
import { needsChoice } from "../../shared/outbox.ts"
import { useDrafts } from "../stores/drafts.ts"
import { outbox, useOutbox } from "../stores/outbox.ts"
import { activeThreadId, useProjectPanels } from "../stores/projectPanels.ts"
import { useSending } from "../stores/sending.ts"
import { selectThread, useThreads } from "../stores/threads.ts"
import { useThreadWindows } from "../stores/threadWindows.ts"
import { useUi } from "../stores/ui.ts"
import { useWorkspaceTabs } from "../stores/workspaceTabs.ts"
import { callPromise } from "./rpc.ts"

export const stopThread = (threadId: string) =>
  Promise.all([outbox.hold(threadId), callPromise("threads.interrupt", { threadId })])

const canStop = (threadId: string) => {
  if (useThreadWindows.getState().threadIds.has(threadId)) return false
  if (useDrafts.getState().placing[threadId] !== undefined) return false
  const thread = useThreads.getState().byId[threadId]
  return (
    (thread !== undefined && isThreadBusy(thread.status)) ||
    useSending.getState().threadIds.has(threadId) ||
    useOutbox.getState().messages.some((message) => message.threadId === threadId && !needsChoice(message))
  )
}

export const threadsToStop = (routeThreadId: string | null): ReadonlyArray<string> => {
  const panels = useProjectPanels.getState()
  const { hostId } = panels
  const active = activeThreadId(panels)
  const activeExists = active !== null && selectThread(active)(useThreads.getState()) !== undefined
  if (activeExists) return [active].filter(canStop)
  if (routeThreadId === null) return []
  const { splitThreadId } = useWorkspaceTabs.getState()
  const split = hostId === null && !useUi.getState().sidePanelExpanded ? splitThreadId : null
  return [...new Set([routeThreadId, ...(split === null ? [] : [split])])].filter(canStop)
}

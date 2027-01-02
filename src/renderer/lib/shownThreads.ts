import { useEffect } from "react"
import { flushSync } from "react-dom"
import { useProjectPanels } from "../stores/projectPanels.ts"
import { useThreads } from "../stores/threads.ts"
import { useUi } from "../stores/ui.ts"
import { openBeside } from "./openBeside.ts"
import { getPanelLayout } from "./panelLayout.ts"
import { callPromise } from "./rpc.ts"
import { hasWindowStatus } from "./threadWindow.ts"
import { windowRole } from "./windowEntry.ts"

const STORAGE_KEY = "hinacode.shownThreads"

interface ShownThreads {
  readonly page: string | null
  readonly beside: string | null
  readonly floating: string | null
  readonly pageHasComposer: boolean
}

const NONE: ShownThreads = { page: null, beside: null, floating: null, pageHasComposer: false }
let shown = NONE

export const setShownThreads = (next: ShownThreads) => {
  shown = next
  localStorage.setItem(STORAGE_KEY, JSON.stringify([next.page, next.beside, next.floating].filter((id) => id !== null)))
}

export const clearShownThreads = () => setShownThreads(NONE)

export function useShownThreads({ page, beside, floating, pageHasComposer }: ShownThreads) {
  useEffect(() => {
    if (windowRole.kind !== "main") return
    setShownThreads({ page, beside, floating, pageHasComposer })
    window.addEventListener("pagehide", clearShownThreads)
    return () => {
      window.removeEventListener("pagehide", clearShownThreads)
      clearShownThreads()
    }
  }, [page, beside, floating, pageHasComposer])
}

const isCovered = () => {
  const { sidePanelOverlayOpen, sidebarOverlayOpen } = useUi.getState()
  const layout = getPanelLayout()
  return (layout !== "wide" && sidePanelOverlayOpen) || (layout === "compact" && sidebarOverlayOpen)
}

const dialogHasFocus = () =>
  document.activeElement?.closest('[data-base-ui-portal]:has([role="dialog"], [role="alertdialog"])') != null

export const revealFloatingThread = (threadId: string): boolean => {
  const { floating, floatingThreadShown, showFloatingThread } = useProjectPanels.getState()
  if (floating?.threadId !== threadId || floatingThreadShown) return false
  flushSync(() => showFloatingThread(true))
  return true
}

export const focusShownThread = (threadId: string): boolean => {
  const { hostId, focusPane, floating, closeFloating } = useProjectPanels.getState()
  if (floating?.threadId === threadId) {
    revealFloatingThread(threadId)
    useUi.getState().focusThread(threadId)
    return true
  }
  if (floating !== null) closeFloating({ returnFocus: false })
  const onPage = threadId === shown.page && shown.pageHasComposer
  if ((!onPage && threadId !== shown.beside) || isCovered()) return false
  if (floating === null && dialogHasFocus()) return true
  if (hostId !== null && threadId !== hostId) return openBeside(threadId)
  focusPane(null)
  useUi.getState().focusThread(threadId)
  return true
}

const mainWindowShows = (threadId: string) => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]")
    return Array.isArray(stored) && stored.includes(threadId)
  } catch {
    return false
  }
}

export const leaveThreadWindow = (threadId: string) => {
  const thread = useThreads.getState().byId[threadId]
  const popsOut = thread !== undefined && hasWindowStatus(thread) && !mainWindowShows(threadId)
  return callPromise(popsOut ? "windows.openThread" : "threads.reveal", { threadId })
}

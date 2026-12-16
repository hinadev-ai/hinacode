import { getRouteApi } from "@tanstack/react-router"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { useEffect, useRef } from "react"
import { FloatingTinyVm } from "../components/FloatingTinyVm.tsx"
import { ThreadOpenWith } from "../components/OpenWith.tsx"
import { TerminalDrawer, TerminalToggle } from "../components/TerminalDrawer.tsx"
import { PanelToggle, ThreadSidePanel } from "../components/ThreadSidePanel.tsx"
import { ActionsMenu, ThreadOverview } from "../components/ThreadOverview.tsx"
import { ThreadView } from "../components/ThreadView.tsx"
import { ThreadInOtherWindow, ThreadWindowButton } from "../components/ThreadWindowControls.tsx"
import { Dialog, DialogPortal, DialogTitle } from "../components/ui/dialog.tsx"
import { CONTENT_MIN_WIDTH, usePanelLayout } from "../lib/panelLayout.ts"
import { m } from "../paraglide/messages.js"
import { selectOpenableThread, useThreads } from "../stores/threads.ts"
import { useSidePanelExpanded, useUi } from "../stores/ui.ts"
import { useThreadWindows } from "../stores/threadWindows.ts"
import { useUnseen } from "../stores/unseen.ts"
import { inBrowser } from "../lib/runtime.ts"
import { windowRole } from "../lib/windowEntry.ts"
import { detectPlatform } from "@tanstack/react-hotkeys"

const route = getRouteApi("/thread/$threadId")

const besideTrafficLights = windowRole.kind === "thread" && detectPlatform() === "mac" && !inBrowser()

function useMarkSeen(threadId: string) {
  useEffect(() => {
    const markSeen = () => useUnseen.getState().clear(threadId)
    markSeen()
    window.addEventListener("focus", markSeen)
    return () => window.removeEventListener("focus", markSeen)
  }, [threadId])
}

function useVisit(threadId: string) {
  useEffect(() => useUi.getState().visitThread(threadId), [threadId])
}

export function ThreadRoute() {
  const { threadId } = route.useParams()
  const { agent } = route.useSearch()
  const thread = useThreads(selectOpenableThread(threadId))
  const togglePanel = useUi((state) => state.toggleSidePanel)
  const overlayOpen = useUi((state) => state.sidePanelOverlayOpen)
  const dockedOpen = useUi((state) => state.sidePanelOpen)
  const setOverlayOpen = useUi((state) => state.setSidePanelOverlayOpen)
  const docked = usePanelLayout() === "wide"
  const expanded = useSidePanelExpanded()
  const toggleRef = useRef<HTMLButtonElement>(null)
  const inOtherWindow = useThreadWindows((state) => state.threadIds.has(threadId))
  useMarkSeen(threadId)
  useVisit(threadId)

  if (inOtherWindow) return <ThreadInOtherWindow threadId={threadId} />
  if (!thread) {
    return <p className="m-auto text-sm text-muted-foreground">{m.thread_not_found()}</p>
  }
  return (
    <div className="flex min-h-0 flex-1">
      <div
        hidden={expanded}
        data-workspace-pane="content"
        style={{ minWidth: CONTENT_MIN_WIDTH }}
        className="flex flex-1 flex-col"
      >
        <ThreadView
          key={thread.id}
          thread={thread}
          agent={agent}
          headerClassName={besideTrafficLights ? "ps-22" : undefined}
          overlay={
            <>
              {agent === undefined && <ThreadOverview thread={thread} />}
              <FloatingTinyVm threadId={thread.id} />
            </>
          }
          actions={
            <>
              <ThreadOpenWith thread={thread} />
              <ActionsMenu thread={thread} />
              <ThreadWindowButton thread={thread} />
              <TerminalToggle threadId={thread.id} />
              {!docked && <PanelToggle buttonRef={toggleRef} expanded={overlayOpen} onToggle={togglePanel} />}
              {docked && !dockedOpen && <PanelToggle expanded={false} onToggle={togglePanel} className="-me-1" />}
            </>
          }
        />
        <TerminalDrawer threadId={thread.id} />
      </div>
      {docked && <ThreadSidePanel key={thread.id} thread={thread} />}
      {!docked && (
        <Dialog open={overlayOpen} onOpenChange={setOverlayOpen}>
          <DialogPortal>
            <DialogPrimitive.Backdrop className="fixed inset-x-0 top-titlebar bottom-0 z-50 bg-background/60 transition-opacity duration-200 ease-out data-ending-style:opacity-0 data-ending-style:duration-150 data-starting-style:opacity-0" />
            <DialogPrimitive.Popup
              finalFocus={toggleRef}
              className="fixed top-titlebar right-0 bottom-0 z-50 flex w-[calc(24rem+2.75rem)] max-w-full flex-col overflow-hidden border-l border-border bg-background transition-transform duration-200 ease-drawer outline-none data-ending-style:translate-x-full data-ending-style:duration-150 data-starting-style:translate-x-full motion-reduce:transition-opacity motion-reduce:data-ending-style:translate-x-0 motion-reduce:data-ending-style:opacity-0 motion-reduce:data-starting-style:translate-x-0 motion-reduce:data-starting-style:opacity-0"
            >
              <DialogTitle className="sr-only">{m.panel_label()}</DialogTitle>
              <ThreadSidePanel key={thread.id} thread={thread} compact />
            </DialogPrimitive.Popup>
          </DialogPortal>
        </Dialog>
      )}
    </div>
  )
}

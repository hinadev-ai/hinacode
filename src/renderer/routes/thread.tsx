import { getRouteApi, useNavigate } from "@tanstack/react-router"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { type KeyboardEvent, type PointerEvent, useEffect, useEffectEvent, useRef, useState } from "react"
import { useBotName } from "../lib/useIsChat.ts"
import { FloatingArtifactPanel } from "../components/FloatingArtifactPanel.tsx"
import { FloatingTinyVm } from "../components/FloatingTinyVm.tsx"
import { MissingThread } from "../components/OutboxBar.tsx"
import { ThreadOpenWith } from "../components/OpenWith.tsx"
import { SplitThreadPane } from "../components/SplitThreadPane.tsx"
import { TerminalDrawer, TerminalToggle } from "../components/TerminalDrawer.tsx"
import { PanelToggle } from "../components/sidePanel/PanelControls.tsx"
import { ThreadSidePanel } from "../components/ThreadSidePanel.tsx"
import { ActionsMenu, RunsMenu, ThreadOverview } from "../components/ThreadOverview.tsx"
import { ThreadView } from "../components/ThreadView.tsx"
import { ThreadInOtherWindow, ThreadWindowButton } from "../components/ThreadWindowControls.tsx"
import { Dialog, DialogPortal, DialogTitle } from "../components/ui/dialog.tsx"
import { CONTENT_MIN_WIDTH, usePanelLayout } from "../lib/panelLayout.ts"
import { useShownThreads } from "../lib/shownThreads.ts"
import { useMarkSeen } from "../lib/useMarkSeen.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { selectOpenableThread, useThreads } from "../stores/threads.ts"
import { useSidePanelExpanded, useUi } from "../stores/ui.ts"
import { useThreadWindows } from "../stores/threadWindows.ts"
import { useProjectPanels } from "../stores/projectPanels.ts"
import { inBrowser } from "../lib/runtime.ts"
import { windowRole } from "../lib/windowEntry.ts"
import { detectPlatform } from "@tanstack/react-hotkeys"
import { useWorkspaceTabs } from "../stores/workspaceTabs.ts"

const route = getRouteApi("/thread/$threadId")

const besideTrafficLights = windowRole.kind === "thread" && detectPlatform() === "mac" && !inBrowser()

function useVisit(threadId: string, isProject: boolean) {
  const navigate = useNavigate()
  const openPage = useEffectEvent((id: string) => {
    useUi.getState().setSidePanelOverlayOpen(false)
    void navigate({ to: "/thread/$threadId", params: { threadId: id } })
  })
  useEffect(() => useUi.getState().visitThread(threadId), [threadId])
  useEffect(
    () => (isProject ? useProjectPanels.getState().visit(threadId, (id) => openPage(id)) : undefined),
    [threadId, isProject],
  )
}

const focusConversation = () => useProjectPanels.getState().focusPane(null)

export function ThreadRoute() {
  const { threadId } = route.useParams()
  const { agent } = route.useSearch()
  const thread = useThreads(selectOpenableThread(threadId))
  const projectName = useBotName(thread?.projectId)
  const bot = projectName !== null
  const splitThreadId = useWorkspaceTabs((state) => state.splitThreadId)
  const splitThread = useThreads(splitThreadId !== null ? selectOpenableThread(splitThreadId) : () => undefined)
  const splitRatio = useUi((state) => state.splitRatio)
  const setSplitRatio = useUi((state) => state.setSplitRatio)
  const togglePanel = useUi((state) => state.toggleSidePanel)
  const overlayOpen = useUi((state) => state.sidePanelOverlayOpen)
  const dockedOpen = useUi((state) => state.sidePanelOpen)
  const setOverlayOpen = useUi((state) => state.setSidePanelOverlayOpen)
  const docked = usePanelLayout() === "wide"
  const expanded = useSidePanelExpanded()
  const toggleRef = useRef<HTMLButtonElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const returnFocusToToggle = () => {
    const focused = document.activeElement
    return (focused === document.body || overlayRef.current?.contains(focused)) && toggleRef.current
  }
  const inOtherWindow = useThreadWindows((state) => state.threadIds.has(threadId))
  const splitInOtherWindow = useThreadWindows((state) => splitThreadId !== null && state.threadIds.has(splitThreadId))
  const panelThreadId = useProjectPanels((state) => state.composerThreadId)
  const floatingThreadId = useProjectPanels((state) => state.floating?.threadId ?? null)
  const splitContainerRef = useRef<HTMLDivElement>(null)
  const [draggingSplit, setDraggingSplit] = useState(false)
  useMarkSeen(threadId)
  useVisit(threadId, bot)
  const splitActive =
    !bot && !expanded && splitThread !== undefined && splitThread.id !== threadId && !splitInOtherWindow
  const besideId = bot ? panelThreadId : splitActive ? splitThread.id : null
  const onScreen = thread !== undefined && !inOtherWindow
  useShownThreads({
    page: onScreen ? threadId : null,
    beside: onScreen ? besideId : null,
    floating: onScreen ? floatingThreadId : null,
    pageHasComposer: agent === undefined && !expanded,
  })

  if (inOtherWindow) return <ThreadInOtherWindow threadId={threadId} />
  if (!thread) return <MissingThread threadId={threadId} />

  const ratioForClientX = (clientX: number): number | null => {
    const rect = splitContainerRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return null
    return ((clientX - rect.left) / rect.width) * 100
  }

  const onDividerPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setDraggingSplit(true)
    const ratio = ratioForClientX(event.clientX)
    if (ratio !== null) setSplitRatio(ratio, false)
  }

  const onDividerPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const ratio = ratioForClientX(event.clientX)
    if (ratio !== null) setSplitRatio(ratio, false)
  }

  const onDividerPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    event.currentTarget.releasePointerCapture(event.pointerId)
    setDraggingSplit(false)
    const ratio = ratioForClientX(event.clientX)
    if (ratio !== null) setSplitRatio(ratio, true)
  }

  const onDividerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault()
      setSplitRatio(splitRatio - 5, true)
    } else if (event.key === "ArrowRight") {
      event.preventDefault()
      setSplitRatio(splitRatio + 5, true)
    } else if (event.key === "Home") {
      event.preventDefault()
      setSplitRatio(30, true)
    } else if (event.key === "End") {
      event.preventDefault()
      setSplitRatio(70, true)
    }
  }

  return (
    <div className="flex min-h-0 flex-1">
      <div
        ref={splitContainerRef}
        hidden={expanded}
        data-workspace-pane="content"
        style={{ minWidth: splitActive ? `calc(2 * ${CONTENT_MIN_WIDTH} + 0.375rem)` : CONTENT_MIN_WIDTH }}
        className="flex min-h-0 flex-1"
      >
        <div
          {...(bot && {
            role: "region",
            "aria-label": projectName,
            onFocusCapture: focusConversation,
            onPointerDownCapture: focusConversation,
          })}
          style={{ flexBasis: splitActive ? `${splitRatio}%` : undefined, minWidth: CONTENT_MIN_WIDTH }}
          className={cn("flex min-h-0 min-w-0 flex-col", splitActive ? "shrink grow-0" : "flex-1")}
        >
          <ThreadView
            thread={thread}
            agent={agent}
            headerClassName={besideTrafficLights ? "ps-22" : undefined}
            overlay={
              <>
                {!bot && agent === undefined && !splitActive && <ThreadOverview thread={thread} />}
                <FloatingTinyVm threadId={thread.id} />
              </>
            }
            actions={
              <>
                {!bot && (
                  <>
                    <ThreadOpenWith thread={thread} />
                    <RunsMenu thread={thread} />
                    <ActionsMenu thread={thread} />
                  </>
                )}
                <ThreadWindowButton thread={thread} />
                <TerminalToggle threadId={thread.id} />
                {!docked && <PanelToggle buttonRef={toggleRef} expanded={overlayOpen} onToggle={togglePanel} />}
                {docked && !dockedOpen && <PanelToggle expanded={false} onToggle={togglePanel} className="-me-1" />}
              </>
            }
          />
          <TerminalDrawer threadId={thread.id} />
        </div>
        {splitActive && (
          <>
            <button
              type="button"
              aria-label={m.workspace_tab_split_label()}
              onPointerDown={onDividerPointerDown}
              onPointerMove={onDividerPointerMove}
              onPointerUp={onDividerPointerUp}
              onPointerCancel={onDividerPointerUp}
              onDoubleClick={() => setSplitRatio(50, true)}
              onKeyDown={onDividerKeyDown}
              className={cn(
                "group relative m-0 flex h-auto w-1.5 shrink-0 cursor-col-resize touch-none items-center justify-center border-0 bg-border/50 p-0 transition-colors duration-150 select-none hover:bg-working/40 focus-visible:bg-working/50 focus-visible:outline-none motion-reduce:transition-none",
                draggingSplit && "bg-working/40",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "h-8 w-0.5 rounded-full bg-muted-foreground/30 transition-colors duration-150 group-hover:bg-working motion-reduce:transition-none",
                  draggingSplit && "bg-working",
                )}
              />
            </button>
            <SplitThreadPane
              threadId={splitThread.id}
              primaryThreadId={thread.id}
              style={{ flexBasis: `${100 - splitRatio}%`, minWidth: CONTENT_MIN_WIDTH }}
              className="shrink grow-0"
            />
          </>
        )}
      </div>
      {bot && <FloatingArtifactPanel hostId={threadId} />}
      {docked && <ThreadSidePanel thread={thread} />}
      {!docked && (
        <Dialog open={overlayOpen} onOpenChange={setOverlayOpen}>
          <DialogPortal>
            <DialogPrimitive.Backdrop className="fixed inset-x-0 top-titlebar bottom-0 z-50 bg-background/60 transition-opacity duration-200 ease-out data-ending-style:opacity-0 data-ending-style:duration-150 data-starting-style:opacity-0" />
            <DialogPrimitive.Popup
              ref={overlayRef}
              finalFocus={returnFocusToToggle}
              className="fixed top-titlebar right-0 bottom-0 z-50 flex w-[calc(24rem+2.75rem)] max-w-full flex-col overflow-hidden border-l border-border bg-background transition-transform duration-200 ease-drawer outline-none data-ending-style:translate-x-full data-ending-style:duration-150 data-starting-style:translate-x-full motion-reduce:transition-opacity motion-reduce:data-ending-style:translate-x-0 motion-reduce:data-ending-style:opacity-0 motion-reduce:data-starting-style:translate-x-0 motion-reduce:data-starting-style:opacity-0"
            >
              <DialogTitle className="sr-only">{m.panel_label()}</DialogTitle>
              <ThreadSidePanel thread={thread} compact />
            </DialogPrimitive.Popup>
          </DialogPortal>
        </Dialog>
      )}
    </div>
  )
}

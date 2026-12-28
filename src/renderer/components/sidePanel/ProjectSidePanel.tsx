import { cn } from "cn"
import { Activity, createElement, Suspense, useRef } from "react"
import type { Project, Thread } from "../../../shared/domain.ts"
import { useThreadBeside } from "../../lib/openBeside.ts"
import { usePanelLayout } from "../../lib/panelLayout.ts"
import { SIDE_PANEL_BOUNDS, THREAD_PANEL_BOUNDS } from "../../lib/panelSize.ts"
import { threadTitle } from "../../lib/threadTitle.ts"
import { m } from "../../paraglide/messages.js"
import { selectProjectPanel, useProjectPanels } from "../../stores/projectPanels.ts"
import { selectOpenableThread, useThreads } from "../../stores/threads.ts"
import { useSidePanelExpanded, useUi } from "../../stores/ui.ts"
import { WorkspaceSash } from "../WorkspaceSash.tsx"
import { BotView } from "./BotView.tsx"
import { PanelControls, returnFocusToComposer, useViewFocus } from "./PanelControls.tsx"
import { ProjectPanelTabs } from "./ProjectPanelTabs.tsx"
import { ProjectThreadPane } from "./ProjectThreadPane.tsx"
import { useThreadViews, viewById } from "./views.ts"

const returnFocusToConversation = (panel: HTMLElement | null) => {
  const returnFocus = returnFocusToComposer(panel)
  return () => {
    useProjectPanels.getState().focusPane(null)
    returnFocus()
  }
}

interface ProjectSidePanelProps {
  readonly thread: Thread
  readonly project: Project
  readonly compact?: boolean
}

export function ProjectSidePanel({ thread, project, compact = false }: ProjectSidePanelProps) {
  const docked = usePanelLayout() === "wide"
  const open = useUi((state) => (docked ? state.sidePanelOpen : state.sidePanelOverlayOpen))
  if (!compact && !open) return null
  return <OpenPanel thread={thread} project={project} compact={compact} />
}

function OpenPanel({ thread: host, project, compact }: Required<ProjectSidePanelProps>) {
  const panel = useProjectPanels(selectProjectPanel(host.id))
  const besideId = useThreadBeside(host.id)
  const openThreadId = compact ? null : besideId
  const openThread = useThreads((state) =>
    openThreadId === null ? undefined : selectOpenableThread(openThreadId)(state),
  )
  const views = useThreadViews(host)
  const threadViews = useThreadViews(openThread)
  const view = viewById(
    views,
    useUi((state) => state.sidePanelViews[host.id] ?? "bot"),
  )
  const expanded = useSidePanelExpanded() && !compact
  const paneWidth = useUi((state) => state.threadPanelWidth)
  const listWidth = useUi((state) => state.sidePanelWidth)
  const contentRef = useRef<HTMLElement>(null)
  const beside = openThreadId !== null
  const fills = compact || expanded
  const paneShown = beside && view.id === "bot"
  const threadView = threadViews.find((each) => each.id === panel.threadView) ?? null
  const shownView = paneShown && threadView !== null ? threadView : view
  useViewFocus(shownView.id, contentRef)
  const openTitle = openThread === undefined ? m.panel_tab_bot() : threadTitle(openThread, undefined)
  const panelId = `side-panel-${host.id}`
  const width = beside ? paneWidth : listWidth
  const half = beside && width === null
  const focusPane = () => useProjectPanels.getState().focusPane(paneShown ? openThreadId : null)
  const tracksFocus = { onFocusCapture: focusPane, onPointerDownCapture: focusPane }

  return (
    <aside
      ref={returnFocusToConversation}
      aria-label={m.panel_label()}
      data-side-panel
      className={cn(
        "relative z-10 flex min-h-0 min-w-0 bg-background",
        compact ? "w-full flex-1" : "border-s border-border",
        (expanded || half) && "flex-1",
      )}
    >
      <div
        data-workspace-pane={fills ? undefined : beside ? "thread-panel" : "side-panel"}
        style={
          fills
            ? undefined
            : { width: width ?? undefined, minWidth: beside ? THREAD_PANEL_BOUNDS.min : SIDE_PANEL_BOUNDS.min }
        }
        className={cn("relative flex min-h-0 min-w-0 flex-col", fills || half ? "flex-1" : "w-96")}
      >
        {!fills && (
          <WorkspaceSash
            key={beside ? "thread-panel" : "side-panel"}
            label={m.panel_resize()}
            pane={beside ? "thread-panel" : "side-panel"}
            edge="left"
            onReset={() =>
              beside ? useUi.getState().setThreadPanelWidth(null) : useUi.getState().setSidePanelWidth(null)
            }
          />
        )}
        <div
          {...tracksFocus}
          className="@container/strip flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-2 window-drag"
        >
          <ProjectPanelTabs
            hostId={host.id}
            projectId={project.id}
            projectName={project.name}
            panel={panel}
            views={views}
            shownView={view.id}
            openThread={openThread ?? null}
            openThreadTitle={openTitle}
            threadViews={threadViews}
            panelId={panelId}
          />
          <PanelControls compact={compact} expanded={expanded} />
        </div>
        <section
          {...tracksFocus}
          ref={contentRef}
          id={panelId}
          role="tabpanel"
          tabIndex={-1}
          aria-label={shownView.title()}
          className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
        >
          <Activity mode={view.id === "bot" && !paneShown ? "visible" : "hidden"}>
            <BotView thread={host} />
          </Activity>
          {paneShown && (
            <ProjectThreadPane
              key={openThreadId}
              hostId={host.id}
              threadId={openThreadId}
              thread={openThread}
              title={openTitle}
              view={threadView}
            />
          )}
          {view.id !== "bot" && (
            <>
              {view.header && (
                <div className="flex h-10 shrink-0 items-center gap-2 px-2">
                  {createElement(view.header, { key: host.id, thread: host })}
                </div>
              )}
              <Suspense>{createElement(view.component, { key: host.id, thread: host })}</Suspense>
            </>
          )}
        </section>
      </div>
    </aside>
  )
}

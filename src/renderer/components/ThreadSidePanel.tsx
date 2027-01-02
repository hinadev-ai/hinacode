import { useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { createElement, Suspense, useRef } from "react"
import type { Thread } from "../../shared/domain.ts"
import { usePanelLayout } from "../lib/panelLayout.ts"
import { projectsAtom } from "../lib/rpc.ts"
import { SIDE_PANEL_BOUNDS } from "../lib/panelSize.ts"
import { m } from "../paraglide/messages.js"
import { selectSidePanelView, useSidePanelExpanded, useUi } from "../stores/ui.ts"
import { WorkspaceSash } from "./WorkspaceSash.tsx"
import { ActivityBar } from "./sidePanel/ActivityBar.tsx"
import { PanelControls, returnFocusToComposer, useViewFocus } from "./sidePanel/PanelControls.tsx"
import { ProjectSidePanel } from "./sidePanel/ProjectSidePanel.tsx"
import { type SidePanelView, useThreadViews, viewById } from "./sidePanel/views.ts"

interface ThreadSidePanelProps {
  readonly thread: Thread
  readonly compact?: boolean
}

export function ThreadSidePanel({ thread, compact = false }: ThreadSidePanelProps) {
  const project = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => []).find(
    (candidate) => candidate.id === thread.projectId,
  )
  return project?.kind === "bot" ? (
    <ProjectSidePanel thread={thread} project={project} compact={compact} />
  ) : (
    <FolderSidePanel thread={thread} compact={compact} />
  )
}

function FolderSidePanel({ thread, compact }: Required<ThreadSidePanelProps>) {
  const docked = usePanelLayout() === "wide"
  const open = useUi((state) => (docked ? state.sidePanelOpen : state.sidePanelOverlayOpen))
  const views = useThreadViews(thread)
  const view = viewById(views, useUi(selectSidePanelView(thread.id)))
  const expanded = useSidePanelExpanded() && !compact
  const shown = compact || open
  const panelId = `side-panel-${thread.id}`

  return (
    <aside
      aria-label={m.panel_label()}
      data-side-panel
      className={cn(
        "relative z-10 flex min-h-0 min-w-0 bg-background",
        compact ? "w-full flex-1" : "border-l border-border",
        expanded && "flex-1",
      )}
    >
      {shown && <ViewContent thread={thread} view={view} panelId={panelId} compact={compact} expanded={expanded} />}
      <ActivityBar threadId={thread.id} views={views} selected={shown ? view.id : null} panelId={panelId} />
    </aside>
  )
}

interface ViewContentProps {
  readonly thread: Thread
  readonly view: SidePanelView
  readonly panelId: string
  readonly compact: boolean
  readonly expanded: boolean
}

function ViewContent({ thread, view, panelId, compact, expanded }: ViewContentProps) {
  const viewId = view.id
  const content = createElement(view.component, { key: thread.id, thread })
  const header = view.header && createElement(view.header, { key: thread.id, thread })
  const width = useUi((state) => state.sidePanelWidth)
  const setWidth = useUi((state) => state.setSidePanelWidth)
  const fills = compact || expanded
  const ref = useRef<HTMLElement | null>(null)
  const setRef = (node: HTMLElement | null) => {
    ref.current = node
    return returnFocusToComposer(node)
  }

  useViewFocus(viewId, ref)

  return (
    <section
      ref={setRef}
      id={panelId}
      role="tabpanel"
      tabIndex={-1}
      aria-label={view.title()}
      data-workspace-pane={fills ? undefined : "side-panel"}
      style={fills ? undefined : { width: width ?? undefined, minWidth: SIDE_PANEL_BOUNDS.min }}
      className={cn("relative flex min-h-0 min-w-0 flex-col outline-none", fills ? "flex-1" : "w-96")}
    >
      {!fills && (
        <WorkspaceSash label={m.panel_resize()} pane="side-panel" edge="left" onReset={() => setWidth(null)} />
      )}
      <header
        className={cn(
          "flex h-12 shrink-0 items-center justify-between gap-2 pr-2 window-drag",
          header ? "pl-2" : "pl-4",
        )}
      >
        {header ?? <h2 className="truncate text-sm font-medium">{view.title()}</h2>}
        <PanelControls compact={compact} expanded={expanded} />
      </header>
      <Suspense>{content}</Suspense>
    </section>
  )
}

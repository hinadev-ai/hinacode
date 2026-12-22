import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { useAtomValue } from "@effect/atom-react"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { createElement, type RefObject, Suspense, useEffect, useRef } from "react"
import type { Thread } from "../../shared/domain.ts"
import { useKeymap } from "../keybindings/useKeybindings.ts"
import { usePanelLayout } from "../lib/panelLayout.ts"
import { projectsAtom } from "../lib/rpc.ts"
import { SIDE_PANEL_BOUNDS } from "../lib/panelSize.ts"
import { m } from "../paraglide/messages.js"
import { selectSidePanelView, useSidePanelExpanded, useUi } from "../stores/ui.ts"
import { WorkspaceSash } from "./WorkspaceSash.tsx"
import { useThreadEnvironment } from "../lib/environments.ts"
import { ActivityBar } from "./sidePanel/ActivityBar.tsx"
import { type SidePanelView, useSidePanelViews, viewById } from "./sidePanel/views.ts"
import { ChordKeys } from "./ChordKeys.tsx"
import { Button } from "./ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"
import { FullscreenExitIcon, FullscreenIcon, SidebarFillIcon } from "@hinacode/icons"

const returnFocusToComposer = (panel: HTMLElement | null) => () => {
  if (panel?.contains(document.activeElement)) useUi.getState().requestComposerFocus()
}

export function ThreadSidePanel({ thread, compact = false }: { thread: Thread; compact?: boolean }) {
  const docked = usePanelLayout() === "wide"
  const open = useUi((state) => (docked ? state.sidePanelOpen : state.sidePanelOverlayOpen))
  const project = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => []).find(
    (candidate) => candidate.id === thread.projectId,
  )
  const views = useSidePanelViews(useThreadEnvironment(thread.id)).filter(
    (view) => view.visible === undefined || (project !== undefined && view.visible(project)),
  )
  const bot = project?.kind === "bot"
  const view = viewById(
    views,
    useUi((state) => (bot ? (state.sidePanelViews[thread.id] ?? "bot") : selectSidePanelView(thread.id)(state))),
  )
  const expanded = useSidePanelExpanded() && !compact
  const shown = compact || open
  const panelId = `side-panel-${thread.id}`

  return (
    <aside
      hidden={bot && !shown}
      aria-label={m.panel_label()}
      data-side-panel
      className={cn(
        "relative z-10 flex min-h-0 min-w-0 bg-background",
        compact ? "w-full flex-1" : "border-l border-border",
        expanded && "flex-1",
        bot && "bg-sidebar-tint",
      )}
    >
      {shown && <ViewContent thread={thread} view={view} panelId={panelId} compact={compact} expanded={expanded} />}
      {!bot && <ActivityBar threadId={thread.id} views={views} selected={shown ? view.id : null} panelId={panelId} />}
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
  const toggleSidePanel = useUi((state) => state.toggleSidePanel)
  const toggleExpanded = useUi((state) => state.toggleSidePanelExpanded)
  const fills = compact || expanded
  const ref = useRef<HTMLElement | null>(null)
  const setRef = (node: HTMLElement | null) => {
    ref.current = node
    return returnFocusToComposer(node)
  }

  const focusRequest = useUi((state) => state.viewFocusRequest)
  useEffect(() => {
    if (focusRequest === null || focusRequest !== viewId || viewId === "files" || viewId === "sidechat") return
    useUi.getState().clearViewFocusRequest()
    ref.current?.focus()
  }, [focusRequest, viewId])

  return (
    <section
      ref={setRef}
      id={panelId}
      role={viewId === "bot" ? "region" : "tabpanel"}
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
        <div className="flex shrink-0 items-center">
          {!compact && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={expanded ? m.panel_restore() : m.panel_expand()}
              title={expanded ? m.panel_restore() : m.panel_expand()}
              aria-pressed={expanded}
              onClick={toggleExpanded}
            >
              {expanded ? <FullscreenExitIcon aria-hidden /> : <FullscreenIcon aria-hidden />}
            </Button>
          )}
          <PanelToggle expanded onToggle={toggleSidePanel} closeDialog={compact} />
        </div>
      </header>
      <Suspense>{content}</Suspense>
    </section>
  )
}

export function PanelToggle({
  expanded,
  onToggle,
  buttonRef,
  closeDialog = false,
  className,
}: {
  expanded: boolean
  onToggle: () => void
  buttonRef?: RefObject<HTMLButtonElement | null>
  closeDialog?: boolean
  className?: string
}) {
  const chord = useKeymap()["sidePanel.toggle"]
  const label = expanded ? m.panel_hide() : m.panel_show()
  const button = (
    <Button
      ref={buttonRef}
      variant="ghost"
      size="icon-sm"
      className={className}
      aria-label={label}
      aria-expanded={expanded}
      onClick={closeDialog ? undefined : onToggle}
    >
      <SidebarFillIcon aria-hidden className="-scale-x-100" />
    </Button>
  )
  const trigger = closeDialog ? <DialogPrimitive.Close render={button} /> : button
  return (
    <Tooltip>
      <TooltipTrigger render={trigger} />
      <TooltipContent side="bottom">
        {label}
        {chord && <ChordKeys chord={chord} />}
      </TooltipContent>
    </Tooltip>
  )
}

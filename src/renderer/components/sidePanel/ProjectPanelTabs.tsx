import { CloseIcon, PlusIcon } from "@hinacode/icons"
import { cn } from "cn"
import { createElement, type KeyboardEvent, useEffect, useRef } from "react"
import { flushSync } from "react-dom"
import type { Thread } from "../../../shared/domain.ts"
import { shownBeside } from "../../lib/openBeside.ts"
import { useProjectThreads } from "../../lib/projectThreads.ts"
import { m } from "../../paraglide/messages.js"
import {
  closeThreadView,
  closeView,
  fixedProjectViews,
  type ProjectPanel,
  showThreadView,
  useProjectPanels,
} from "../../stores/projectPanels.ts"
import { type SidePanelViewId, useUi } from "../../stores/ui.ts"
import { Button } from "../ui/button.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx"
import { focusSidePanel } from "./surfaces.ts"
import type { SidePanelView } from "./views.ts"
import { ViewStatus } from "./ViewStatus.tsx"

export interface PanelTab {
  readonly key: string
  readonly view: SidePanelView
  readonly thread: Thread | null
}

export const projectTabKey = (view: SidePanelViewId) => `project-${view}`
export const threadTabKey = (view: SidePanelViewId) => `thread-${view}`
export const panelTabId = (hostId: string, key: string) => `project-panel-tab-${encodeURIComponent(hostId)}-${key}`

const focusShownThread = (hostId: string) => {
  const shown = useUi.getState().sidePanelViews[hostId] ?? "bot"
  useProjectPanels.getState().focusPane(shown === "bot" ? shownBeside(hostId) : null)
}

const selectTab = (hostId: string, tab: PanelTab, selected: boolean) => {
  const panels = useProjectPanels.getState()
  if (tab.thread !== null) panels.change(hostId, (panel) => showThreadView(panel, tab.view.id))
  else if (tab.view.id === "bot") {
    if (!selected) panels.change(hostId, (panel) => showThreadView(panel, null))
    else if (shownBeside(hostId) !== null) panels.closeThread(hostId)
  }
  useUi.getState().showView(hostId, tab.thread === null ? tab.view.id : "bot")
  focusShownThread(hostId)
}

const closeTab = (hostId: string, tab: PanelTab, selected: boolean) => {
  useProjectPanels
    .getState()
    .change(hostId, (panel) => (tab.thread === null ? closeView : closeThreadView)(panel, tab.view.id))
  if (selected) useUi.getState().showView(hostId, "bot")
  focusShownThread(hostId)
}

interface ProjectPanelTabsProps {
  readonly hostId: string
  readonly projectId: string
  readonly projectName: string
  readonly panel: ProjectPanel
  readonly views: ReadonlyArray<SidePanelView>
  readonly shownView: SidePanelViewId
  readonly openThread: Thread | null
  readonly openThreadTitle: string
  readonly threadViews: ReadonlyArray<SidePanelView>
  readonly panelId: string
}

export function ProjectPanelTabs({
  hostId,
  projectId,
  projectName,
  panel,
  views,
  shownView,
  openThread,
  openThreadTitle,
  threadViews,
  panelId,
}: ProjectPanelTabsProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const needsYou = useProjectThreads(projectId)("needsYou").length
  const isOpen = (view: SidePanelView) =>
    fixedProjectViews.includes(view.id) || panel.views.includes(view.id) || view.id === shownView
  const tabs: ReadonlyArray<PanelTab> = [
    ...views.filter(isOpen).map((view) => ({ key: projectTabKey(view.id), view, thread: null })),
    ...threadViews
      .filter((view) => panel.threadViews.includes(view.id))
      .map((view) => ({ key: threadTabKey(view.id), view, thread: openThread })),
  ]
  const selectedKey =
    shownView === "bot" && openThread !== null && panel.threadView !== null
      ? threadTabKey(panel.threadView)
      : projectTabKey(shownView)

  const focusTab = (key: string | undefined) => {
    if (key !== undefined) document.getElementById(panelTabId(hostId, key))?.focus()
  }

  const close = (tab: PanelTab) => {
    if (!isClosable(tab)) return
    const refocus = listRef.current?.contains(document.activeElement) ?? false
    flushSync(() => closeTab(hostId, tab, tab.key === selectedKey))
    if (refocus) focusTab(projectTabKey("bot"))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const index = tabs.findIndex((tab) => document.activeElement?.id === panelTabId(hostId, tab.key))
    const current = tabs[index]
    if (current === undefined) return
    if (event.key === "Delete") close(current)
    else if (event.key === "ArrowRight") focusTab(tabs[(index + 1) % tabs.length]?.key)
    else if (event.key === "ArrowLeft") focusTab(tabs.at(index - 1)?.key)
    else if (event.key === "Home") focusTab(tabs[0]?.key)
    else if (event.key === "End") focusTab(tabs.at(-1)?.key)
    else return
    event.preventDefault()
  }

  const openFromMenu = (tab: PanelTab) => {
    flushSync(() => selectTab(hostId, tab, false))
    focusSidePanel()
  }

  const closedViews = views.filter((view) => !isOpen(view))
  const closedThreadViews = threadViews.filter((view) => !panel.threadViews.includes(view.id))

  return (
    <div className="flex min-w-0 flex-1 items-center gap-0.5">
      {/* oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- in the WAI-ARIA tabs pattern the tabs take focus, not the list. */}
      <div
        ref={listRef}
        role="tablist"
        aria-label={m.project_panel_tabs()}
        onKeyDown={onKeyDown}
        className="flex min-w-0 scrollbar-none items-center gap-0.5 overflow-x-auto"
      >
        {tabs.map((tab) => (
          <Tab
            key={tab.key}
            hostId={hostId}
            tab={tab}
            title={tab.thread === null ? null : openThreadTitle}
            selected={tab.key === selectedKey}
            crowded={tabs.length > fixedProjectViews.length}
            needsYou={tab.key === projectTabKey("bot") ? needsYou : 0}
            panelId={panelId}
            onClose={() => close(tab)}
          />
        ))}
      </div>
      {closedViews.length + closedThreadViews.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                className="shrink-0"
                aria-label={m.project_panel_open_tab()}
                title={m.project_panel_open_tab()}
              />
            }
          >
            <PlusIcon aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56" finalFocus={false}>
            {openThread !== null && closedThreadViews.length > 0 && (
              <DropdownMenuGroup>
                <DropdownMenuLabel className="truncate" title={openThreadTitle}>
                  {openThreadTitle}
                </DropdownMenuLabel>
                {closedThreadViews.map((view) => (
                  <DropdownMenuItem
                    key={view.id}
                    onClick={() => openFromMenu({ key: threadTabKey(view.id), view, thread: openThread })}
                  >
                    {createElement(view.icon, { "aria-hidden": true })}
                    <span className="flex-1">{view.title()}</span>
                    <ViewStatus view={view} threadId={openThread.id} id={`${panelId}-menu-${threadTabKey(view.id)}`} />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            )}
            {openThread !== null && closedThreadViews.length > 0 && closedViews.length > 0 && <DropdownMenuSeparator />}
            {closedViews.length > 0 && (
              <DropdownMenuGroup>
                <DropdownMenuLabel className="truncate" title={projectName}>
                  {projectName}
                </DropdownMenuLabel>
                {closedViews.map((view) => (
                  <DropdownMenuItem
                    key={view.id}
                    onClick={() => openFromMenu({ key: projectTabKey(view.id), view, thread: null })}
                  >
                    {createElement(view.icon, { "aria-hidden": true })}
                    <span className="flex-1">{view.title()}</span>
                    <ViewStatus view={view} threadId={hostId} id={`${panelId}-menu-${projectTabKey(view.id)}`} />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}

const isClosable = (tab: PanelTab) => tab.thread !== null || !fixedProjectViews.includes(tab.view.id)

interface TabProps {
  readonly hostId: string
  readonly tab: PanelTab
  readonly title: string | null
  readonly selected: boolean
  readonly crowded: boolean
  readonly needsYou: number
  readonly panelId: string
  readonly onClose: () => void
}

function Tab({ hostId, tab, title, selected, crowded, needsYou, panelId, onClose }: TabProps) {
  const ref = useRef<HTMLButtonElement>(null)
  const id = panelTabId(hostId, tab.key)
  const label = tab.view.title()
  const name = title === null ? label : m.project_panel_thread_tab({ view: label, title })
  const closable = isClosable(tab)

  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [selected])

  return (
    <div
      className={cn(
        "group relative flex h-7 items-center rounded-md text-muted-foreground hover:bg-muted/60 hover:text-foreground",
        needsYou > 0 || tab.view.badge ? "min-w-12" : "min-w-7.5",
        title !== null && "max-w-52 min-w-32 shrink-100",
        selected && "bg-muted text-foreground hover:bg-muted",
        title === null && (selected || crowded) && "shrink-0",
      )}
    >
      <button
        ref={ref}
        type="button"
        role="tab"
        id={id}
        aria-label={name}
        aria-selected={selected}
        aria-controls={selected ? panelId : undefined}
        aria-describedby={`${id}-needs-you ${id}-badge ${id}-dot`}
        aria-keyshortcuts={closable ? "Delete" : undefined}
        tabIndex={selected ? 0 : -1}
        title={name}
        onClick={() => selectTab(hostId, tab, selected)}
        onAuxClick={(event) => {
          if (event.button === 1) onClose()
        }}
        className={cn(
          "flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md ps-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          closable ? "pe-7" : "pe-2",
        )}
      >
        {createElement(tab.view.icon, { "aria-hidden": true, className: "size-3.5 shrink-0" })}
        <span
          className={cn(
            title === null ? "min-w-0 truncate" : "shrink-0",
            !selected && !closable && (crowded ? "@max-[32rem]/strip:hidden" : "@max-[23rem]/strip:hidden"),
          )}
        >
          {label}
        </span>
        {title !== null && <span className="min-w-0 truncate text-muted-foreground">{title}</span>}
        <ViewStatus view={tab.view} threadId={tab.thread?.id ?? hostId} id={id} />
        {needsYou > 0 && (
          <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-attention px-1 text-2xs font-medium text-background tabular-nums">
            <span aria-hidden>{needsYou}</span>
            <span id={`${id}-needs-you`} className="sr-only">
              {m.bot_bar_needs_you({ count: needsYou })}
            </span>
          </span>
        )}
      </button>
      {closable && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          aria-label={m.viewer_close_tab({ name })}
          title={m.viewer_close_tab({ name })}
          onClick={onClose}
          className={cn(
            "absolute end-1 flex size-5 items-center justify-center rounded text-muted-foreground after:absolute after:-inset-1 hover:bg-background hover:text-foreground",
            !selected && "invisible group-hover:visible [@media(hover:none)]:visible",
          )}
        >
          <CloseIcon aria-hidden className="size-3.5" />
        </button>
      )}
    </div>
  )
}

export const closeShownTab = (hostId: string): boolean => {
  const panels = useProjectPanels.getState()
  if (panels.hostId !== hostId) return false
  const shown = useUi.getState().sidePanelViews[hostId] ?? "bot"
  const { threadId, threadView } = panels.panels[hostId] ?? { threadId: null, threadView: null }
  if (shown !== "bot") {
    if (fixedProjectViews.includes(shown)) return false
    panels.change(hostId, (panel) => closeView(panel, shown))
    useUi.getState().showView(hostId, "bot")
    focusShownThread(hostId)
    return true
  }
  if (threadId === null || shownBeside(hostId) === null) return false
  if (threadView !== null) panels.change(hostId, (panel) => closeThreadView(panel, threadView))
  else panels.closeThread(hostId)
  return true
}

import { cn } from "cn"
import { createElement, type KeyboardEvent, useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import type { Thread } from "../../../shared/domain.ts"
import { keepSelectedTabInView } from "../../lib/keepSelectedTabInView.ts"
import { usePanelLayout } from "../../lib/panelLayout.ts"
import { m } from "../../paraglide/messages.js"
import { useExplorer } from "../../stores/explorer.ts"
import { adjacent, type PanelSurface, selectThreadTabs, usePanelTabs } from "../../stores/panelTabs.ts"
import { usePullRequestMeta } from "../../stores/pullRequestViews.ts"
import { type SidePanelViewId, useUi } from "../../stores/ui.ts"
import { checksIndicator, StatusIcon } from "../pullRequest/indicators.tsx"
import { Button } from "../ui/button.tsx"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../ui/context-menu.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx"
import {
  focusSidePanel,
  requestClose,
  selectSurface,
  surfaceDetail,
  surfaceDirty,
  surfaceHost,
  surfaceIcon,
  surfaceLabel,
  surfaceMissing,
  surfacePanelId,
  surfaceTabId,
  surfaceTitle,
} from "./surfaces.ts"
import { ChevronDownIcon, CloseIcon } from "@hinacode/icons"

interface PanelTabStripProps {
  readonly thread: Thread
  readonly host: SidePanelViewId
}

const reopenClosed = (threadId: string) => {
  const surface = usePanelTabs.getState().reopen(threadId)
  if (surface !== null) useUi.getState().showView(threadId, surfaceHost(surface))
}

const openMenu = (tab: HTMLElement) => {
  const { left, bottom } = tab.getBoundingClientRect()
  tab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: left, clientY: bottom }))
}

const surfaceIdAt = (target: EventTarget) =>
  target instanceof Element ? target.closest<HTMLElement>("[data-surface-id]")?.dataset["surfaceId"] : undefined

const keep = (threadId: string, surface: PanelSurface) => usePanelTabs.getState().keep(threadId, surface.id)

const collidingLabels = (tabs: ReadonlyArray<PanelSurface>) => {
  const counts = new Map<string, number>()
  for (const surface of tabs) counts.set(surfaceLabel(surface), (counts.get(surfaceLabel(surface)) ?? 0) + 1)
  return new Set([...counts].filter(([, count]) => count > 1).map(([label]) => label))
}

export function PanelTabStrip({ thread, host }: PanelTabStripProps) {
  const compact = usePanelLayout() === "compact"
  const { tabs } = usePanelTabs(selectThreadTabs(thread.id))
  if (tabs.length === 0) return null
  return compact ? <TabMenu threadId={thread.id} host={host} /> : <TabList threadId={thread.id} host={host} />
}

function TabList({ threadId, host }: { threadId: string; host: SidePanelViewId }) {
  const { tabs, selected, closed } = usePanelTabs(selectThreadTabs(threadId))
  const selectedId = selected[host]
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => keepSelectedTabInView(listRef.current), [])
  const colliding = collidingLabels(tabs)
  const menuSurface = tabs.find((surface) => surface.id === menuFor)
  const tabbableId = tabs.some((surface) => surface.id === selectedId) ? selectedId : tabs[0]?.id

  const focusTab = (id: string | undefined) => {
    if (id !== undefined) document.getElementById(surfaceTabId(threadId, id))?.focus()
  }

  const closeKeepingFocus = (ids: ReadonlyArray<string>, refocus: boolean) => {
    flushSync(() => requestClose(threadId, ids))
    const state = usePanelTabs.getState()
    if (!refocus || state.closeRequest !== null) return
    const next = selectThreadTabs(threadId)(state).selected[host]
    if (next === undefined) focusSidePanel()
    else focusTab(next)
  }

  const stripHasFocus = () => listRef.current?.contains(document.activeElement) ?? false

  const moveTo = (surface: PanelSurface | undefined) => {
    if (surface === undefined) return
    flushSync(() => selectSurface(threadId, surface))
    focusTab(surface.id)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const currentId = surfaceIdAt(event.target) ?? tabbableId
    const current = tabs.find((surface) => surface.id === currentId)
    if (current === undefined) return
    const moving = ["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)
    if (moving && (event.metaKey || event.ctrlKey || event.altKey)) return
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) openMenu(event.target as HTMLElement)
    else if (event.key === "Delete") closeKeepingFocus([current.id], true)
    else if (event.key === "Enter") keep(threadId, current)
    else if (event.key === "ArrowRight") moveTo(adjacent({ tabs, selected, closed }, current.id, 1))
    else if (event.key === "ArrowLeft") moveTo(adjacent({ tabs, selected, closed }, current.id, -1))
    else if (event.key === "Home") moveTo(tabs[0])
    else if (event.key === "End") moveTo(tabs.at(-1))
    else return
    event.preventDefault()
  }

  const idsAfter = (surface: PanelSurface) =>
    tabs.slice(tabs.findIndex((each) => each.id === surface.id) + 1).map((each) => each.id)

  return (
    <div className="flex h-8 shrink-0 items-center border-b border-border px-1">
      <ContextMenu>
        <ContextMenuTrigger
          onContextMenu={(event) => setMenuFor(surfaceIdAt(event.target) ?? null)}
          render={
            // oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- in the WAI-ARIA tabs pattern the tabs take focus, not the list.
            <div
              ref={listRef}
              role="tablist"
              aria-label={m.viewer_tabs()}
              onKeyDown={onKeyDown}
              className="flex min-w-0 flex-1 scrollbar-none items-center gap-0.5 overflow-x-auto"
            />
          }
        >
          {tabs.map((surface) => (
            <Tab
              key={surface.id}
              threadId={threadId}
              host={host}
              surface={surface}
              selected={surface.id === selectedId}
              tabbable={surface.id === tabbableId}
              showDetail={colliding.has(surfaceLabel(surface))}
              onClose={() => closeKeepingFocus([surface.id], stripHasFocus())}
            />
          ))}
        </ContextMenuTrigger>
        {menuSurface && (
          <ContextMenuContent>
            {menuSurface.mode === "preview" && (
              <DropdownMenuItem onClick={() => keep(threadId, menuSurface)}>{m.viewer_keep_open()}</DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => closeKeepingFocus([menuSurface.id], true)}>
              {m.viewer_tab_close()}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={tabs.length < 2}
              onClick={() =>
                closeKeepingFocus(
                  tabs.filter((surface) => surface.id !== menuSurface.id).map((surface) => surface.id),
                  true,
                )
              }
            >
              {m.viewer_close_others()}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={idsAfter(menuSurface).length === 0}
              onClick={() => closeKeepingFocus(idsAfter(menuSurface), true)}
            >
              {m.viewer_close_right()}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() =>
                closeKeepingFocus(
                  tabs.map((surface) => surface.id),
                  true,
                )
              }
            >
              {m.viewer_close_all()}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={closed.length === 0} onClick={() => reopenClosed(threadId)}>
              {m.viewer_reopen()}
            </DropdownMenuItem>
          </ContextMenuContent>
        )}
      </ContextMenu>
    </div>
  )
}

interface TabProps {
  readonly threadId: string
  readonly host: SidePanelViewId
  readonly surface: PanelSurface
  readonly selected: boolean
  readonly tabbable: boolean
  readonly showDetail: boolean
  readonly onClose: () => void
}

function Tab({ threadId, host, surface, selected, tabbable, showDetail, onClose }: TabProps) {
  const dirty = useExplorer(() => surfaceDirty(surface))
  const missing = useExplorer(() => surfaceMissing(surface))
  const prMeta = usePullRequestMeta(surface.kind === "pull-request" ? surface.url : "")
  const ref = useRef<HTMLButtonElement>(null)
  const label = surfaceLabel(surface)
  const preview = surface.mode === "preview"
  const id = surfaceTabId(threadId, surface.id)
  const status = [preview && m.viewer_tab_preview(), dirty && m.viewer_unsaved(), missing && m.viewer_tab_missing()]
    .filter(Boolean)
    .join(", ")
  const fullTitle = prMeta ? `${label} · ${prMeta.title}` : surfaceTitle(surface)

  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [selected])

  return (
    <div
      data-surface-id={surface.id}
      className={cn(
        "group relative flex h-7 max-w-56 min-w-0 shrink-0 items-center rounded-md text-muted-foreground hover:bg-muted/60 hover:text-foreground",
        selected && "bg-muted text-foreground hover:bg-muted",
      )}
    >
      <button
        ref={ref}
        type="button"
        role="tab"
        id={id}
        aria-selected={selected}
        aria-controls={surfaceHost(surface) === host ? surfacePanelId(threadId, host) : undefined}
        aria-describedby={status ? `${id}-status` : undefined}
        aria-keyshortcuts="Delete"
        tabIndex={tabbable ? 0 : -1}
        title={fullTitle}
        onClick={() => selectSurface(threadId, surface)}
        onDoubleClick={() => keep(threadId, surface)}
        onAuxClick={(event) => {
          if (event.button === 1) onClose()
        }}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md pr-7 pl-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {surface.kind === "pull-request" ? (
          <StatusIcon status={prMeta?.status} colored className="size-3.5 shrink-0" />
        ) : (
          createElement(surfaceIcon(surface), { "aria-hidden": true, className: "size-3.5 shrink-0" })
        )}
        <span
          className={cn(
            surface.kind === "pull-request" ? "shrink-0 font-mono" : "truncate",
            preview && "italic",
            missing && "text-muted-foreground line-through",
          )}
        >
          {label}
        </span>
        {surface.kind === "pull-request" && prMeta?.title && (
          <span aria-hidden className={cn("min-w-0 truncate text-muted-foreground", preview && "italic")}>
            {prMeta.title}
          </span>
        )}
        {surface.kind === "pull-request" &&
          (prMeta?.checks === "failing" || prMeta?.checks === "pending") &&
          createElement(checksIndicator[prMeta.checks].Icon, {
            "aria-hidden": true,
            className: cn("size-3 shrink-0", checksIndicator[prMeta.checks].className),
          })}
        {showDetail && (
          <span className="min-w-0 shrink-2 truncate text-muted-foreground">{surfaceDetail(surface)}</span>
        )}
        {status && (
          <span id={`${id}-status`} hidden>
            {status}
          </span>
        )}
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        aria-label={m.viewer_close_tab({ name: label })}
        title={m.viewer_close_tab({ name: label })}
        onClick={onClose}
        className={cn(
          "absolute right-1 flex size-5 items-center justify-center rounded text-muted-foreground after:absolute after:-inset-1 hover:bg-background hover:text-foreground",
          !selected && !dirty && "invisible group-hover:visible [@media(hover:none)]:visible",
        )}
      >
        {dirty && <span className="size-1.5 rounded-full bg-foreground group-hover:hidden" />}
        <CloseIcon aria-hidden className={cn("size-3.5", dirty && "hidden group-hover:block")} />
      </button>
    </div>
  )
}

function TabMenu({ threadId, host }: { threadId: string; host: SidePanelViewId }) {
  const { tabs, selected } = usePanelTabs(selectThreadTabs(threadId))
  const shown = tabs.find((surface) => surface.id === selected[host])
  const label = shown ? surfaceLabel(shown) : m.viewer_tabs()
  const colliding = collidingLabels(tabs)

  return (
    <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border px-1">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              id={shown && surfaceTabId(threadId, shown.id)}
              variant="ghost"
              size="xs"
              className="min-w-0 flex-1 justify-start"
              title={m.viewer_tabs()}
            />
          }
        >
          {shown && createElement(surfaceIcon(shown), { "aria-hidden": true })}
          <span className={cn("truncate", shown?.mode === "preview" && "italic")}>{label}</span>
          <ChevronDownIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-auto max-w-80 min-w-48">
          <DropdownMenuRadioGroup
            value={shown?.id ?? null}
            onValueChange={(id: string) => {
              const surface = tabs.find((each) => each.id === id)
              if (surface) selectSurface(threadId, surface)
            }}
          >
            {tabs.map((surface) => (
              <DropdownMenuRadioItem key={surface.id} value={surface.id} title={surfaceTitle(surface)} closeOnClick>
                {createElement(surfaceIcon(surface), { "aria-hidden": true })}
                <span className={cn("truncate", surface.mode === "preview" && "italic")}>{surfaceLabel(surface)}</span>
                {colliding.has(surfaceLabel(surface)) && (
                  <span className="min-w-0 shrink-2 truncate text-muted-foreground">{surfaceDetail(surface)}</span>
                )}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {shown && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={m.viewer_close_tab({ name: label })}
          title={m.viewer_close_tab({ name: label })}
          onClick={() => requestClose(threadId, [shown.id])}
        >
          <CloseIcon aria-hidden />
        </Button>
      )}
    </div>
  )
}

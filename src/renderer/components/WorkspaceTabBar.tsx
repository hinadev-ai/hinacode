import { PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom"
import { move } from "@dnd-kit/helpers"
import { DragDropProvider } from "@dnd-kit/react"
import { useSortable } from "@dnd-kit/react/sortable"
import { useAtomValue } from "@effect/atom-react"
import {
  BranchIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  HomeIcon,
  PinIcon,
  PlusIcon,
  StackIcon,
  UnpinIcon,
} from "@hinacode/icons"
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router"
import { Effect } from "effect"
import { AsyncResult, AtomRegistry } from "effect/reactivity"
import { type KeyboardEvent, type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { RiGitPullRequestLine, RiLayoutColumnFill, RiLayoutColumnLine } from "react-icons/ri"
import type { Project, PullRequestLink, Thread } from "../../shared/domain.ts"
import type { RowState } from "../../shared/threadStatus.ts"
import { keepSelectedTabInView } from "../lib/keepSelectedTabInView.ts"
import { scrollSidewaysOnWheel } from "../lib/scrollSidewaysOnWheel.ts"
import { projectName as projectLabel } from "../lib/projectName.ts"
import { registry } from "../lib/registry.ts"
import { rowDetail } from "../lib/rowDetail.ts"
import { threadTitle } from "../lib/threadTitle.ts"
import { projectsAtom, pullRequestAttentionAtom } from "../lib/rpc.ts"
import { useThreadEnvironment } from "../lib/environments.ts"
import { useModJumpActive } from "../lib/useModJump.ts"
import { useNow } from "../lib/useNow.ts"
import { cn } from "../lib/utils.ts"
import { observeVisibleAnimation } from "../lib/visibleAnimation.ts"
import { NEW_THREAD_PREFIX, usePalette } from "../palette/usePalette.ts"
import { useThreadFitsBeside } from "../lib/panelLayout.ts"
import { openToSide, splitWith, toggleBeside } from "../lib/openBeside.ts"
import { m } from "../paraglide/messages.js"
import { getLocale } from "../paraglide/runtime.js"
import { useActivity } from "../stores/activity.ts"
import { usePullRequests } from "../stores/pullRequests.ts"
import { selectProjectPanel, useProjectPanels } from "../stores/projectPanels.ts"
import { selectOpenableThread, useThreads } from "../stores/threads.ts"
import { selectSidePanelShown, useUi } from "../stores/ui.ts"
import { useWorktrees } from "../stores/worktrees.ts"
import {
  navigateToTab,
  tabForLocation,
  threadTabId,
  useWorkspaceTabs,
  type WorkspaceTab,
} from "../stores/workspaceTabs.ts"
import { BotMark } from "./ProjectMark.tsx"
import { ThreadProviderIcon, providerLabel } from "./ProviderIcon.tsx"
import { useThreadRowState } from "./SidebarThreadList.tsx"
import { Button } from "./ui/button.tsx"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "./ui/context-menu.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./ui/hover-card.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"

const noProjects: ReadonlyArray<Project> = []
const noLinks: ReadonlyArray<PullRequestLink> = []

const sensors = [
  PointerSensor.configure({
    activatorElements: (source) => [source.element],
    activationConstraints: (event) =>
      event.pointerType === "touch"
        ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
        : [new PointerActivationConstraints.Distance({ value: 5 })],
    preventActivation: (event) => event.target instanceof Element && event.target.closest("[data-tab-close]") !== null,
  }),
]

const workspaceTabElementId = (id: string) => `workspace-tab-${id}`

const tabIdAt = (target: EventTarget) =>
  target instanceof Element
    ? target.closest<HTMLElement>("[data-workspace-tab-id]")?.dataset["workspaceTabId"]
    : undefined

const openContextMenuAt = (target: HTMLElement) => {
  const { left, bottom } = target.getBoundingClientRect()
  target.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: left, clientY: bottom }),
  )
}

const focusTab = (id: string | undefined) => {
  if (id !== undefined) document.getElementById(workspaceTabElementId(id))?.focus()
}

const openNewWorkspaceTab = () =>
  Effect.runPromise(AtomRegistry.getResult(registry, projectsAtom).pipe(Effect.orElseSucceed(() => []))).then(
    (projects) => {
      if (projects.length > 0) usePalette.getState().show(NEW_THREAD_PREFIX)
      else useUi.getState().setAddProjectOpen(true)
    },
  )

const statusDotClass = (state: RowState): string | null => {
  switch (state) {
    case "running":
    case "background":
      return "animate-working-dot bg-working motion-reduce:animate-none"
    case "awaiting_approval":
    case "interrupted":
    case "limited":
    case "pr_conflicting":
    case "pr_checksFailing":
    case "pr_changesRequested":
      return "bg-attention"
    case "unseen_failed":
      return "bg-destructive"
    case "unseen_completed":
      return "bg-success"
    case "idle":
    case "draft":
    case "archived":
      return null
  }
}

function StatusDot({ state, className }: { readonly state: RowState; readonly className?: string }) {
  const dotClass = statusDotClass(state)
  if (dotClass === null) return null
  const animated = state === "running" || state === "background"
  return (
    <span
      ref={animated ? observeVisibleAnimation : undefined}
      aria-hidden
      className={cn("size-2 shrink-0 rounded-full", dotClass, className)}
    />
  )
}

const rowStateLabel = (state: RowState): string | null => {
  switch (state) {
    case "running":
      return m.thread_status_running()
    case "background":
      return m.thread_status_background()
    case "awaiting_approval":
      return m.thread_status_awaiting_approval()
    case "interrupted":
      return m.thread_status_interrupted()
    case "limited":
      return m.thread_status_limited()
    case "unseen_completed":
      return m.thread_status_unseen_completed()
    case "unseen_failed":
      return m.thread_status_unseen_failed()
    case "pr_conflicting":
      return m.thread_status_pr_conflicting()
    case "pr_checksFailing":
      return m.thread_status_pr_checks_failing()
    case "pr_changesRequested":
      return m.thread_status_pr_changes_requested()
    case "idle":
    case "draft":
    case "archived":
      return null
  }
}

const jumpKeyFor = (index: number, total: number): string | null => {
  if (index < 8) return String(index + 1)
  if (total >= 9 && index === total - 1) return "9"
  return null
}

const pickSplitCandidate = (
  tabs: ReadonlyArray<WorkspaceTab>,
  excludeThreadId: string | null,
  recentThreadIds: ReadonlyArray<string>,
): string | null => {
  const candidates = tabs
    .filter((tab): tab is Extract<WorkspaceTab, { kind: "thread" }> => tab.kind === "thread")
    .map((tab) => tab.threadId)
    .filter((id) => id !== excludeThreadId)
  if (candidates.length === 0) return null
  const candidateSet = new Set(candidates)
  const recent = recentThreadIds.find((id) => candidateSet.has(id))
  return recent ?? candidates[0] ?? null
}

function ThreadTabDot({ thread }: { readonly thread: Thread }) {
  return <StatusDot state={useThreadRowState(thread)} />
}

export function WorkspaceTabBar() {
  const router = useRouter()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const tabs = useWorkspaceTabs((state) => state.tabs)
  const closed = useWorkspaceTabs((state) => state.closed)
  const workspaceSplitId = useWorkspaceTabs((state) => state.splitThreadId)
  const hostId = useProjectPanels((state) => state.hostId)
  const besideId = useProjectPanels((state) => (hostId === null ? null : selectProjectPanel(hostId)(state).threadId))
  const fitsBeside = useThreadFitsBeside()
  const panelShown = useUi(selectSidePanelShown)
  const splitThreadId = hostId === null ? workspaceSplitId : fitsBeside && panelShown ? besideId : null
  const recentThreadIds = useUi((state) => state.recentThreadIds)
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => noProjects)
  const modJumpActive = useModJumpActive()
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const tab = tabForLocation(pathname)
    if (tab !== null) useWorkspaceTabs.getState().open(tab, "navigate")
  }, [pathname])

  const handleThreadRemoved = useEffectEvent((threadId: string) => {
    const currentId = tabForLocation(router.state.location.pathname)?.id
    const fallback = useWorkspaceTabs.getState().removeThread(threadId)
    if (currentId === threadTabId(threadId)) navigateToTab(navigate, fallback)
  })

  useEffect(
    () =>
      useThreads.subscribe((next, prev) => {
        const prevIds = Object.keys(prev.byId)
        if (prevIds.length > 1 && Object.keys(next.byId).length === 0) return
        for (const id of prevIds) {
          if (!(id in next.byId) && !(id in next.drafts)) handleThreadRemoved(id)
        }
      }),
    [],
  )

  if (tabs.length === 0) return null

  const locationTab = tabForLocation(pathname)
  const locationTabId = locationTab?.id ?? null
  const activeThreadId = locationTab?.kind === "thread" ? locationTab.threadId : null
  const selectedId = locationTabId !== null && tabs.some((tab) => tab.id === locationTabId) ? locationTabId : null
  const tabbableId = selectedId ?? tabs[0]?.id ?? null
  const menuTab = tabs.find((tab) => tab.id === menuFor)
  const menuIndex = menuTab ? tabs.findIndex((tab) => tab.id === menuTab.id) : -1
  const hasOtherClosable = menuTab !== undefined && tabs.some((tab) => tab.id !== menuTab.id && !tab.pinned)
  const hasRightClosable = menuIndex !== -1 && tabs.some((tab, index) => index > menuIndex && !tab.pinned)
  const hasAnyClosable = tabs.some((tab) => !tab.pinned)
  const splitCandidate = pickSplitCandidate(tabs, activeThreadId, recentThreadIds)
  const canOpenSplit =
    (hostId === null || fitsBeside) &&
    (activeThreadId !== null
      ? splitCandidate !== null || besideId !== null
      : tabs.filter((tab) => tab.kind === "thread").length >= 2)

  const activateAndNavigate = (tab: WorkspaceTab) => {
    useWorkspaceTabs.getState().activate(tab.id)
    navigateToTab(navigate, tab)
  }

  const reopenSpecific = (tab: WorkspaceTab) => {
    useWorkspaceTabs.getState().open(tab)
    navigateToTab(navigate, tab)
  }

  const openThreadToSide = (threadId: string) => {
    if (activeThreadId === null) {
      const other = pickSplitCandidate(tabs, threadId, recentThreadIds)
      if (other !== null) {
        splitWith(other, threadId)
        void navigate({ to: "/thread/$threadId", params: { threadId: other } })
        return
      }
      void navigate({ to: "/thread/$threadId", params: { threadId } })
      return
    }
    if (activeThreadId === threadId || openToSide(threadId)) return
    void navigate({ to: "/thread/$threadId", params: { threadId } })
  }

  const toggleSplit = () => {
    if (hostId !== null && toggleBeside(hostId)) return
    if (hostId === null && splitThreadId !== null) return useWorkspaceTabs.getState().closeSplit()
    if (activeThreadId !== null) {
      if (splitCandidate !== null) openToSide(splitCandidate)
      return
    }
    const threadTabs = tabs.filter((tab): tab is Extract<WorkspaceTab, { kind: "thread" }> => tab.kind === "thread")
    if (threadTabs.length >= 2) {
      splitWith(threadTabs[0]!.threadId, threadTabs[1]!.threadId)
      void navigate({ to: "/thread/$threadId", params: { threadId: threadTabs[0]!.threadId } })
    }
  }

  const closeSingle = (id: string, refocus: boolean) => {
    const wasSelected = id === selectedId
    const next = flushSync(() => useWorkspaceTabs.getState().close(id))
    if (wasSelected) navigateToTab(navigate, next)
    if (refocus) focusTab(next?.id ?? useWorkspaceTabs.getState().tabs[0]?.id)
  }

  const closeOthersFor = (id: string) => {
    const next = useWorkspaceTabs.getState().closeOthers(id)
    if (next !== null) navigateToTab(navigate, next)
  }

  const closeRightFor = (id: string) => {
    const next = useWorkspaceTabs.getState().closeToRight(id)
    if (selectedId !== null && !useWorkspaceTabs.getState().tabs.some((tab) => tab.id === selectedId)) {
      navigateToTab(navigate, next)
    }
  }

  const closeAllUnpinned = () => {
    const next = useWorkspaceTabs.getState().closeAll()
    if (selectedId !== null && !useWorkspaceTabs.getState().tabs.some((tab) => tab.id === selectedId)) {
      navigateToTab(navigate, next)
    }
  }

  const reopenClosed = () => {
    const reopened = useWorkspaceTabs.getState().reopen()
    if (reopened !== null) navigateToTab(navigate, reopened)
  }

  const moveFocusTo = (tab: WorkspaceTab | undefined) => {
    if (tab === undefined) return
    flushSync(() => activateAndNavigate(tab))
    focusTab(tab.id)
  }

  const onTabKeyDown = (tab: WorkspaceTab, event: KeyboardEvent<HTMLButtonElement>) => {
    const moving = ["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)
    if (moving && (event.metaKey || event.ctrlKey || event.altKey)) return
    const index = tabs.findIndex((candidate) => candidate.id === tab.id)
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      openContextMenuAt(event.currentTarget)
    } else if (event.key === "Delete") {
      closeSingle(tab.id, true)
    } else if (event.key === "ArrowRight") {
      moveFocusTo(tabs[(index + 1) % tabs.length])
    } else if (event.key === "ArrowLeft") {
      moveFocusTo(tabs.at(index - 1))
    } else if (event.key === "Home") {
      moveFocusTo(tabs[0])
    } else if (event.key === "End") {
      moveFocusTo(tabs.at(-1))
    } else {
      return
    }
    event.preventDefault()
  }

  const pinnedTabs = tabs.filter((tab) => tab.pinned)
  const unpinnedTabs = tabs.filter((tab) => !tab.pinned)

  return (
    <div className="relative isolate flex h-titlebar shrink-0 gap-1 bg-sidebar pr-1.5 select-none window-drag after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:z-10 after:h-px after:bg-border">
      <DragDropProvider
        sensors={sensors}
        onDragEnd={(event) => {
          if (event.canceled) return
          const sourceId = event.operation.source?.id
          if (sourceId === undefined) return
          const id = String(sourceId)
          const sourceTab = tabs.find((tab) => tab.id === id)
          if (sourceTab === undefined) return
          const partition = sourceTab.pinned ? pinnedTabs : unpinnedTabs
          const reordered = move([...partition], event)
          const targetIndex = reordered.findIndex((tab) => tab.id === id)
          const targetTab = partition[targetIndex]
          if (targetTab !== undefined && targetTab.id !== id) {
            useWorkspaceTabs.getState().reorder(id, targetTab.id)
          }
        }}
      >
        <ContextMenu>
          <ContextMenuTrigger
            onContextMenu={(event) => setMenuFor(tabIdAt(event.target) ?? null)}
            render={
              <div
                ref={(list) => {
                  listRef.current = list
                  const stopKeepingInView = keepSelectedTabInView(list)
                  const stopScrolling = scrollSidewaysOnWheel(list)
                  return () => {
                    stopKeepingInView?.()
                    stopScrolling?.()
                  }
                }}
                role="tablist"
                aria-label={m.workspace_tabs_label()}
                className="relative flex min-w-0 flex-1 scrollbar-none overflow-x-auto overflow-y-hidden"
              />
            }
          >
            {tabs.map((tab, tabIndex) => {
              const group = tab.pinned ? "pinned" : "unpinned"
              const partitionIndex = (tab.pinned ? pinnedTabs : unpinnedTabs).findIndex(
                (candidate) => candidate.id === tab.id,
              )
              return (
                <WorkspaceTabItem
                  key={tab.id}
                  tab={tab}
                  group={group}
                  index={partitionIndex}
                  jumpKey={jumpKeyFor(tabIndex, tabs.length)}
                  showJumpKey={modJumpActive}
                  selected={tab.id === selectedId}
                  isSplit={tab.kind === "thread" && splitThreadId === tab.threadId}
                  tabbable={tab.id === tabbableId}
                  projects={projects}
                  onSelect={() => activateAndNavigate(tab)}
                  onSplit={() => {
                    if (tab.kind === "thread") openThreadToSide(tab.threadId)
                  }}
                  onClose={() => closeSingle(tab.id, listRef.current?.contains(document.activeElement) ?? false)}
                  onKeyDown={(event) => onTabKeyDown(tab, event)}
                />
              )
            })}
          </ContextMenuTrigger>
          {menuTab && (
            <ContextMenuContent>
              {menuTab.kind === "thread" && (
                <>
                  <DropdownMenuItem
                    disabled={menuTab.threadId === activeThreadId}
                    onClick={() => openThreadToSide(menuTab.threadId)}
                  >
                    <RiLayoutColumnLine aria-hidden />
                    {m.workspace_tab_split()}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem onClick={() => useWorkspaceTabs.getState().togglePin(menuTab.id)}>
                {menuTab.pinned ? <UnpinIcon aria-hidden /> : <PinIcon aria-hidden />}
                {menuTab.pinned ? m.workspace_tab_unpin() : m.workspace_tab_pin()}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => closeSingle(menuTab.id, true)}>
                {m.workspace_tab_close()}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!hasOtherClosable} onClick={() => closeOthersFor(menuTab.id)}>
                {m.workspace_tab_close_others()}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!hasRightClosable} onClick={() => closeRightFor(menuTab.id)}>
                {m.workspace_tab_close_right()}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!hasAnyClosable} onClick={closeAllUnpinned}>
                {m.workspace_tab_close_all()}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={closed.length === 0} onClick={reopenClosed}>
                {m.workspace_tab_reopen()}
              </DropdownMenuItem>
            </ContextMenuContent>
          )}
        </ContextMenu>
      </DragDropProvider>
      <div className="flex shrink-0 items-center gap-0.5">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={splitThreadId !== null ? m.workspace_tab_split_close() : m.command_workspace_tab_split()}
                aria-pressed={splitThreadId !== null}
                disabled={splitThreadId === null && !canOpenSplit}
                onClick={toggleSplit}
                className={cn(
                  "shrink-0 transition-[color,background-color,scale] duration-150 ease-out active:scale-97 motion-reduce:transition-none",
                  splitThreadId !== null && "bg-accent text-foreground",
                )}
              />
            }
          >
            {splitThreadId !== null ? <RiLayoutColumnFill aria-hidden /> : <RiLayoutColumnLine aria-hidden />}
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {splitThreadId !== null ? m.workspace_tab_split_close() : m.command_workspace_tab_split()}
          </TooltipContent>
        </Tooltip>
        <AllTabsDropdown
          tabs={tabs}
          closed={closed}
          selectedId={selectedId}
          splitThreadId={splitThreadId}
          projects={projects}
          onSelect={activateAndNavigate}
          onReopen={reopenSpecific}
        />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.workspace_tab_new()}
                action={openNewWorkspaceTab}
                className="shrink-0 transition-[color,background-color,scale] duration-150 ease-out active:scale-97 motion-reduce:transition-none"
              />
            }
          >
            <PlusIcon aria-hidden />
          </TooltipTrigger>
          <TooltipContent side="bottom">{m.workspace_tab_new()}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}

interface AllTabsDropdownProps {
  readonly tabs: ReadonlyArray<WorkspaceTab>
  readonly closed: ReadonlyArray<WorkspaceTab>
  readonly selectedId: string | null
  readonly splitThreadId: string | null
  readonly projects: ReadonlyArray<Project>
  readonly onSelect: (tab: WorkspaceTab) => void
  readonly onReopen: (tab: WorkspaceTab) => void
}

function AllTabsDropdown({
  tabs,
  closed,
  selectedId,
  splitThreadId,
  projects,
  onSelect,
  onReopen,
}: AllTabsDropdownProps) {
  const recentClosed = closed.toReversed().slice(0, 8)
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.workspace_tab_all_tabs()}
                  className="shrink-0 transition-[color,background-color,scale] duration-150 ease-out active:scale-97 motion-reduce:transition-none"
                />
              }
            />
          }
        >
          <ChevronDownIcon aria-hidden />
        </TooltipTrigger>
        <TooltipContent side="bottom">{m.workspace_tab_all_tabs()}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-68">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{m.workspace_tab_all_tabs()}</DropdownMenuLabel>
          {tabs.map((tab) => (
            <TabMenuRow
              key={tab.id}
              tab={tab}
              projects={projects}
              selected={tab.id === selectedId}
              isSplit={tab.kind === "thread" && tab.threadId === splitThreadId}
              onClick={() => onSelect(tab)}
            />
          ))}
        </DropdownMenuGroup>
        {recentClosed.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>{m.workspace_tab_recently_closed()}</DropdownMenuLabel>
              {recentClosed.map((tab) => (
                <TabMenuRow
                  key={tab.id}
                  tab={tab}
                  projects={projects}
                  selected={false}
                  isSplit={false}
                  onClick={() => onReopen(tab)}
                />
              ))}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function TabMenuRow({
  tab,
  projects,
  selected,
  isSplit,
  onClick,
}: {
  readonly tab: WorkspaceTab
  readonly projects: ReadonlyArray<Project>
  readonly selected: boolean
  readonly isSplit: boolean
  readonly onClick: () => void
}) {
  const thread = useThreads(tab.kind === "thread" ? selectOpenableThread(tab.threadId) : () => undefined)
  const project = thread && projects.find((candidate) => candidate.id === thread.projectId)
  const label =
    tab.kind === "home"
      ? m.workspace_tab_home()
      : tab.kind === "pull-requests"
        ? m.workspace_tab_pull_requests()
        : tab.kind === "projects"
          ? m.bots_title()
          : threadTitle(thread, project)

  return (
    <DropdownMenuItem onClick={onClick} className="gap-2">
      <span className="flex size-4 shrink-0 items-center justify-center">
        {tab.kind === "home" ? (
          <HomeIcon aria-hidden className="size-3.5" />
        ) : tab.kind === "pull-requests" ? (
          <RiGitPullRequestLine aria-hidden className="size-3.5" />
        ) : tab.kind === "projects" ? (
          <StackIcon aria-hidden className="size-3.5" />
        ) : (
          thread && <ThreadTabDot thread={thread} />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium">
          <BotMark project={project} className="size-3.5 text-muted-foreground" />
          <span className="truncate">{label}</span>
        </span>
        {project && <span className="truncate text-2xs text-muted-foreground">{projectLabel(project)}</span>}
      </span>
      {isSplit && <RiLayoutColumnLine aria-hidden className="size-3.5 shrink-0 text-working" />}
      {selected && <CheckIcon aria-hidden className="size-3.5 shrink-0 text-foreground" />}
    </DropdownMenuItem>
  )
}

interface WorkspaceTabItemProps {
  readonly tab: WorkspaceTab
  readonly group: string
  readonly index: number
  readonly jumpKey: string | null
  readonly showJumpKey: boolean
  readonly selected: boolean
  readonly isSplit: boolean
  readonly tabbable: boolean
  readonly projects: ReadonlyArray<Project>
  readonly onSelect: () => void
  readonly onSplit: () => void
  readonly onClose: () => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
}

function WorkspaceTabItem(props: WorkspaceTabItemProps) {
  const thread = useThreads(props.tab.kind === "thread" ? selectOpenableThread(props.tab.threadId) : () => undefined)
  if (props.tab.kind === "thread" && thread !== undefined) {
    return <ThreadWorkspaceTabItem {...props} thread={thread} />
  }
  return <StaticWorkspaceTabItem {...props} />
}

function ThreadWorkspaceTabItem({ thread, ...props }: WorkspaceTabItemProps & { readonly thread: Thread }) {
  const rowState = useThreadRowState(thread)
  const project = props.projects.find((candidate) => candidate.id === thread.projectId)
  const label = threadTitle(thread, project)
  const projectName = project && projectLabel(project)
  const tooltip = projectName ? `${label} · ${projectName}` : label

  return (
    <TabShell
      {...props}
      label={label}
      tooltip={tooltip}
      leading={statusDotClass(rowState) === null ? null : <StatusDot state={rowState} />}
      mark={<BotMark project={project} className="size-3.5" />}
      hoverPreview={
        <ThreadTabHoverPreview
          label={label}
          thread={thread}
          rowState={rowState}
          project={project}
          projectName={projectName}
          onSplit={props.onSplit}
        />
      }
    />
  )
}

function StaticWorkspaceTabItem(props: WorkspaceTabItemProps) {
  const label =
    props.tab.kind === "home"
      ? m.workspace_tab_home()
      : props.tab.kind === "pull-requests"
        ? m.workspace_tab_pull_requests()
        : props.tab.kind === "projects"
          ? m.bots_title()
          : m.mobile_notify_untitled()

  const leading =
    props.tab.kind === "home" ? (
      <HomeIcon aria-hidden className="size-3.5 shrink-0" />
    ) : props.tab.kind === "pull-requests" ? (
      <RiGitPullRequestLine aria-hidden className="size-3.5 shrink-0" />
    ) : props.tab.kind === "projects" ? (
      <StackIcon aria-hidden className="size-3.5 shrink-0" />
    ) : null

  return <TabShell {...props} label={label} tooltip={label} leading={leading} />
}

function ThreadTabHoverPreview({
  label,
  thread,
  rowState,
  project,
  projectName,
  onSplit,
}: {
  readonly thread: Thread
  readonly label: string
  readonly rowState: RowState
  readonly project: Project | undefined
  readonly projectName: string | undefined
  readonly onSplit: () => void
}) {
  const environment = useThreadEnvironment(thread.id)
  const links = usePullRequests((state) => state.byThreadId[thread.id]) ?? noLinks
  const attention = useAtomValue(
    pullRequestAttentionAtom(
      environment,
      links.map((link) => link.url),
    ),
  )
  const line = useActivity((state) => state.byThreadId[thread.id])
  const worktree = useWorktrees((state) => (thread.worktreeId ? state.byId[thread.worktreeId] : undefined))
  const now = useNow()
  const detail = rowDetail({
    state: rowState,
    line,
    limit: thread.usageLimit,
    attention,
    showActivity: true,
    now,
    locale: getLocale(),
  })
  const statusText = detail?.text ?? rowStateLabel(rowState)
  const branch = worktree && worktree.status !== "removed" && worktree.branch !== "" ? worktree.branch : null

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-start gap-2">
        <StatusDot state={rowState} className="mt-1.5" />
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-xs font-medium text-foreground">{label}</p>
          {(projectName || branch) && (
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
              {projectName && (
                <span className="flex min-w-0 items-center gap-1">
                  <BotMark project={project} className="size-3" />
                  <span className="truncate">{projectName}</span>
                </span>
              )}
              {branch && (
                <span className="inline-flex max-w-36 items-center gap-0.5 truncate font-mono">
                  <BranchIcon aria-hidden className="size-3 shrink-0" />
                  <span className="truncate">{branch}</span>
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      {statusText && (
        <p className={cn("truncate text-2xs text-muted-foreground", detail?.code && "font-mono")}>{statusText}</p>
      )}
      <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-2">
        <div className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
          <ThreadProviderIcon provider={thread.provider} model={thread.model} className="size-3.5" />
          <span className="truncate">{thread.model || providerLabel[thread.provider]()}</span>
          {links.length > 0 && (
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1 py-0.5 font-medium text-foreground tabular-nums">
              <RiGitPullRequestLine aria-hidden className="size-3" />
              {links.length}
            </span>
          )}
        </div>
        <Button size="xs" variant="outline" onClick={onSplit} className="shrink-0">
          <RiLayoutColumnLine aria-hidden className="size-3" />
          {m.workspace_tab_split()}
        </Button>
      </div>
    </div>
  )
}

interface TabShellProps extends WorkspaceTabItemProps {
  readonly label: string
  readonly tooltip: string
  readonly leading: ReactNode
  readonly mark?: ReactNode
  readonly hoverPreview?: ReactNode
}

function TabShell({
  tab,
  group,
  index,
  jumpKey,
  showJumpKey,
  selected,
  isSplit,
  tabbable,
  label,
  tooltip,
  leading,
  mark,
  hoverPreview,
  onSelect,
  onClose,
  onKeyDown,
}: TabShellProps) {
  const { ref, isDragSource } = useSortable({ id: tab.id, index, group })
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [previewOpen, setPreviewOpen] = useState(false)

  const attachWrapper = (node: HTMLDivElement | null) => {
    wrapperRef.current = node
    ref(node)
    return () => ref(null)
  }

  useEffect(() => {
    const node = wrapperRef.current
    if (!node) return
    const stripDndAttrs = () => {
      node.removeAttribute("aria-disabled")
      node.removeAttribute("aria-describedby")
      node.removeAttribute("role")
      node.removeAttribute("tabindex")
      node.removeAttribute("aria-roledescription")
      node.removeAttribute("aria-pressed")
      node.removeAttribute("aria-grabbed")
    }
    stripDndAttrs()
    return stripDndAttrs
  }, [])

  useEffect(() => {
    if (selected) buttonRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [selected])

  const showCap = showJumpKey && jumpKey !== null

  const tabButton = (
    <button
      ref={buttonRef}
      type="button"
      role="tab"
      id={workspaceTabElementId(tab.id)}
      aria-selected={selected}
      aria-keyshortcuts="Delete"
      tabIndex={tabbable ? 0 : -1}
      title={hoverPreview ? undefined : tooltip}
      onClick={onSelect}
      onAuxClick={(event) => {
        if (event.button === 1) {
          event.preventDefault()
          onClose()
        }
      }}
      onKeyDown={onKeyDown}
      className="relative flex h-full min-w-0 flex-1 items-center gap-1.5 pr-6.5 pl-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {leading !== null && <span className="flex size-3.5 shrink-0 items-center justify-center">{leading}</span>}
      {mark}
      <span className="min-w-0 truncate">{label}</span>
      {showCap && (
        <span
          aria-hidden
          className="absolute inset-e-1.5 grid size-4 place-items-center rounded bg-foreground text-2xs font-semibold text-background tabular-nums"
        >
          {jumpKey}
        </span>
      )}
      {isSplit && <RiLayoutColumnLine aria-hidden className="size-3 shrink-0 text-working" />}
    </button>
  )

  return (
    <div
      ref={attachWrapper}
      data-workspace-tab-id={tab.id}
      data-pinned={tab.pinned || undefined}
      data-split={isSplit || undefined}
      data-dragging={isDragSource || undefined}
      className={cn(
        "group relative flex h-full min-w-0 shrink-0 items-center border-r border-border transition-none duration-150 ease-out",
        tab.pinned ? "max-w-36" : "max-w-52 min-w-24",
        selected
          ? "z-20 bg-background text-foreground before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:bg-primary"
          : cn(
              "bg-sidebar text-sidebar-title-read hover:bg-sidebar-row-hover hover:text-sidebar-foreground motion-safe:hover:transition-[color,background-color]",
              isSplit && "text-sidebar-foreground",
            ),
        isDragSource && "opacity-75",
      )}
    >
      {hoverPreview ? (
        <HoverCard open={!selected && previewOpen} onOpenChange={setPreviewOpen}>
          <HoverCardTrigger delay={350} closeDelay={150} render={tabButton} />
          <HoverCardContent side="bottom" align="start" sideOffset={6} className="w-72 p-3">
            {hoverPreview}
          </HoverCardContent>
        </HoverCard>
      ) : (
        tabButton
      )}
      <button
        type="button"
        data-tab-close
        tabIndex={-1}
        aria-hidden
        aria-label={m.workspace_tab_close()}
        title={m.workspace_tab_close()}
        onClick={onClose}
        className={cn(
          "absolute right-1 flex size-5 items-center justify-center rounded text-muted-foreground transition-colors duration-150 ease-out hover:bg-muted hover:text-foreground motion-reduce:transition-none",
          !tab.pinned && !selected && "invisible group-hover:visible [@media(hover:none)]:visible",
          showCap && "pointer-events-none opacity-0",
        )}
      >
        {tab.pinned && <PinIcon aria-hidden className="size-3 group-hover:hidden" />}
        <CloseIcon aria-hidden className={cn("size-3.5", tab.pinned && "hidden group-hover:block")} />
      </button>
    </div>
  )
}

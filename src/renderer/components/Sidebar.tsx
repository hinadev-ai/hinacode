import { useAutoAnimate } from "@formkit/auto-animate/react"
import { cn } from "../lib/utils.ts"
import { listMotionPausedWhile } from "../lib/listMotion.ts"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { Link, useNavigate, useParams, useRouter } from "@tanstack/react-router"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { AsyncResult } from "effect/reactivity"
import {
  type ReactNode,
  type RefObject,
  startTransition,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
} from "react"
import { RiGitPullRequestLine, RiInbox2Line, RiPulseLine } from "react-icons/ri"
import { toast } from "sonner"
import { useShallow } from "zustand/react/shallow"
import { isThreadBusy, type Project, type SidebarGroup, type Thread, type ThreadGroup } from "../../shared/domain.ts"
import { pickedEnvironmentIds, pickEnvironment } from "../../shared/environmentFilter.ts"
import { environmentName, environmentOf, isStale, statusLabel, useCloud, useClouds } from "../lib/environments.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { groupInboxByProject, mostUrgentRowState, partitionInboxByStatus, sortInboxThreads } from "../lib/inboxSort.ts"
import {
  filterSidebarProjects,
  hiddenEnvironmentIds,
  type SidebarEnvironment,
  sidebarEnvironments,
} from "../lib/sidebarFilter.ts"
import {
  groupProjects,
  isGroupPicked,
  pickProjectGroup,
  type ProjectGroup as Group,
} from "../../shared/projectGroups.ts"
import { askingThreadsAtom, callPromise, projectsAtom, pullRequestAttentionsAtom } from "../lib/rpc.ts"
import { arrangeRows, deleteGroup, moveGroup, renameGroup, setGroupCollapsed } from "../lib/sidebarGroups.ts"
import { useSidebarGroups } from "../lib/useSidebarGroups.ts"
import {
  assignThreadGroup,
  createThreadGroup,
  deleteThreadGroup,
  moveThreadGroup,
  partitionByThreadGroups,
  renameThreadGroup,
  setThreadGroupCollapsed,
  setThreadGroupColor,
  threadGroupColorVar,
} from "../lib/threadGroups.ts"
import { useThreadGroups } from "../lib/useThreadGroups.ts"
import { type InboxGroup, inboxGroup, rowEmphasis, type RowState, rowState } from "../../shared/threadStatus.ts"
import { useBackgroundTasks } from "../stores/backgroundTasks.ts"
import { useSending } from "../stores/sending.ts"
import { type Draft, hasContent, useDrafts } from "../stores/drafts.ts"
import { useUnseen } from "../stores/unseen.ts"
import { loadAllPullRequestsAtom, usePullRequests } from "../stores/pullRequests.ts"
import { SIDEBAR_BOUNDS, SIDEBAR_DEFAULT_WIDTH } from "../lib/panelSize.ts"
import { startThread } from "../lib/startThread.ts"
import { useNow } from "../lib/useNow.ts"
import { type DayBucket, groupByDay } from "../lib/dayGroups.ts"
import { getLocale } from "../paraglide/runtime.js"
import { m } from "../paraglide/messages.js"
import { useKeymap } from "../keybindings/useKeybindings.ts"
import { NEW_THREAD_PREFIX, usePalette } from "../palette/usePalette.ts"
import {
  lastActivity,
  selectArchivedThreads,
  selectInboxThreads,
  selectPinnedThreads,
  selectProjectThreads,
  selectSnoozedThreads,
  selectProjectListThreads,
  type ThreadsState,
  useThreads,
} from "../stores/threads.ts"
import {
  type InboxFilter,
  type InboxGroupMode,
  type InboxSortMode,
  returnFocus,
  type SidebarTab,
  useUi,
} from "../stores/ui.ts"
import { CloudMark } from "./CloudMark.tsx"
import { GroupNameDialog } from "./GroupNameDialog.tsx"
import { SidebarSelectionBar } from "./SidebarSelectionBar.tsx"
import { ThreadGroupDialog } from "./ThreadGroupDialog.tsx"
import { WorkspaceSash } from "./WorkspaceSash.tsx"
import { BotDialog } from "./BotDialog.tsx"
import { ProjectDialog } from "./ProjectDialog.tsx"
import { ProjectIcon } from "./ProjectIcon.tsx"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BoltIcon,
  ChatIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CloudIcon,
  CloudOffIcon,
  FilterFillIcon,
  FilterIcon,
  FolderAddIcon,
  FolderIcon,
  type IconComponent,
  LaptopIcon,
  MoreIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  RobotIcon,
  SearchIcon,
  SlidersIcon,
  TrashIcon,
  UnpinIcon,
} from "@hinacode/icons"
import { ProjectMenu } from "./ProjectMenu.tsx"
import { ChordKeys } from "./ChordKeys.tsx"
import { useAttentionCount } from "./DockBadge.tsx"
import {
  DraftRows,
  ARCHIVED_GROUP,
  READY_GROUP,
  SETTLED_GROUP,
  SidebarThreadList,
  StatusIndicator,
  THREAD_DRAG_MIME,
  type ThreadSelectionOptions,
  TurnList,
  type TurnSection,
} from "./SidebarThreadList.tsx"
import { Button } from "./ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.tsx"
import { Dialog, DialogPortal, DialogTitle } from "./ui/dialog.tsx"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx"
import { ScrollArea } from "./ui/scroll-area.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs.tsx"
import { projectName, projectNameOf } from "../lib/projectName.ts"

export function Sidebar({
  compact,
  replaced,
  finalFocus,
}: {
  compact: boolean
  replaced: boolean
  finalFocus: RefObject<HTMLButtonElement | null>
}) {
  useAtomValue(loadAllPullRequestsAtom)
  const sidebarOpen = useUi((state) => state.sidebarOpen)
  const overlayOpen = useUi((state) => state.sidebarOverlayOpen)
  const setOverlayOpen = useUi((state) => state.setSidebarOverlayOpen)
  const addProjectOpen = useUi((state) => state.addProjectOpen)
  const addProjectEnvironment = useUi((state) => state.addProjectEnvironment)
  const setAddProjectOpen = useUi((state) => state.setAddProjectOpen)
  const sidebarWidth = useUi((state) => state.sidebarWidth)
  const tab = useUi((state) => state.sidebarTab)
  const setTab = useUi((state) => state.setSidebarTab)
  const query = useUi((state) => state.sidebarQuery)
  const setQuery = useUi((state) => state.setSidebarQuery)
  const setSidebarWidth = useUi((state) => state.setSidebarWidth)
  const addProjectButtonRef = useRef<HTMLButtonElement>(null)
  const newBotButtonRef = useRef<HTMLButtonElement>(null)
  const [newBotOpen, setNewBotOpen] = useState(false)
  const router = useRouter()
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const now = useNow()
  const inboxThreads = useMatchingThreads(selectInboxThreads(now), normalizedQuery)
  const inbox = useInboxGroups(tab === "inbox" ? inboxThreads : noThreads)
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set())
  const selectionAnchorRef = useRef<string | null>(null)

  const clearSelection = () => {
    selectionAnchorRef.current = null
    startTransition(() => setSelectedIds((prev) => (prev.size === 0 ? prev : new Set())))
  }

  const handleSelectThread = (threadId: string, { range, orderedIds }: ThreadSelectionOptions) => {
    const anchor = selectionAnchorRef.current
    if (range && anchor !== null) {
      const start = orderedIds.indexOf(anchor)
      const end = orderedIds.indexOf(threadId)
      if (start !== -1 && end !== -1) {
        const [low, high] = start < end ? [start, end] : [end, start]
        const slice = orderedIds.slice(low, high + 1)
        startTransition(() =>
          setSelectedIds((prev) => {
            const next = new Set(prev)
            for (const id of slice) next.add(id)
            return next
          }),
        )
        return
      }
    }
    selectionAnchorRef.current = threadId
    startTransition(() =>
      setSelectedIds((prev) => {
        const next = new Set(prev)
        if (next.has(threadId)) next.delete(threadId)
        else next.add(threadId)
        return next
      }),
    )
  }

  const selectedInboxThreads =
    tab === "inbox" && selectedIds.size > 0 ? inbox.ready.filter((thread) => selectedIds.has(thread.id)) : noThreads
  const effectiveSelectedIds =
    selectedInboxThreads.length === selectedIds.size
      ? selectedIds
      : new Set(selectedInboxThreads.map((thread) => thread.id))

  useEffect(() => router.subscribe("onResolved", () => setOverlayOpen(false)), [router, setOverlayOpen])

  const content = (
    <nav
      aria-label={m.sidebar_label()}
      hidden={!compact && (!sidebarOpen || replaced)}
      data-workspace-pane={compact ? undefined : "sidebar"}
      style={compact ? undefined : { width: sidebarWidth, minWidth: SIDEBAR_BOUNDS.min, maxWidth: SIDEBAR_BOUNDS.max }}
      className={
        compact
          ? "flex min-h-0 w-full flex-1 flex-col bg-sidebar text-sidebar-foreground"
          : "relative flex min-h-0 flex-1 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground glass:bg-sidebar/(--glass-chrome-alpha)"
      }
    >
      <Tabs
        orientation="vertical"
        value={tab}
        onValueChange={(value: SidebarTab) => setTab(value)}
        className="min-h-0 flex-1 flex-col gap-2"
      >
        <div className="flex flex-col gap-1 px-2 pt-1">
          <div className="flex items-center gap-0.5">
            <div className="group/search flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md ps-2.5 pe-1 text-sidebar-foreground focus-within:bg-sidebar-row-hover hover:bg-sidebar-row-hover">
              <SearchIcon aria-hidden className="size-4 shrink-0 text-sidebar-meta" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && query !== "") {
                    event.preventDefault()
                    event.stopPropagation()
                    setQuery("")
                  }
                }}
                aria-label={m.sidebar_filter_label()}
                placeholder={m.sidebar_search_placeholder()}
                className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-sidebar-meta [&::-webkit-search-cancel-button]:hidden"
              />
              {query !== "" && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.search_clear()}
                  onClick={() => setQuery("")}
                  className="size-5 shrink-0 animate-fade-in text-sidebar-meta hover:text-sidebar-foreground"
                >
                  <CloseIcon aria-hidden className="size-3" />
                </Button>
              )}
              <SidebarFilterMenu />
            </div>
            <ComposeButton />
          </div>
          <div className="group/views flex flex-col gap-0.5">
            <TabsList
              aria-label={m.sidebar_views()}
              className="w-full flex-col items-stretch gap-0.5 bg-transparent p-0 *:data-[slot=tabs-indicator]:hidden"
            >
              <InboxTabTrigger />
              <SidebarTabTrigger value="threads" icon={ChatIcon} label={m.sidebar_tab_threads()} />
            </TabsList>
            <Link to="/settings" search={{ page: "routines" }} className={cn(sidebarTabClass, "flex items-center")}>
              <BoltIcon aria-hidden className="shrink-0" />
              <span className="truncate">{m.settings_routines()}</span>
            </Link>
            <Link to="/pull-requests" className={cn(sidebarTabClass, "flex items-center")}>
              <RiGitPullRequestLine aria-hidden className="shrink-0" />
              <span className="truncate">{m.pr_page_title()}</span>
            </Link>
          </div>
        </div>
        <ScrollArea
          className="min-h-0 flex-1"
          viewportClassName={tab === "inbox" ? "animate-none! data-has-overflow-y:pe-0" : "data-has-overflow-y:pe-0"}
          scrollbarClassName={quietScrollbar}
        >
          <div className="flex flex-col gap-3 pb-3">
            <PinnedThreads query={normalizedQuery} />
            <TabsContent value="inbox" className="flex flex-col">
              <InboxList
                query={normalizedQuery}
                now={now}
                ready={inbox.ready}
                stateOf={inbox.stateOf}
                selectedIds={effectiveSelectedIds}
                onSelectThread={handleSelectThread}
                onClearSelection={clearSelection}
              />
            </TabsContent>
            <TabsContent value="threads" className="flex flex-col">
              <SectionHeading
                title={m.sidebar_projects()}
                action={
                  <>
                    <Button
                      ref={newBotButtonRef}
                      variant="ghost"
                      size="icon-xs"
                      aria-label={m.sidebar_new_bot()}
                      title={m.sidebar_new_bot()}
                      onClick={() => setNewBotOpen(true)}
                    >
                      <RobotIcon aria-hidden />
                    </Button>
                    <Button
                      ref={addProjectButtonRef}
                      variant="ghost"
                      size="icon-xs"
                      aria-label={m.sidebar_add_project()}
                      onClick={() => setAddProjectOpen(true)}
                    >
                      <FolderAddIcon aria-hidden />
                    </Button>
                  </>
                }
              />
              <ProjectList
                query={normalizedQuery}
                onAddProject={() => setAddProjectOpen(true)}
                focusAfterDelete={addProjectButtonRef}
              />
            </TabsContent>
          </div>
        </ScrollArea>
        {tab === "inbox" && selectedInboxThreads.length > 0 && (
          <SidebarSelectionBar selectedThreads={selectedInboxThreads} onClear={clearSelection} />
        )}
        {tab === "inbox" && <InboxShelves query={normalizedQuery} settled={inbox.settled} />}
      </Tabs>

      <ProjectDialog
        open={addProjectOpen}
        onOpenChange={(open) => setAddProjectOpen(open)}
        environment={addProjectEnvironment}
        finalFocus={returnFocus}
      />
      <BotDialog open={newBotOpen} onOpenChange={setNewBotOpen} finalFocus={newBotButtonRef} />
      {!compact && sidebarOpen && !replaced && (
        <WorkspaceSash
          label={m.sidebar_resize()}
          pane="sidebar"
          edge="right"
          onReset={() => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH)}
        />
      )}
    </nav>
  )

  if (!compact) return content
  return (
    <Dialog open={overlayOpen} onOpenChange={setOverlayOpen}>
      <DialogPortal keepMounted>
        <DialogPrimitive.Backdrop className="fixed inset-x-0 top-titlebar bottom-0 z-50 bg-background/60 transition-opacity duration-200 ease-out data-ending-style:opacity-0 data-ending-style:duration-150 data-starting-style:opacity-0" />
        <DialogPrimitive.Popup
          finalFocus={finalFocus}
          className="fixed top-titlebar bottom-0 left-0 z-50 flex w-64 max-w-full flex-col overflow-hidden border-r border-sidebar-border bg-sidebar transition-transform duration-200 ease-drawer outline-none data-ending-style:-translate-x-full data-ending-style:duration-150 data-starting-style:-translate-x-full motion-reduce:transition-opacity motion-reduce:data-ending-style:translate-x-0 motion-reduce:data-ending-style:opacity-0 motion-reduce:data-starting-style:translate-x-0 motion-reduce:data-starting-style:opacity-0"
        >
          <DialogTitle className="sr-only">{m.sidebar_label()}</DialogTitle>
          {content}
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  )
}

type Query = string

const includes = (text: string, query: Query) => text.toLocaleLowerCase().includes(query)

const projectThreads = (state: Pick<ThreadsState, "byId">, projects: ReadonlyArray<Project>, query: Query) =>
  selectProjectListThreads(...projects.map((project) => project.id))(state).filter(
    (thread) =>
      query === "" ||
      includes(thread.title, query) ||
      projects.some((project) => project.id === thread.projectId && includes(projectName(project), query)),
  )

function useMatchingThreads(select: (state: Pick<ThreadsState, "byId">) => ReadonlyArray<Thread>, query: Query) {
  const projects = useFilteredProjects(AsyncResult.getOrElse(useAtomValue(projectsAtom), () => []))
  return useThreads(
    useShallow((state) =>
      select(state).filter((thread) => {
        const project = projects.find((candidate) => candidate.id === thread.projectId)
        return project !== undefined && (includes(projectName(project), query) || includes(thread.title, query))
      }),
    ),
  )
}

function PinnedThreads({ query }: { query: Query }) {
  const threads = useMatchingThreads(selectPinnedThreads, query)
  const [open, setOpen] = useState(true)
  if (threads.length === 0) return null
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="flex flex-col border-b border-sidebar-border pb-3"
      render={<section aria-label={m.sidebar_pinned()} />}
    >
      <CollapsibleTrigger className="group/heading mx-2 flex h-7 items-center gap-0.5 rounded-md px-2.5 text-xs font-medium text-sidebar-meta outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset">
        <h2>{m.sidebar_pinned()}</h2>
        <ChevronDownIcon
          aria-hidden
          className="size-4 -rotate-90 transition-transform group-data-panel-open/heading:rotate-0 motion-reduce:transition-none cjk:translate-y-[-0.04em]"
        />
        <span aria-hidden className="ms-auto font-normal tabular-nums">
          {threads.length}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <SidebarThreadList group="pinned" threads={threads} reorderable={false} showProject className="px-2" />
      </CollapsibleContent>
    </Collapsible>
  )
}

function SectionHeading({
  title,
  count,
  action,
  emphasized = false,
  className = "",
}: {
  title: string
  count?: number
  action?: ReactNode
  emphasized?: boolean
  className?: string
}) {
  return (
    <div className={cn("mx-2 flex h-7 items-center gap-1.5 px-2.5", className)}>
      <h2 className={`text-xs ${emphasized ? "font-semibold text-sidebar-title" : "font-medium text-sidebar-meta"}`}>
        {title}
      </h2>
      {(action !== undefined || count !== undefined) && (
        <span className="ms-auto flex items-center gap-1.5">
          {action}
          {count !== undefined && <span className="text-xs text-sidebar-meta tabular-nums">{count}</span>}
        </span>
      )}
    </div>
  )
}

const quietScrollbar = "opacity-0 transition-opacity data-hovering:opacity-100 data-scrolling:opacity-100"

function ComposeButton() {
  const chord = useKeymap()["thread.new"]
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={m.command_thread_new()}
            className="me-1"
            onClick={() => usePalette.getState().show(NEW_THREAD_PREFIX)}
          />
        }
      >
        <PlusIcon aria-hidden />
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {m.command_thread_new()}
        {chord && <ChordKeys chord={chord} />}
      </TooltipContent>
    </Tooltip>
  )
}

function InboxTabTrigger() {
  const count = useAttentionCount()
  return <SidebarTabTrigger value="inbox" icon={RiInbox2Line} label={m.sidebar_tab_inbox()} count={count} />
}

const sidebarTabClass =
  "h-8 w-full min-w-0 flex-none justify-start gap-2 rounded-md border-0 px-2.5 text-sm font-normal text-sidebar-meta outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring dark:text-sidebar-meta data-active:bg-sidebar-row-selected data-active:font-medium data-active:text-sidebar-foreground dark:data-active:text-sidebar-foreground aria-[current=page]:bg-sidebar-row-selected aria-[current=page]:font-medium aria-[current=page]:text-sidebar-foreground dark:aria-[current=page]:text-sidebar-foreground"

function SidebarTabTrigger({
  value,
  icon: Icon,
  label,
  count = 0,
}: {
  value: SidebarTab
  icon: IconComponent
  label: string
  count?: number
}) {
  return (
    <TabsTrigger
      value={value}
      className={cn(sidebarTabClass, "group-has-[>a[aria-current=page]]/views:data-active:not-hover:bg-transparent")}
    >
      <Icon aria-hidden />
      {label}
      {count > 0 && (
        <span aria-hidden className="ms-auto text-xs font-medium tabular-nums">
          {count}
        </span>
      )}
    </TabsTrigger>
  )
}

const draftTitle = (draft: Draft) =>
  draft.text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? m.thread_draft_title()

const useDraftTitles = (): Readonly<Record<string, string>> => {
  const draftThreads = useThreads((state) => state.drafts)
  return useDrafts(
    useShallow((state) =>
      Object.fromEntries(
        Object.keys(draftThreads).flatMap((threadId) => {
          const draft = state.byThreadId[threadId]
          return draft && hasContent(draft) ? [[threadId, draftTitle(draft)]] : []
        }),
      ),
    ),
  )
}

const writtenDrafts = (
  threads: ThreadsState["drafts"],
  titles: Readonly<Record<string, string>>,
  projects: ReadonlyArray<Project>,
  query: Query,
) =>
  Object.values(threads)
    .flatMap((thread) => {
      const title = titles[thread.id]
      const project = projects.find((candidate) => candidate.id === thread.projectId)
      if (title === undefined || project === undefined) return []
      return includes(projectName(project), query) || includes(title, query) ? [{ thread, title }] : []
    })
    .toSorted((a, b) => b.thread.createdAt.localeCompare(a.thread.createdAt))

function useWrittenDrafts(projects: ReadonlyArray<Project>, query: Query) {
  const titles = useDraftTitles()
  const threads = useThreads((state) => state.drafts)
  return writtenDrafts(threads, titles, projects, query)
}

const noThreads: ReadonlyArray<Thread> = []

function useInboxGroups(threads: ReadonlyArray<Thread>) {
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => [])
  const unseen = useUnseen((state) => state.byThreadId)
  const background = useBackgroundTasks((state) => state.byThreadId)
  const sending = useSending((state) => state.threadIds)
  const links = usePullRequests((state) => state.byThreadId)
  const lookups = threads.map((thread) => {
    const project = projects.find((candidate) => candidate.id === thread.projectId)
    return [environmentOf(project), (links[thread.id] ?? []).map((link) => link.url)] as const
  })
  const attentions = useAtomValue(pullRequestAttentionsAtom(lookups))
  const asking = useAtomValue(askingThreadsAtom)
  const stateById = new Map<string, RowState>()
  const entries = threads.map((thread, index) => {
    const state = rowState(
      thread.status,
      (background[thread.id]?.length ?? 0) > 0 || sending.has(thread.id),
      unseen[thread.id],
      attentions[index],
      asking.has(thread.id),
    )
    stateById.set(thread.id, state)
    return { thread, group: inboxGroup(state, thread.settledAt) }
  })
  const threadsIn = (group: InboxGroup) => entries.filter((entry) => entry.group === group).map((entry) => entry.thread)
  const stateOf = (thread: Thread): RowState => stateById.get(thread.id) ?? thread.status
  return {
    ready: threadsIn("ready"),
    settled: threadsIn("settled"),
    stateOf,
  }
}

const newestActivityFirst = (a: Thread, b: Thread) => lastActivity(b).localeCompare(lastActivity(a))

const SHELF_PAGE_SIZE = 50

function InboxShelves({ query, settled }: { query: Query; settled: ReadonlyArray<Thread> }) {
  const archived = useMatchingThreads(selectArchivedThreads, query)
  if (settled.length === 0 && archived.length === 0) return null
  return (
    <div className="flex shrink-0 flex-col border-t border-sidebar-border py-1">
      <Shelf
        title={m.sidebar_settled()}
        group={SETTLED_GROUP}
        threads={settled.toSorted(newestActivityFirst)}
        query={query}
      />
      <Shelf
        title={m.sidebar_archived()}
        group={ARCHIVED_GROUP}
        threads={archived.toSorted(newestActivityFirst)}
        query={query}
      />
    </div>
  )
}

function Shelf({
  title,
  group,
  threads,
  query,
}: {
  title: string
  group: string
  threads: ReadonlyArray<Thread>
  query: Query
}) {
  const [open, setOpen] = useState(false)
  if (threads.length === 0) return null
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="flex flex-col-reverse"
      render={<section aria-label={title} />}
    >
      <CollapsibleTrigger className="group/heading mx-2 flex h-7 items-center gap-0.5 rounded-md px-2.5 text-xs font-medium text-sidebar-meta outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset">
        <h2>{title}</h2>
        <ChevronDownIcon
          aria-hidden
          className="size-4 rotate-180 transition-transform group-data-panel-open/heading:rotate-0 motion-reduce:transition-none cjk:translate-y-[-0.04em]"
        />
        <span className="ms-auto font-normal tabular-nums">{threads.length}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ShelfRows key={query} group={group} threads={threads} />
      </CollapsibleContent>
    </Collapsible>
  )
}

function ShelfRows({ group, threads }: { group: string; threads: ReadonlyArray<Thread> }) {
  return (
    <ScrollArea viewportClassName="max-h-[45dvh] data-has-overflow-y:pe-0" scrollbarClassName={quietScrollbar}>
      <SidebarThreadList
        group={group}
        threads={threads}
        reorderable={false}
        showProject
        pageSize={SHELF_PAGE_SIZE}
        className="px-2"
      />
    </ScrollArea>
  )
}

const visibleThreadsFor = (threads: ReadonlyArray<Thread>, open: boolean, activeThreadId: string | null) =>
  open ? threads : threads.filter((thread) => thread.id === activeThreadId)

function InboxList({
  query,
  now,
  ready,
  stateOf,
  selectedIds,
  onSelectThread,
  onClearSelection,
}: {
  query: Query
  now: number
  ready: ReadonlyArray<Thread>
  stateOf: (thread: Thread) => RowState
  selectedIds: ReadonlySet<string>
  onSelectThread: (threadId: string, options: ThreadSelectionOptions) => void
  onClearSelection: () => void
}) {
  const snoozed = useMatchingThreads(selectSnoozedThreads(now), query)
  const projects = useFilteredProjects(AsyncResult.getOrElse(useAtomValue(projectsAtom), () => []))
  const drafts = useWrittenDrafts(projects, query)
  const linksByThread = usePullRequests((state) => state.byThreadId)
  const { threadId: activeThreadId = null } = useParams({ strict: false })
  const showActivity = useUi((state) => state.inboxActivityShown)
  const setShowActivity = useUi((state) => state.setInboxActivityShown)
  const groupMode = useUi((state) => state.inboxGroupMode)
  const sortMode = useUi((state) => state.inboxSortMode)
  const inboxFilter = useUi((state) => state.inboxFilter)
  const setInboxFilter = useUi((state) => state.setInboxFilter)
  const collapsedSections = useUi((state) => state.collapsedInboxSections)
  const setInboxSectionOpen = useUi((state) => state.setInboxSectionOpen)
  const [threadGroups, updateThreadGroups] = useThreadGroups()
  const [newGroupOpen, setNewGroupOpen] = useState(false)

  let attentionCount = 0
  let workingCount = 0
  let prsCount = 0
  for (const thread of ready) {
    const emphasis = rowEmphasis[stateOf(thread)]
    if (emphasis === "attention") attentionCount += 1
    else if (emphasis === "working") workingCount += 1
    if ((linksByThread[thread.id]?.length ?? 0) > 0) prsCount += 1
  }

  const filteredReady =
    inboxFilter === "all"
      ? ready
      : inboxFilter === "attention"
        ? ready.filter((thread) => rowEmphasis[stateOf(thread)] === "attention")
        : inboxFilter === "working"
          ? ready.filter((thread) => rowEmphasis[stateOf(thread)] === "working")
          : ready.filter((thread) => (linksByThread[thread.id]?.length ?? 0) > 0)

  const sortedReady = sortInboxThreads(filteredReady, stateOf, sortMode)
  const { grouped: rawThreadGroups, ungrouped } = partitionByThreadGroups(sortedReady, threadGroups)
  const visibleThreadGroups = rawThreadGroups.filter(
    ({ threads }) => threads.length > 0 || (query === "" && inboxFilter === "all"),
  )

  const threadGroupSections: ReadonlyArray<TurnSection> = visibleThreadGroups.map(({ group, threads }) => {
    const open = !group.collapsed || query !== ""
    return {
      key: `thread-group-${group.id}`,
      group: `thread-group-${group.id}`,
      heading: (
        <ThreadGroupHeader
          group={group}
          threads={threads}
          projects={projects}
          open={open}
          urgentState={mostUrgentRowState(threads.map(stateOf))}
          onThreadsDropped={(droppedIds) => {
            if (droppedIds.some((id) => selectedIds.has(id))) onClearSelection()
          }}
        />
      ),
      threads: visibleThreadsFor(threads, open, activeThreadId),
      showActivity,
      flat: true,
      accentColor: group.color === "default" ? undefined : threadGroupColorVar[group.color],
    }
  })

  const buildUngroupedSections = (): ReadonlyArray<TurnSection> => {
    if (ungrouped.length === 0) return []
    if (groupMode === "status") {
      const { attention, working, ready: resting } = partitionInboxByStatus(ungrouped, stateOf)
      const buckets = [
        { key: "status-attention", label: m.inbox_section_attention(), threads: attention, tone: "attention" as const },
        { key: "status-working", label: m.inbox_section_working(), threads: working, tone: "working" as const },
        { key: "status-ready", label: m.inbox_section_ready(), threads: resting, tone: "ready" as const },
      ].filter((bucket) => bucket.threads.length > 0)
      return buckets.map((bucket) => {
        const open = !collapsedSections.includes(bucket.key) || query !== ""
        return {
          key: `${READY_GROUP}-${bucket.key}`,
          group: `${READY_GROUP}-${bucket.key}`,
          heading: (
            <InboxSectionHeading
              label={bucket.label}
              count={bucket.threads.length}
              open={open}
              tone={bucket.tone}
              onToggle={() => setInboxSectionOpen(bucket.key, !open)}
            />
          ),
          threads: visibleThreadsFor(bucket.threads, open, activeThreadId),
          showActivity,
          flat: true,
        }
      })
    }
    if (groupMode === "day") {
      const dateOf = sortMode === "created" ? (thread: Thread) => thread.createdAt : lastActivity
      const chronologically = ungrouped.toSorted((a, b) => dateOf(b).localeCompare(dateOf(a)))
      return groupByDay(chronologically, dateOf, now).map((day) => ({
        key: `${READY_GROUP}-${day.key}`,
        group: `${READY_GROUP}-${day.key}`,
        heading: <DayHeading label={dayLabel(day.bucket, now)} />,
        threads: sortInboxThreads(day.items, stateOf, sortMode),
        showActivity,
        flat: true,
      }))
    }
    if (groupMode === "project") {
      const projectBuckets = groupInboxByProject(
        ungrouped,
        (projectId) => projectNameOf(projects, projectId) ?? m.inbox_ungrouped(),
      )
      return projectBuckets.map((bucket) => {
        const sectionKey = `project-${bucket.id}`
        const open = !collapsedSections.includes(sectionKey) || query !== ""
        return {
          key: `${READY_GROUP}-${sectionKey}`,
          group: `${READY_GROUP}-${sectionKey}`,
          heading: (
            <InboxSectionHeading
              label={bucket.label}
              count={bucket.threads.length}
              open={open}
              icon={<ProjectIcon projectId={bucket.id} letterOf={bucket.label} className="size-3.5" />}
              onToggle={() => setInboxSectionOpen(sectionKey, !open)}
            />
          ),
          threads: visibleThreadsFor(bucket.threads, open, activeThreadId),
          showActivity,
          flat: true,
        }
      })
    }
    return [
      {
        key: `${READY_GROUP}-flat`,
        group: `${READY_GROUP}-flat`,
        heading: visibleThreadGroups.length > 0 ? <DayHeading label={m.inbox_ungrouped()} /> : undefined,
        threads: ungrouped,
        showActivity,
        flat: true,
      },
    ]
  }

  const readyEmpty =
    ready.length === 0
      ? query === ""
        ? m.sidebar_nothing_ready()
        : m.sidebar_no_matches()
      : filteredReady.length === 0
        ? m.inbox_filter_empty()
        : undefined

  return (
    <>
      <TurnList
        className="px-2"
        selectedIds={selectedIds}
        onSelectThread={onSelectThread}
        sections={[
          ...(drafts.length === 0
            ? []
            : [
                {
                  key: "drafts",
                  group: "drafts",
                  heading: <SectionHeading title={m.sidebar_drafts()} count={drafts.length} />,
                  threads: [],
                  drafts,
                  projectNames: new Map(projects.map((project) => [project.id, projectName(project)])),
                },
              ]),
          {
            key: READY_GROUP,
            divided: drafts.length > 0,
            group: READY_GROUP,
            headingClassName: "sticky top-0 z-20 bg-sidebar glass-sticky-heading",
            heading: (
              <div className="flex flex-col">
                <SectionHeading
                  title={m.sidebar_ready()}
                  count={ready.length}
                  emphasized
                  action={
                    <span className="flex items-center gap-0.5">
                      <InboxDisplayMenu onNewGroup={() => startTransition(() => setNewGroupOpen(true))} />
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={m.sidebar_agents_show_activity()}
                        title={m.sidebar_agents_show_activity()}
                        aria-pressed={showActivity}
                        className="aria-pressed:bg-sidebar-row-selected aria-pressed:text-sidebar-foreground"
                        onClick={() => setShowActivity(!showActivity)}
                      >
                        <RiPulseLine aria-hidden />
                      </Button>
                    </span>
                  }
                />
                {(ready.length > 0 || inboxFilter !== "all") && (
                  <InboxFilterBar
                    filter={inboxFilter}
                    onSelect={(next) => startTransition(() => setInboxFilter(next))}
                    counts={{
                      all: ready.length,
                      attention: attentionCount,
                      working: workingCount,
                      prs: prsCount,
                    }}
                  />
                )}
              </div>
            ),
            threads: [],
            empty: readyEmpty,
          },
          ...threadGroupSections,
          ...buildUngroupedSections(),
        ]}
      />
      {snoozed.length > 0 && (
        <section aria-label={m.sidebar_snoozed()} className="mt-3 border-t border-sidebar-border pt-3">
          <SectionHeading title={m.sidebar_snoozed()} count={snoozed.length} />
          <SidebarThreadList group="snoozed" threads={snoozed} reorderable={false} showProject className="px-2" />
        </section>
      )}
      <ThreadGroupDialog
        open={newGroupOpen}
        onOpenChange={setNewGroupOpen}
        onSubmit={({ name, color }) =>
          void updateThreadGroups((state) =>
            createThreadGroup(state, { id: crypto.randomUUID(), name, color, collapsed: false }),
          )
        }
      />
    </>
  )
}

interface InboxFilterCounts {
  readonly all: number
  readonly attention: number
  readonly working: number
  readonly prs: number
}

const inboxFilterPillToneClass = (tone: "neutral" | "attention" | "working", active: boolean, count: number) => {
  if (tone === "attention") {
    if (active) return "border-attention/40 bg-attention/15 text-attention"
    if (count > 0) return "border-attention/25 bg-attention/10 text-attention hover:bg-attention/15"
  }
  if (tone === "working") {
    if (active) return "border-working/40 bg-working/15 text-working"
    if (count > 0) return "border-working/25 bg-working/10 text-working hover:bg-working/15"
  }
  if (active) return "border-sidebar-border bg-sidebar-row-selected text-sidebar-foreground"
  return "border-transparent bg-sidebar-accent/40 text-sidebar-meta hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
}

function InboxFilterBar({
  filter,
  counts,
  onSelect,
}: {
  readonly filter: InboxFilter
  readonly counts: InboxFilterCounts
  readonly onSelect: (filter: InboxFilter) => void
}) {
  const pills: ReadonlyArray<{
    readonly value: InboxFilter
    readonly label: string
    readonly count: number
    readonly tone: "neutral" | "attention" | "working"
  }> = [
    { value: "all", label: m.inbox_filter_all(), count: counts.all, tone: "neutral" },
    { value: "attention", label: m.inbox_filter_attention(), count: counts.attention, tone: "attention" },
    { value: "working", label: m.inbox_filter_working(), count: counts.working, tone: "working" },
    { value: "prs", label: m.inbox_filter_prs(), count: counts.prs, tone: "neutral" },
  ]

  return (
    <div className="mx-2 flex flex-wrap items-center gap-1 px-2 pt-0.5 pb-1.5">
      {pills.map((pill) => {
        const active = filter === pill.value
        return (
          <button
            key={pill.value}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(pill.value)}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-2xs font-medium whitespace-nowrap transition-[color,background-color,border-color,transform] duration-150 ease-out outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring active:scale-97 motion-reduce:transition-none motion-reduce:active:scale-100",
              inboxFilterPillToneClass(pill.tone, active, pill.count),
            )}
          >
            {pill.tone === "attention" && pill.count > 0 && (
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-attention" />
            )}
            {pill.tone === "working" && pill.count > 0 && (
              <span
                aria-hidden
                className="size-1.5 shrink-0 animate-working-dot rounded-full bg-working motion-reduce:animate-none"
              />
            )}
            <span>{pill.label}</span>
            <span className="tabular-nums opacity-80">{pill.count}</span>
          </button>
        )
      })}
    </div>
  )
}

function InboxDisplayMenu({ onNewGroup }: { onNewGroup: () => void }) {
  const groupMode = useUi((state) => state.inboxGroupMode)
  const setGroupMode = useUi((state) => state.setInboxGroupMode)
  const sortMode = useUi((state) => state.inboxSortMode)
  const setSortMode = useUi((state) => state.setInboxSortMode)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-xs" aria-label={m.inbox_display_menu()} title={m.inbox_display_menu()} />
        }
      >
        <SlidersIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{m.inbox_group_by()}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={groupMode} onValueChange={(value: InboxGroupMode) => setGroupMode(value)}>
            <DropdownMenuRadioItem value="status">{m.inbox_group_status()}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="day">{m.inbox_group_day()}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="project">{m.inbox_group_project()}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="none">{m.inbox_group_none()}</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>{m.inbox_sort_by()}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={sortMode} onValueChange={(value: InboxSortMode) => setSortMode(value)}>
            <DropdownMenuRadioItem value="priority">{m.inbox_sort_priority()}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="activity">{m.inbox_sort_activity()}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="created">{m.inbox_sort_created()}</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onNewGroup}>
          <PlusIcon aria-hidden />
          {m.thread_group_new()}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function InboxSectionHeading({
  label,
  count,
  open,
  tone,
  icon,
  onToggle,
}: {
  label: string
  count: number
  open: boolean
  tone?: "attention" | "working" | "ready"
  icon?: ReactNode
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={m.inbox_section_toggle({ name: label })}
      onClick={onToggle}
      className="group/trigger mx-2 mt-1 flex h-6.5 w-[calc(100%-1rem)] items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium text-sidebar-meta outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset"
    >
      <ChevronRightIcon
        aria-hidden
        className="size-3.5 shrink-0 transition-transform group-aria-expanded/trigger:rotate-90 motion-reduce:transition-none"
      />
      {tone === "attention" && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-attention" />}
      {tone === "working" && (
        <span
          aria-hidden
          className="size-1.5 shrink-0 animate-working-dot rounded-full bg-working motion-reduce:animate-none"
        />
      )}
      {icon}
      <span className="min-w-0 truncate">{label}</span>
      <span aria-hidden className="ms-auto font-normal tabular-nums">
        {count}
      </span>
    </button>
  )
}

const parseDraggedThreadIds = (dataTransfer: DataTransfer): ReadonlyArray<string> => {
  const raw = dataTransfer.getData(THREAD_DRAG_MIME)
  if (raw === "") return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : []
  } catch {
    return []
  }
}

const primaryProjectOf = (threads: ReadonlyArray<Thread>, projects: ReadonlyArray<Project>): Project | undefined => {
  if (threads.length === 0) return undefined
  const counts = new Map<string, number>()
  let bestId: string | null = null
  let bestCount = 0
  for (const thread of threads) {
    const next = (counts.get(thread.projectId) ?? 0) + 1
    counts.set(thread.projectId, next)
    if (next > bestCount) {
      bestCount = next
      bestId = thread.projectId
    }
  }
  return projects.find((project) => project.id === bestId)
}

function ThreadGroupHeader({
  group,
  threads,
  projects,
  open,
  urgentState,
  onThreadsDropped,
}: {
  group: ThreadGroup
  threads: ReadonlyArray<Thread>
  projects: ReadonlyArray<Project>
  open: boolean
  urgentState: RowState
  onThreadsDropped?: (ids: ReadonlyArray<string>) => void
}) {
  const navigate = useNavigate()
  const [, update] = useThreadGroups()
  const [, startToggle] = useTransition()
  const [menuOpen, setMenuOpen] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const dragDepthRef = useRef(0)
  const linksByThread = usePullRequests((state) => state.byThreadId)
  const prUrls = new Set<string>()
  for (const thread of threads) {
    for (const link of linksByThread[thread.id] ?? []) {
      prUrls.add(link.url)
    }
  }
  const prCount = prUrls.size
  const colorVar = threadGroupColorVar[group.color]
  const primaryProject = primaryProjectOf(threads, projects)
  const tintStyle =
    dragOver || group.color === "default"
      ? undefined
      : {
          borderColor: `color-mix(in oklab, ${colorVar} 28%, transparent)`,
          backgroundColor: `color-mix(in oklab, ${colorVar} 9%, transparent)`,
        }

  const createInGroup = async () => {
    if (primaryProject !== undefined) {
      await startThread(primaryProject, navigate)
      return
    }
    usePalette.getState().show(NEW_THREAD_PREFIX)
  }

  return (
    <div
      data-menu-open={menuOpen}
      data-drag-over={dragOver}
      style={tintStyle}
      onContextMenu={(event) => {
        event.preventDefault()
        setMenuOpen(true)
      }}
      onDragEnter={(event) => {
        if (!event.dataTransfer.types.includes(THREAD_DRAG_MIME)) return
        event.preventDefault()
        dragDepthRef.current += 1
        if (!dragOver) startTransition(() => setDragOver(true))
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(THREAD_DRAG_MIME)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = "move"
      }}
      onDragLeave={(event) => {
        if (!event.dataTransfer.types.includes(THREAD_DRAG_MIME)) return
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) startTransition(() => setDragOver(false))
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes(THREAD_DRAG_MIME)) return
        event.preventDefault()
        dragDepthRef.current = 0
        startTransition(() => setDragOver(false))
        const ids = parseDraggedThreadIds(event.dataTransfer)
        if (ids.length === 0) return
        void update((state) => ids.reduce((next, id) => assignThreadGroup(next, id, group.id), state))
        onThreadsDropped?.(ids)
      }}
      className={cn(
        "group/thread-group relative mx-2 mt-1.5 mb-0.5 flex items-center gap-0.5 overflow-hidden rounded-lg border border-sidebar-border/70 bg-sidebar-accent/45 py-1 ps-2.5 pe-1 transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:bg-sidebar-accent/70 motion-reduce:transition-none",
        dragOver && "border-working/60 bg-working/10 ring-2 ring-working",
      )}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-1 inset-s-0 w-0.75 rounded-e-full"
        style={{ backgroundColor: dragOver ? "var(--working)" : colorVar }}
      />
      <button
        type="button"
        aria-expanded={open}
        aria-label={m.inbox_section_toggle({ name: group.name })}
        onClick={() =>
          startToggle(async () => {
            await update((state) => setThreadGroupCollapsed(state, group.id, open))
          })
        }
        className="group/trigger flex min-w-0 flex-1 items-center gap-1.5 rounded-sm py-0.5 pe-1 text-left text-xs font-medium text-sidebar-foreground outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      >
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-sidebar-meta transition-transform group-aria-expanded/trigger:rotate-90 motion-reduce:transition-none"
        />
        <span className="min-w-0 truncate" title={group.name}>
          {dragOver ? m.thread_group_drop_hint({ name: group.name }) : group.name}
        </span>
        {!dragOver && (
          <span className="ms-auto flex shrink-0 items-center gap-1.5">
            {!open && <StatusIndicator state={urgentState} />}
            {!open && prCount > 0 && (
              <span
                title={m.thread_group_prs({ count: String(prCount) })}
                className="flex items-center gap-0.5 text-2xs font-normal text-sidebar-meta tabular-nums"
              >
                <RiGitPullRequestLine aria-hidden className="size-3" />
                <span aria-hidden>{prCount}</span>
                <span className="sr-only">{m.thread_group_prs({ count: String(prCount) })}</span>
              </span>
            )}
            <span
              title={m.thread_group_count({ count: String(threads.length) })}
              className="font-normal text-sidebar-meta tabular-nums"
            >
              <span aria-hidden>{threads.length}</span>
              <span className="sr-only">{m.thread_group_count({ count: String(threads.length) })}</span>
            </span>
          </span>
        )}
      </button>
      <Button
        variant="ghost"
        size="icon-xs"
        className="opacity-0 transition-opacity duration-100 group-hover/thread-group:opacity-100 group-data-[menu-open=true]/thread-group:opacity-100 focus-visible:opacity-100 motion-reduce:transition-none"
        aria-label={m.thread_group_new_thread({ name: group.name })}
        title={m.thread_group_new_thread({ name: group.name })}
        action={createInGroup}
      >
        <PlusIcon aria-hidden />
      </Button>
      <ThreadGroupMenu group={group} threads={threads} open={menuOpen} onOpenChange={setMenuOpen} />
    </div>
  )
}

function ThreadGroupMenu({
  group,
  threads,
  open,
  onOpenChange,
}: {
  group: ThreadGroup
  threads: ReadonlyArray<Thread>
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [state, update] = useThreadGroups()
  const index = state.groups.findIndex((candidate) => candidate.id === group.id)
  const [editing, setEditing] = useState(false)
  const assignedThreads = useThreads(
    useShallow((threadsState) =>
      Object.values(threadsState.byId).filter(
        (thread) => thread.status !== "archived" && state.groupOf[thread.id] === group.id,
      ),
    ),
  )
  const unpinned = assignedThreads.filter((thread) => thread.pinnedAt === null)
  const pinned = assignedThreads.filter((thread) => thread.pinnedAt !== null)
  const settleable = threads.filter((thread) => !isThreadBusy(thread.status) && thread.settledAt === null)

  const pinAll = async () => {
    try {
      const updated = await Promise.all(
        unpinned.map((thread) => callPromise("threads.update", { id: thread.id, pinned: true })),
      )
      updated.forEach(useThreads.getState().upsert)
    } catch (cause) {
      toast.error(m.sidebar_pin_failed({ message: errorMessage(cause) }))
    }
  }

  const unpinAll = async () => {
    try {
      const updated = await Promise.all(
        pinned.map((thread) => callPromise("threads.update", { id: thread.id, pinned: false })),
      )
      updated.forEach(useThreads.getState().upsert)
    } catch (cause) {
      toast.error(m.sidebar_unpin_failed({ message: errorMessage(cause) }))
    }
  }

  const settleAll = async () => {
    try {
      const updated = await Promise.all(
        settleable.map((thread) => callPromise("threads.settle", { threadId: thread.id })),
      )
      updated.forEach(useThreads.getState().upsert)
    } catch (cause) {
      toast.error(m.sidebar_settle_failed({ message: errorMessage(cause) }))
    }
  }

  return (
    <>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              className="opacity-0 group-hover/thread-group:opacity-100 group-data-[menu-open=true]/thread-group:opacity-100 focus:opacity-100"
              aria-label={m.thread_group_actions({ name: group.name })}
            />
          }
        >
          <MoreIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem onClick={() => startTransition(() => setEditing(true))}>
            <PencilIcon aria-hidden />
            {m.thread_group_rename()}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {unpinned.length > 0 && (
            <DropdownMenuItem onClick={() => void pinAll()}>
              <PinIcon aria-hidden />
              {m.thread_group_pin_all()}
            </DropdownMenuItem>
          )}
          {pinned.length > 0 && (
            <DropdownMenuItem onClick={() => void unpinAll()}>
              <UnpinIcon aria-hidden />
              {m.thread_group_unpin_all()}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem disabled={settleable.length === 0} onClick={() => void settleAll()}>
            <CheckIcon aria-hidden />
            {m.thread_group_settle_all()}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={index <= 0}
            onClick={() => void update((next) => moveThreadGroup(next, group.id, -1))}
          >
            <ArrowUpIcon aria-hidden />
            {m.thread_group_move_up()}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={index === state.groups.length - 1}
            onClick={() => void update((next) => moveThreadGroup(next, group.id, 1))}
          >
            <ArrowDownIcon aria-hidden />
            {m.thread_group_move_down()}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={() => void update((next) => deleteThreadGroup(next, group.id))}
          >
            <TrashIcon aria-hidden />
            {m.thread_group_ungroup()}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ThreadGroupDialog
        name={group.name}
        color={group.color}
        open={editing}
        onOpenChange={setEditing}
        onSubmit={({ name, color }) =>
          void update((next) => setThreadGroupColor(renameThreadGroup(next, group.id, name), group.id, color))
        }
      />
    </>
  )
}

const monthFormats = new Map<string, Intl.DateTimeFormat>()

function monthFormat(locale: string, withYear: boolean) {
  const key = `${locale} ${withYear}`
  let format = monthFormats.get(key)
  if (!format) {
    format = new Intl.DateTimeFormat(locale, withYear ? { month: "long", year: "numeric" } : { month: "long" })
    monthFormats.set(key, format)
  }
  return format
}

function dayLabel(bucket: DayBucket, now: number) {
  switch (bucket.kind) {
    case "today":
      return m.sidebar_day_today()
    case "yesterday":
      return m.sidebar_day_yesterday()
    case "week":
      return m.sidebar_day_previous_week()
    case "month":
      return m.sidebar_day_previous_month()
    case "older":
      return monthFormat(getLocale(), bucket.year !== new Date(now).getFullYear()).format(
        new Date(bucket.year, bucket.month),
      )
  }
}

function DayHeading({ label }: { label: string }) {
  return <h3 className="mx-2 px-2.5 pt-2 pb-0.5 text-xs text-sidebar-meta">{label}</h3>
}

const isFullList = (query: Query) => query === ""

function useHiddenEnvironments(projects: ReadonlyArray<Project>) {
  const environments = sidebarEnvironments(projects, useClouds())
  const filter = useUi((state) => state.sidebarEnvironmentFilter)
  return { environments, hidden: hiddenEnvironmentIds(environments, filter) }
}

function useFilteredProjects(projects: ReadonlyArray<Project>) {
  const { hidden } = useHiddenEnvironments(projects)
  const ids = useUi((state) => state.sidebarProjectIds)
  return filterSidebarProjects(projects, hidden, ids)
}

function SidebarFilterMenu() {
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => [])
  const { environments, hidden } = useHiddenEnvironments(projects)
  const ids = useUi((state) => state.sidebarProjectIds)
  const setIds = useUi((state) => state.setSidebarProjectIds)
  const picked = new Set(ids)
  const shownGroups = groupProjects(projects).filter((group) =>
    group.projects.some((project) => !hidden.has(environmentOf(project))),
  )
  const projectsPicked = shownGroups.some((group) => group.projects.some((project) => picked.has(project.id)))
  const active = hidden.size > 0 || projectsPicked
  const Icon = active ? FilterFillIcon : FilterIcon

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.sidebar_filter_menu()}
            data-active={active}
            className="data-[active=true]:bg-sidebar-accent data-[active=true]:text-sidebar-accent-foreground"
          />
        }
      >
        <Icon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {environments.length > 1 && <EnvironmentFilterItems environments={environments} />}
        <DropdownMenuGroup>
          {environments.length > 1 && <DropdownMenuLabel>{m.sidebar_projects()}</DropdownMenuLabel>}
          <DropdownMenuItem disabled={!projectsPicked} onClick={() => setIds([])}>
            {m.sidebar_filter_all_projects()}
          </DropdownMenuItem>
          {environments.length <= 1 && <DropdownMenuSeparator />}
          {shownGroups.map((group) => (
            <DropdownMenuCheckboxItem
              key={group.key}
              checked={isGroupPicked(group, ids)}
              onCheckedChange={(checked) => setIds(pickProjectGroup(ids, group, checked))}
            >
              <ProjectIcon projectId={group.projects[0].id} />
              <span className="truncate">{projectName(group.projects[0])}</span>
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function EnvironmentFilterItems({ environments }: { environments: ReadonlyArray<SidebarEnvironment> }) {
  const clouds = useClouds()
  const filter = useUi((state) => state.sidebarEnvironmentFilter)
  const setFilter = useUi((state) => state.setSidebarEnvironmentFilter)
  const picked = pickedEnvironmentIds(filter, environments)
  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel>{m.sidebar_filter_environments()}</DropdownMenuLabel>
        <DropdownMenuItem disabled={picked.size === 0} onClick={() => setFilter({ ...filter, environmentIds: [] })}>
          {m.sidebar_filter_all_environments()}
        </DropdownMenuItem>
        {environments.map(({ id, cloud }) => {
          const EnvironmentIcon =
            cloud === undefined ? LaptopIcon : cloud.status === "connected" ? CloudIcon : CloudOffIcon
          return (
            <DropdownMenuCheckboxItem
              key={id ?? ""}
              checked={picked.has(id)}
              onCheckedChange={(checked) => setFilter(pickEnvironment(filter, id, checked))}
            >
              <EnvironmentIcon aria-hidden className="text-muted-foreground" />
              <span className="truncate">{environmentName(id, clouds)}</span>
              {cloud !== undefined && cloud.status !== "connected" && (
                <span className="ms-auto shrink-0 text-xs text-muted-foreground">{statusLabel[cloud.status]()}</span>
              )}
            </DropdownMenuCheckboxItem>
          )
        })}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem
        checked={filter.hideOffline}
        onCheckedChange={(hideOffline) => setFilter({ ...filter, hideOffline })}
      >
        {m.sidebar_filter_hide_offline()}
      </DropdownMenuCheckboxItem>
      <DropdownMenuSeparator />
    </>
  )
}

interface ProjectListProps {
  readonly query: Query
  readonly onAddProject: () => void
  readonly focusAfterDelete: RefObject<HTMLElement | null>
}

const projectListMotion = listMotionPausedWhile(() => useUi.getState().sidebarQuery !== "")

function ProjectList({ query, onAddProject, focusAfterDelete }: ProjectListProps) {
  const projects = useAtomValue(projectsAtom)
  const refresh = useAtomRefresh(projectsAtom)
  const [listRef] = useAutoAnimate<HTMLUListElement>(projectListMotion)
  const groups = groupProjects(useFilteredProjects(AsyncResult.getOrElse(projects, () => [])))
  const draftTitles = useDraftTitles()
  const shownKeys = useThreads(
    useShallow((state) =>
      groups
        .filter(
          (group) =>
            isFullList(query) ||
            projectThreads(state, group.projects, query).length > 0 ||
            writtenDrafts(state.drafts, draftTitles, group.projects, query).length > 0,
        )
        .map((group) => group.key),
    ),
  )
  const shown = groups.filter((group) => shownKeys.includes(group.key))
  const [sidebarGroups] = useSidebarGroups()
  const { grouped, ungrouped } = arrangeRows(shown, sidebarGroups)
  const projectRow = (group: Group, nested = false) => (
    <ProjectGroup key={group.key} group={group} query={query} nested={nested} focusAfterDelete={focusAfterDelete} />
  )
  const groupItems = (group: SidebarGroup, rows: ReadonlyArray<Group>) => {
    const open = !group.collapsed || query !== ""
    const header = <GroupHeader key={group.id} group={group} open={open} />
    if (!open) return [header]
    if (rows.length === 0) {
      return [
        header,
        <li key={`${group.id}-empty`} className="px-3.5 py-1 text-xs text-muted-foreground">
          {m.sidebar_group_empty()}
        </li>,
      ]
    }
    return [header, ...rows.map((row) => projectRow(row, true))]
  }
  const items = [
    ...grouped
      .filter(({ rows }) => isFullList(query) || rows.length > 0)
      .flatMap(({ group, rows }) => groupItems(group, rows)),
    ...ungrouped.map((row) => projectRow(row)),
  ]

  return AsyncResult.builder(projects)
    .onInitial(() => <p className="animate-reveal px-3 py-2 text-xs text-muted-foreground">{m.sidebar_loading()}</p>)
    .onSuccess((list) => (
      <>
        {list.every((project) => project.kind !== "folder") && (
          <div className="flex flex-col items-start gap-2 px-3 py-4">
            <p className="text-sm font-medium">{m.sidebar_empty_title()}</p>
            <p className="text-xs text-muted-foreground">{m.sidebar_empty_hint()}</p>
            <Button variant="outline" size="sm" onClick={onAddProject}>
              <FolderAddIcon aria-hidden />
              {m.sidebar_add_project()}
            </Button>
          </div>
        )}
        <ul ref={listRef} className="flex flex-col gap-0.5 px-2">
          {shown.length === 0 && (
            <li className="px-1.5 py-2 text-xs text-muted-foreground">{m.sidebar_no_matches()}</li>
          )}
          {items}
        </ul>
      </>
    ))
    .orElse(() => (
      <div role="alert" className="flex flex-col items-start gap-2 px-3 py-2">
        <p className="text-xs text-destructive">{m.sidebar_load_failed()}</p>
        <Button variant="outline" size="xs" onClick={refresh}>
          {m.sidebar_retry()}
        </Button>
      </div>
    ))
}

interface GroupHeaderProps {
  readonly group: SidebarGroup
  readonly open: boolean
}

function GroupHeader({ group, open }: GroupHeaderProps) {
  const [, update] = useSidebarGroups()
  const [menuOpen, setMenuOpen] = useState(false)

  return (
    <li className="pt-1">
      <div
        data-menu-open={menuOpen}
        onContextMenu={(event) => {
          event.preventDefault()
          setMenuOpen(true)
        }}
        className="group/sidebar-group flex items-center gap-0.5 rounded-md"
      >
        <button
          type="button"
          aria-expanded={open}
          aria-label={m.sidebar_group_toggle({ group: group.name })}
          // oxlint-disable-next-line hinacode/no-async-on-click
          onClick={() => void update((state) => setGroupCollapsed(state, group.id, open))}
          className="group/trigger flex min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 py-1 text-left text-xs font-medium text-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <ChevronRightIcon
            aria-hidden
            className="size-4 shrink-0 transition-transform group-aria-expanded/trigger:rotate-90 motion-reduce:transition-none"
          />
          <span className="truncate" title={group.name}>
            {group.name}
          </span>
        </button>
        <GroupMenu group={group} open={menuOpen} onOpenChange={setMenuOpen} />
      </div>
    </li>
  )
}

interface GroupMenuProps {
  readonly group: SidebarGroup
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}

function GroupMenu({ group, open, onOpenChange }: GroupMenuProps) {
  const [state, update] = useSidebarGroups()
  const index = state.groups.findIndex((candidate) => candidate.id === group.id)
  const [renaming, setRenaming] = useState(false)

  return (
    <>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              className="opacity-0 group-hover/sidebar-group:opacity-100 group-data-[menu-open=true]/sidebar-group:opacity-100 focus:opacity-100"
              aria-label={m.sidebar_group_actions({ group: group.name })}
            />
          }
        >
          <MoreIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem onClick={() => startTransition(() => setRenaming(true))}>
            <PencilIcon aria-hidden />
            {m.sidebar_group_rename()}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={index <= 0} onClick={() => void update((next) => moveGroup(next, group.id, -1))}>
            <ArrowUpIcon aria-hidden />
            {m.sidebar_group_move_up()}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={index === state.groups.length - 1}
            onClick={() => void update((next) => moveGroup(next, group.id, 1))}
          >
            <ArrowDownIcon aria-hidden />
            {m.sidebar_group_move_down()}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => void update((next) => deleteGroup(next, group.id))}>
            <TrashIcon aria-hidden />
            {m.sidebar_group_delete()}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <GroupNameDialog
        name={group.name}
        open={renaming}
        onOpenChange={setRenaming}
        onSubmit={(name) => void update((next) => renameGroup(next, group.id, name))}
      />
    </>
  )
}

interface ProjectGroupProps {
  readonly group: Group
  readonly query: Query
  readonly nested: boolean
  readonly focusAfterDelete: RefObject<HTMLElement | null>
}

function ProjectGroup({ group, query, nested, focusAfterDelete }: ProjectGroupProps) {
  const { projects } = group
  const [first] = projects
  const navigate = useNavigate()
  const newThread = (project: Project) => void startThread(project, navigate)
  const newThreadButtonRef = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const open = useUi((state) => !state.collapsedProjects.includes(group.key))
  const setProjectOpen = useUi((state) => state.setProjectOpen)
  const threads: ReadonlyArray<Thread> = useThreads(useShallow((state) => projectThreads(state, projects, query)))
  const hasActiveThreads = useThreads(
    (state) => selectProjectThreads(...projects.map((project) => project.id))(state).length > 0,
  )
  const drafts = useWrittenDrafts(projects, query)
  const cloud = useCloud(environmentOf(first))
  const cloudMarkId = useId()

  return (
    <li className={nested ? "pl-2" : undefined}>
      <Collapsible open={open || query !== ""} onOpenChange={(next) => setProjectOpen(group.key, next)}>
        <div
          data-menu-open={menuOpen}
          onContextMenu={(event) => {
            event.preventDefault()
            setMenuOpen(true)
          }}
          className="group/project flex items-center gap-0.5 rounded-md hover:bg-sidebar-accent data-[menu-open=true]:bg-sidebar-accent"
        >
          <CollapsibleTrigger
            data-stale={isStale(cloud)}
            className="group/trigger flex min-w-0 flex-1 items-center gap-1.5 rounded-md p-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring data-[stale=true]:text-muted-foreground"
            aria-label={m.sidebar_toggle_project({ project: projectName(first) })}
            aria-describedby={cloud && cloudMarkId}
          >
            <ChevronRightIcon
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open/trigger:rotate-90 motion-reduce:transition-none"
            />
            {cloud ? (
              <CloudMark cloud={cloud} id={cloudMarkId} className="size-4" />
            ) : first.kind === "chats" ? (
              <ChatIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            ) : first.kind === "bot" ? (
              <RobotIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            ) : (
              <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate font-medium" title={first.rootPath}>
              {projectName(first)}
            </span>
          </CollapsibleTrigger>
          <NewThreadButton projects={projects} buttonRef={newThreadButtonRef} onNewThread={newThread} />
          {first.kind !== "chats" && (
            <ProjectMenu
              rowKey={group.key}
              projects={projects}
              open={menuOpen}
              onOpenChange={setMenuOpen}
              onNewThread={newThread}
              focusAfterDelete={focusAfterDelete}
            />
          )}
        </div>
        <CollapsibleContent>
          <SidebarThreadList
            group={group.key}
            threads={threads}
            reorderable={isFullList(query)}
            showEmptyHint={isFullList(query) && !hasActiveThreads && drafts.length === 0}
            newThreadButtonRef={newThreadButtonRef}
            className="pl-5.5"
          />
          {drafts.length > 0 && <DraftRows drafts={drafts} className="pl-5.5" />}
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

interface NewThreadButtonProps {
  readonly projects: Group["projects"]
  readonly buttonRef: RefObject<HTMLButtonElement | null>
  readonly onNewThread: (project: Project) => void
}

function NewThreadButton({ projects, buttonRef, onNewThread }: NewThreadButtonProps) {
  const clouds = useClouds()
  const project =
    projects.find((member) => !isStale(clouds.find((cloud) => cloud.id === environmentOf(member)))) ?? projects[0]
  return (
    <Button
      ref={buttonRef}
      variant="ghost"
      size="icon-xs"
      className="opacity-0 group-hover/project:opacity-100 group-data-[menu-open=true]/project:opacity-100 focus:opacity-100"
      aria-label={m.sidebar_new_thread_in({ project: projectName(project) })}
      onClick={() => onNewThread(project)}
    >
      <PlusIcon aria-hidden />
    </Button>
  )
}

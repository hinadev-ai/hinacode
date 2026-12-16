import {
  Accessibility,
  type Draggable,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  KeyboardSensor,
  PointerActivationConstraints,
  PointerSensor,
} from "@dnd-kit/dom"
import { isSortable } from "@dnd-kit/dom/sortable"
import { move } from "@dnd-kit/helpers"
import { DragDropProvider } from "@dnd-kit/react"
import { useSortable } from "@dnd-kit/react/sortable"
import { useAtomValue } from "@effect/atom-react"
import { Link } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  memo,
  startTransition,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react"
import { flushSync } from "react-dom"
import { RiGitMergeLine } from "react-icons/ri"
import { toast } from "sonner"
import { isThreadBusy, type PullRequestLink, type Thread, type Worktree } from "../../shared/domain.ts"
import { type RowState, rowEmphasis, rowState, rowStatusIndicator } from "../../shared/threadStatus.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { toIcon } from "../lib/indicators.ts"
import { formatElapsed } from "../lib/relativeTime.ts"
import { formatSnoozeTime } from "../lib/snooze.ts"
import { nestChildren } from "../lib/threadTree.ts"
import { pullRequestDetail, type RowDetail, rowDetail } from "../lib/rowDetail.ts"
import {
  askingThreadsAtom,
  callPromise,
  currentBranchAtom,
  type EnvironmentId,
  projectsAtom,
  pullRequestAttentionAtom,
} from "../lib/rpc.ts"
import { type Cloud, isStale, useCloud, useThreadEnvironment } from "../lib/environments.ts"
import { cn } from "../lib/utils.ts"
import { useNow } from "../lib/useNow.ts"
import { m } from "../paraglide/messages.js"
import { getLocale } from "../paraglide/runtime.js"
import { useBackgroundTasks } from "../stores/backgroundTasks.ts"
import { useActivity } from "../stores/activity.ts"
import { hasContent, useDrafts } from "../stores/drafts.ts"
import { usePullRequests } from "../stores/pullRequests.ts"
import { lastActivity, useThreads } from "../stores/threads.ts"
import { useUi } from "../stores/ui.ts"
import { SidebarRow, SidebarRowPresence } from "./SidebarRowMotion.tsx"
import { useUnseen } from "../stores/unseen.ts"
import { threadTab, useWorkspaceTabs } from "../stores/workspaceTabs.ts"
import { ProjectIcon } from "./ProjectIcon.tsx"
import { ThreadProviderIcon } from "./ProviderIcon.tsx"
import { SidebarPullRequests } from "./SidebarPullRequests.tsx"
import { LiveDuration, ThreadHoverCard } from "./ThreadHoverCard.tsx"
import { useActiveWorktree } from "./ArchiveDialog.tsx"
import { ThreadMenu, ThreadTitleInput, useSnoozedUntil, useThreadMenu } from "./ThreadMenu.tsx"
import { CloudMark } from "./CloudMark.tsx"
import { Button } from "./ui/button.tsx"
import {
  CheckIcon,
  EyeIcon,
  GripIcon,
  type IconComponent,
  MoreIcon,
  BranchIcon,
  CloseIcon,
  SnoozeIcon,
  UnarchiveIcon,
  CheckCircleIcon,
  FeedbackIcon,
  HourglassIcon,
  QuestionIcon,
  WarningIcon,
  XCircleIcon,
} from "@hinacode/icons"
import { projectNameOf } from "../lib/projectName.ts"

type DragDropPlugins = NonNullable<ComponentProps<typeof DragDropProvider>["plugins"]>

const titleOf = (id: unknown) => useThreads.getState().byId[String(id)]?.title ?? ""

const position = (source: Draggable) => ({
  position: String((isSortable(source) ? source.index : 0) + 1),
  total: String([...(source.manager?.registry.draggables ?? [])].length),
})

const accessibility = () =>
  Accessibility.configure({
    screenReaderInstructions: { draggable: m.sidebar_drag_instructions() },
    announcements: {
      dragstart: ({ operation: { source } }: DragStartEvent) =>
        source && m.sidebar_drag_start({ title: titleOf(source.id) }),
      dragover: ({ operation: { source } }: DragOverEvent) =>
        source && m.sidebar_drag_over({ title: titleOf(source.id), ...position(source) }),
      dragend: ({ operation: { source }, canceled }: DragEndEvent) => {
        if (!source) return undefined
        if (canceled) return m.sidebar_drag_cancel({ title: titleOf(source.id) })
        return m.sidebar_drag_end({ title: titleOf(source.id), ...position(source) })
      },
    },
  })

const plugins: DragDropPlugins = (defaults) => [
  ...defaults.filter((plugin) => plugin !== Accessibility),
  accessibility(),
]

const sensors = [
  PointerSensor.configure({
    activatorElements: (source) => [source.element],
    activationConstraints: (event) =>
      event.pointerType === "touch"
        ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
        : [new PointerActivationConstraints.Distance({ value: 4 })],
    preventActivation: (event, source) =>
      event.target instanceof Element &&
      !source.handle?.contains(event.target) &&
      event.target.closest("button, input, a[target]") !== null,
  }),
  KeyboardSensor,
]

interface SidebarThreadListProps {
  readonly group: string
  readonly threads: ReadonlyArray<Thread>
  readonly reorderable: boolean
  readonly showProject?: boolean
  readonly showEmptyHint?: boolean
  readonly newThreadButtonRef?: RefObject<HTMLButtonElement | null>
  readonly className?: string
  readonly pageSize?: number
}

export function SidebarThreadList({
  group,
  threads,
  reorderable,
  showProject = false,
  showEmptyHint = false,
  newThreadButtonRef,
  className = "",
  pageSize = Number.POSITIVE_INFINITY,
}: SidebarThreadListProps) {
  const firstRowRef = useRef<HTMLAnchorElement>(null)
  const focusAfterRemoval = () => firstRowRef.current ?? newThreadButtonRef?.current ?? null
  const filtering = useUi((state) => state.sidebarQuery !== "")
  const [dragging, setDragging] = useState(false)
  const DROP_ANIMATION_MS = 300
  const [reorderError, setReorderError] = useState<string | null>(null)
  const entries = nestChildren(threads)
  const [shownCount, setShownCount] = useState(pageSize)
  const shownEntries = entries.slice(0, shownCount)

  const save = async (ordered: ReadonlyArray<Thread>) => {
    const moved = ordered.flatMap((thread, index) =>
      thread.sortIndex === index ? [] : [{ ...thread, sortIndex: index }],
    )
    const { upsert } = useThreads.getState()
    flushSync(() => moved.forEach(upsert))
    try {
      const saved = await Promise.all(
        moved.map((thread) => callPromise("threads.update", { id: thread.id, sortIndex: thread.sortIndex })),
      )
      saved.forEach(upsert)
      setReorderError(null)
    } catch (cause) {
      threads.forEach(upsert)
      setReorderError(errorMessage(cause))
    }
  }

  return (
    <>
      <DragDropProvider
        plugins={plugins}
        sensors={sensors}
        onDragStart={() => setDragging(true)}
        onDragEnd={(event) => {
          if (!event.canceled)
            void save(
              move(
                entries.map((entry) => entry.thread),
                event,
              ),
            )
          // FIXME: dnd-kit still plays its drop animation here, and a layout glide on top slides the row twice
          setTimeout(() => setDragging(false), DROP_ANIMATION_MS)
        }}
      >
        <ul className={cn("flex flex-col gap-1", className)}>
          {threads.length === 0 && showEmptyHint && (
            <li className="px-1.5 py-1 text-xs text-muted-foreground">{m.sidebar_no_threads()}</li>
          )}
          <SidebarRowPresence placements={placementsOf("", shownEntries)} still={filtering || dragging}>
            {shownEntries.map(({ thread, nested }, index) => (
              <ThreadRow
                key={thread.id}
                thread={thread}
                nested={nested}
                index={index}
                group={group}
                reorderable={reorderable && !nested}
                showProject={showProject}
                showActivity={false}
                linkRef={index === 0 ? firstRowRef : undefined}
                focusAfterRemoval={focusAfterRemoval}
              />
            ))}
          </SidebarRowPresence>
        </ul>
      </DragDropProvider>
      {shownCount < entries.length && (
        <NextPageSentinel
          key={shownCount}
          onReached={() => startTransition(() => setShownCount((count) => count + pageSize))}
        />
      )}
      {reorderError && (
        <p role="alert" className="px-1.5 py-1 text-xs text-destructive">
          {m.sidebar_reorder_failed({ message: reorderError })}
        </p>
      )}
    </>
  )
}

const NEXT_PAGE_MARGIN = "400px"

function NextPageSentinel({ onReached }: { readonly onReached: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const handleReached = useEffectEvent(onReached)
  useEffect(() => {
    if (!ref.current) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) handleReached()
      },
      { rootMargin: NEXT_PAGE_MARGIN, scrollMargin: NEXT_PAGE_MARGIN },
    )
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  return <div ref={ref} aria-hidden className="h-px" />
}

export const THREAD_DRAG_MIME = "application/x-hinacode-thread-ids"

export interface ThreadSelectionOptions {
  readonly range: boolean
  readonly orderedIds: ReadonlyArray<string>
}

export interface TurnSection {
  readonly key: string
  readonly group: string
  readonly heading?: ReactNode
  readonly headingClassName?: string
  readonly threads: ReadonlyArray<Thread>
  readonly flat?: boolean
  readonly showActivity?: boolean
  readonly empty?: ReactNode
  readonly divided?: boolean
  readonly drafts?: ReadonlyArray<{ readonly thread: Thread; readonly title: string }>
  readonly projectNames?: ReadonlyMap<string, string>
  readonly accentColor?: string
}

export function TurnList({
  sections,
  className,
  selectedIds,
  onSelectThread,
}: {
  sections: ReadonlyArray<TurnSection>
  className: string
  selectedIds?: ReadonlySet<string>
  onSelectThread?: (threadId: string, options: ThreadSelectionOptions) => void
}) {
  const firstRowRef = useRef<HTMLAnchorElement>(null)
  const filtering = useUi((state) => state.sidebarQuery !== "")
  const entriesOf = (section: TurnSection) =>
    section.flat ? section.threads.map((thread) => ({ thread, nested: false })) : nestChildren(section.threads)
  const allEntries = sections.flatMap((section) => entriesOf(section))
  const firstThread = allEntries[0]?.thread
  const orderedIds = allEntries.map((entry) => entry.thread.id)
  const focusFirstRow = () => firstRowRef.current
  return (
    <DragDropProvider>
      <ul className={cn("flex flex-col gap-1", className)}>
        <SidebarRowPresence
          placements={sections.flatMap((section) => placementsOf(section.key, entriesOf(section)))}
          still={filtering}
        >
          {sections.flatMap((section) => [
            ...(section.divided
              ? [
                  <SidebarRow key={`divider-${section.key}`} aria-hidden>
                    <div className="-mx-2 my-2 border-t border-sidebar-border" />
                  </SidebarRow>,
                ]
              : []),
            ...(section.heading !== undefined
              ? [
                  <SidebarRow key={`heading-${section.key}`} className={cn("-mx-2", section.headingClassName)}>
                    {section.heading}
                  </SidebarRow>,
                ]
              : []),
            ...(section.threads.length === 0 && section.empty !== undefined
              ? [
                  <SidebarRow key={`empty-${section.key}`} className="px-2.5 pb-1 text-xs text-sidebar-meta">
                    {section.empty}
                  </SidebarRow>,
                ]
              : []),
            ...(section.drafts ?? []).map(({ thread, title }) => (
              <DraftRow
                key={`draft-${thread.id}`}
                thread={thread}
                title={title}
                project={section.projectNames?.get(thread.projectId) ?? null}
              />
            )),
            ...entriesOf(section).map(({ thread, nested }, index) => (
              <ThreadRow
                key={thread.id}
                thread={thread}
                nested={nested}
                index={index}
                group={section.group}
                reorderable={false}
                showProject
                showActivity={section.showActivity ?? false}
                accentColor={section.accentColor}
                selected={selectedIds?.has(thread.id) ?? false}
                selectedIds={selectedIds}
                orderedIds={orderedIds}
                onSelectThread={onSelectThread}
                linkRef={thread === firstThread ? firstRowRef : undefined}
                focusAfterRemoval={focusFirstRow}
              />
            )),
          ])}
        </SidebarRowPresence>
      </ul>
    </DragDropProvider>
  )
}

const placementsOf = (section: string, entries: ReadonlyArray<{ readonly thread: Thread }>) =>
  entries.map((entry) => ({ id: entry.thread.id, section }))

export const READY_GROUP = "ready"
export const SETTLED_GROUP = "settled"
export const ARCHIVED_GROUP = "archived"

const rowClassName =
  "group/thread relative rounded-lg text-sidebar-title transition-colors duration-100 hover:bg-sidebar-row-hover hover:text-sidebar-foreground hover:[--sidebar-meta:var(--sidebar-meta-raised)] has-[a[data-status=active]]:bg-sidebar-row-selected has-[a[data-status=active]]:text-sidebar-foreground has-[a[data-status=active]]:[--sidebar-meta:var(--sidebar-meta-raised)] data-[dimmed=true]:not-hover:not-has-[a[data-status=active]]:text-sidebar-title-read data-[dragging=true]:bg-sidebar-row-selected data-[dragging=true]:opacity-80 data-[emphasis=working]:not-hover:not-has-[a[data-status=active]]:text-sidebar-meta data-[emphasis=working]:not-has-[a[data-status=active]]:not-hover:not-focus-within:opacity-60 data-[menu-open=true]:bg-sidebar-row-hover data-[menu-open=true]:text-sidebar-foreground data-[native-dragging=true]:opacity-50 data-[nested=true]:ms-3.5 data-[selected=true]:bg-working/10 data-[selected=true]:ring-1 data-[selected=true]:ring-working/50 data-[selected=true]:ring-inset data-[stale=true]:data-[emphasis=resting]:text-sidebar-meta motion-reduce:transition-none"
const rowLinkClassName =
  "flex items-center gap-2 rounded-lg px-2.5 pt-1.75 pb-1.5 outline-none [grid-area:1/1] group-data-[show-project=true]/thread:pt-1 after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-sidebar-ring data-[reorderable=true]:cursor-grab"
const rowActionsClassName =
  "pointer-events-none relative mr-1.5 flex items-center gap-0.5 self-center justify-self-end rounded-md bg-sidebar-row-hover opacity-0 transition-opacity duration-100 [grid-area:1/1] group-hover/thread:pointer-events-auto group-hover/thread:opacity-100 group-has-[a:focus-visible]/thread:pointer-events-auto group-has-[a:focus-visible]/thread:opacity-100 group-has-[a[data-status=active]]/thread:bg-sidebar-row-selected group-data-[menu-open=true]/thread:pointer-events-auto group-data-[menu-open=true]/thread:opacity-100 before:pointer-events-none before:absolute before:inset-y-0 before:right-full before:w-6 before:bg-linear-to-l before:from-sidebar-row-hover before:to-transparent group-has-[a[data-status=active]]/thread:before:from-sidebar-row-selected focus-within:pointer-events-auto focus-within:opacity-100 has-[[data-popup-open]]:pointer-events-auto has-[[data-popup-open]]:opacity-100 motion-reduce:transition-none [@media(hover:none)]:pointer-events-none"

interface DraftRowsProps {
  readonly drafts: ReadonlyArray<{ readonly thread: Thread; readonly title: string }>
  readonly className: string
}

export function DraftRows({ drafts, className }: DraftRowsProps) {
  return (
    <ul className={cn("flex flex-col gap-1", className)}>
      {drafts.map(({ thread, title }) => (
        <DraftRow key={thread.id} thread={thread} title={title} project={null} />
      ))}
    </ul>
  )
}

function ProjectLine({ project, projectId, trailing }: { project: string; projectId: string; trailing: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 px-2.5 pt-1.5 text-xs text-sidebar-meta">
      <ProjectIcon projectId={projectId} letterOf={project} className="size-3.5" />
      <span className="min-w-0 truncate" title={project}>
        {project}
      </span>
      <span className="ms-auto shrink-0 ps-2">{trailing}</span>
    </div>
  )
}

function DraftRow({ thread, title, project }: { thread: Thread; title: string; project: string | null }) {
  const discard = () => {
    const discarded = useDrafts.getState().take(thread.id)
    toast(m.sidebar_unsent_discarded(), {
      action: { label: m.common_undo(), onClick: () => useDrafts.getState().restore(thread.id, discarded) },
    })
  }

  return (
    <SidebarRow data-emphasis="resting" data-show-project={project !== null} className={rowClassName}>
      {project !== null && (
        <ProjectLine
          project={project}
          projectId={thread.projectId}
          trailing={<ThreadProviderIcon provider={thread.provider} model={thread.model} className="size-3" />}
        />
      )}
      <div className="grid grid-cols-1">
        <Link
          to="/thread/$threadId"
          params={{ threadId: thread.id }}
          draggable={false}
          aria-description={m.sidebar_thread_draft()}
          className={rowLinkClassName}
        >
          <span dir="auto" className="min-w-0 flex-1 truncate text-left text-sm" title={title}>
            {title}
          </span>
          {project === null && (
            <span aria-hidden className="flex shrink-0 items-center gap-2 text-xs text-sidebar-meta">
              {m.sidebar_thread_draft()}
              <ThreadProviderIcon provider={thread.provider} model={thread.model} className="size-3" />
            </span>
          )}
        </Link>
        <div data-row-actions className={rowActionsClassName}>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.sidebar_unsent_discard_label({ title })}
            title={m.sidebar_unsent_discard()}
            onClick={discard}
          >
            <CloseIcon aria-hidden />
          </Button>
        </div>
      </div>
    </SidebarRow>
  )
}

interface ThreadRowProps {
  readonly thread: Thread
  readonly nested: boolean
  readonly index: number
  readonly group: string
  readonly reorderable: boolean
  readonly showProject: boolean
  readonly showActivity: boolean
  readonly accentColor?: string
  readonly selected?: boolean
  readonly selectedIds?: ReadonlySet<string>
  readonly orderedIds?: ReadonlyArray<string>
  readonly onSelectThread?: (threadId: string, options: ThreadSelectionOptions) => void
  readonly linkRef: RefObject<HTMLAnchorElement | null> | undefined
  readonly focusAfterRemoval: () => HTMLElement | null
}

// oxlint-disable-next-line hinacode/no-manual-memo
const ThreadRow = memo(function ThreadRow({
  thread,
  nested,
  index,
  group,
  reorderable,
  showProject,
  showActivity,
  accentColor,
  selected = false,
  selectedIds,
  orderedIds,
  onSelectThread,
  linkRef,
  focusAfterRemoval,
}: ThreadRowProps) {
  const { ref, handleRef, isDragSource } = useSortable({ id: thread.id, index, group, disabled: !reorderable })
  const menu = useThreadMenu(thread, {
    settled: group === SETTLED_GROUP || thread.settledAt !== null,
    focusAfterRemoval,
  })
  const [nativeDragging, setNativeDragging] = useState(false)
  const worktree = useActiveWorktree(thread)
  const environment = useThreadEnvironment(thread.id)
  const cloud = useCloud(environment)
  const busy = isThreadBusy(thread.status)
  const state = useThreadRowState(thread)
  const dimmed = showProject && rowEmphasis[state] === "resting"
  const meta = useThreadMeta(thread, showProject)
  const rowCloud = showProject ? cloud : undefined
  const hasMeta = meta.project !== null || rowCloud !== undefined || meta.links.length > 0
  const detail = useRowDetail(thread, state, showActivity, showProject)
  const branch = useThreadBranch(thread, worktree)
  const drafted = useDrafts((drafts) => {
    const draft = drafts.byThreadId[thread.id]
    return draft !== undefined && hasContent(draft)
  })
  const when = drafted ? (
    m.sidebar_thread_draft()
  ) : state === "running" && thread.updatedAt !== "" ? (
    <LiveDuration since={thread.updatedAt} />
  ) : (
    <ActivityTime {...meta} />
  )

  const draggable = reorderable && menu.mode !== "renaming" && !menu.reopenable
  const nativeDraggable = !reorderable && menu.mode !== "renaming" && !menu.reopenable
  const hoverSuppressed = menu.open || menu.mode !== "idle" || isDragSource || nativeDragging
  const rowElRef = useRef<HTMLLIElement | null>(null)
  const attachRow = (node: HTMLLIElement | null) => {
    rowElRef.current = node
    if (!draggable) return undefined
    ref(node)
    return () => ref(null)
  }

  useEffect(() => {
    const node = rowElRef.current
    if (!node) return
    const clearDndAttributes = () => {
      node.removeAttribute("aria-disabled")
      node.removeAttribute("aria-describedby")
      node.removeAttribute("role")
      node.removeAttribute("tabindex")
      node.removeAttribute("aria-roledescription")
      node.removeAttribute("aria-pressed")
      node.removeAttribute("aria-grabbed")
    }
    if (!draggable) clearDndAttributes()
    return clearDndAttributes
  }, [draggable])

  return (
    <SidebarRow
      // FIXME: dnd-kit marks a handleless row as a button, which reads as disabled without a handle
      ref={attachRow}
      data-dragging={isDragSource}
      data-native-dragging={nativeDragging}
      data-selected={selected}
      data-menu-open={menu.open || menu.mode === "delete"}
      data-emphasis={rowEmphasis[state]}
      data-dimmed={dimmed}
      data-show-project={meta.project !== null}
      data-nested={nested}
      data-stale={isStale(cloud)}
      onPointerEnter={(event) => scrollTitle(event.currentTarget)}
      onPointerLeave={(event) => stopTitle(event.currentTarget)}
      className={rowClassName}
    >
      {accentColor !== undefined && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-1.5 inset-s-0.5 w-0.5 rounded-full opacity-70"
          style={{ backgroundColor: accentColor }}
        />
      )}
      {meta.project !== null && <ProjectLine project={meta.project} projectId={thread.projectId} trailing={when} />}
      {menu.mode === "renaming" ? (
        <ThreadTitleInput
          thread={thread}
          onDone={menu.finishRename}
          className="px-2.5 pt-1.75 pb-1.5 group-data-[show-project=true]/thread:pt-1"
          inputClassName="-ml-1.5 h-5.5 rounded-sm px-1.5 py-0 text-[0.9375rem]"
        />
      ) : (
        <div className="grid grid-cols-1">
          <ThreadHoverCard
            thread={thread}
            state={state}
            statusIcon={<StatusIndicator state={state} />}
            statusLabel={statusIcons[state]?.label() ?? null}
            project={meta.projectName}
            branch={branch}
            detail={detail}
            links={meta.links}
            environment={environment}
            pinned={menu.pinned}
            archived={menu.archived}
            reopenable={menu.reopenable}
            suppressed={hoverSuppressed}
            onTogglePin={menu.togglePin}
            onSettle={menu.settle}
            onReopen={menu.reopen}
            trigger={
              <Link
                ref={linkRef}
                to="/thread/$threadId"
                params={{ threadId: thread.id }}
                draggable={nativeDraggable}
                aria-description={drafted ? m.sidebar_thread_draft() : undefined}
                onClick={(event) => {
                  if (onSelectThread === undefined) return
                  if (!event.metaKey && !event.ctrlKey && !event.shiftKey) return
                  event.preventDefault()
                  event.stopPropagation()
                  onSelectThread(thread.id, { range: event.shiftKey, orderedIds: orderedIds ?? [] })
                }}
                onDragStart={(event) => {
                  if (!nativeDraggable) return
                  const dragIds = selected && selectedIds && selectedIds.size > 0 ? [...selectedIds] : [thread.id]
                  event.dataTransfer.setData(THREAD_DRAG_MIME, JSON.stringify(dragIds))
                  event.dataTransfer.effectAllowed = "move"
                  startTransition(() => setNativeDragging(true))
                }}
                onDragEnd={() => {
                  if (nativeDragging) startTransition(() => setNativeDragging(false))
                }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  menu.setOpen(true)
                }}
                onAuxClick={(event) => {
                  if (event.button !== 1) return
                  event.preventDefault()
                  useWorkspaceTabs.getState().open(threadTab(thread.id), { activate: false })
                }}
                data-reorderable={reorderable}
                className={rowLinkClassName}
              >
                <span
                  dir="auto"
                  className="min-w-0 flex-1 truncate text-left text-sm group-hover/thread:text-clip group-data-[emphasis=attention]/thread:font-medium"
                  title={thread.title}
                >
                  <span data-title-text className="group-hover/thread:inline-block">
                    {thread.title}
                  </span>
                </span>
                <StatusIndicator state={state} />
                {meta.project === null && (
                  <span aria-hidden className="flex shrink-0 items-center gap-2 text-xs text-sidebar-meta">
                    <span className="min-w-8 text-end cjk:min-w-10">{when}</span>
                    <ThreadProviderIcon provider={meta.provider} model={meta.model} className="size-3" />
                  </span>
                )}
              </Link>
            }
          />
          <div data-row-actions className={rowActionsClassName}>
            {menu.reopenable ? (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.sidebar_thread_unarchive_label({ title: thread.title })}
                title={m.sidebar_thread_unarchive()}
                action={menu.reopen}
              >
                <UnarchiveIcon aria-hidden />
              </Button>
            ) : (
              <>
                {reorderable && (
                  <Button
                    ref={handleRef}
                    variant="ghost"
                    size="icon-xs"
                    aria-label={m.sidebar_thread_reorder({ title: thread.title })}
                    aria-roledescription={m.sidebar_thread_reorder_role()}
                    data-reorder-handle
                    className="cursor-grab not-focus-visible:sr-only"
                  >
                    <GripIcon aria-hidden />
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.snooze_label({ title: thread.title })}
                  title={m.sidebar_thread_snooze()}
                  onClick={() => useUi.getState().setSnoozeThreadId(thread.id)}
                >
                  <SnoozeIcon aria-hidden className="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.sidebar_thread_settle_label({ title: thread.title })}
                  title={m.sidebar_thread_settle()}
                  disabled={busy}
                  action={menu.settle}
                >
                  <CheckIcon aria-hidden className="size-4" />
                </Button>
              </>
            )}
            <ThreadMenu
              thread={thread}
              menu={menu}
              align="end"
              deleteSide="right"
              trigger={
                <Button variant="ghost" size="icon-xs" aria-label={m.sidebar_thread_actions({ title: thread.title })} />
              }
            >
              <MoreIcon aria-hidden />
            </ThreadMenu>
          </div>
        </div>
      )}
      {hasMeta && (
        <ThreadMeta
          links={meta.links}
          threadId={thread.id}
          cloud={rowCloud}
          environment={environment}
          detail={detail}
          ledger={meta.project === null ? null : { provider: meta.provider, model: meta.model, branch }}
        />
      )}
    </SidebarRow>
  )
})

const awaiting = toIcon(rowStatusIndicator.awaiting_approval)

const statusIcons: Partial<Record<RowState, { label: () => string; Icon: IconComponent; className: string }>> = {
  running: { label: m.thread_status_running, ...toIcon(rowStatusIndicator.running) },
  background: { label: m.thread_status_background, ...toIcon(rowStatusIndicator.background) },
  awaiting_approval: {
    label: m.thread_status_awaiting_approval,
    Icon: QuestionIcon,
    className: `${awaiting.className} after:absolute after:inset-0.5 after:animate-attention after:rounded-full after:border after:border-current after:[animation-fill-mode:forwards] motion-reduce:after:hidden`,
  },
  needs_you: { label: m.thread_status_needs_you, ...toIcon(rowStatusIndicator.needs_you), Icon: QuestionIcon },
  interrupted: { label: m.thread_status_interrupted, ...toIcon(rowStatusIndicator.interrupted) },
  limited: { label: m.thread_status_limited, ...toIcon(rowStatusIndicator.limited), Icon: HourglassIcon },
  unseen_completed: {
    label: m.thread_status_unseen_completed,
    ...toIcon(rowStatusIndicator.unseen_completed),
    Icon: CheckCircleIcon,
  },
  unseen_failed: {
    label: m.thread_status_unseen_failed,
    ...toIcon(rowStatusIndicator.unseen_failed),
    Icon: WarningIcon,
  },
  pr_conflicting: {
    label: m.thread_status_pr_conflicting,
    ...toIcon(rowStatusIndicator.pr_conflicting),
    Icon: RiGitMergeLine,
  },
  pr_checksFailing: {
    label: m.thread_status_pr_checks_failing,
    ...toIcon(rowStatusIndicator.pr_checksFailing),
    Icon: XCircleIcon,
  },
  pr_changesRequested: {
    label: m.thread_status_pr_changes_requested,
    ...toIcon(rowStatusIndicator.pr_changesRequested),
    Icon: FeedbackIcon,
  },
}

const usePullRequestAttention = (thread: Thread) => {
  const environment = useThreadEnvironment(thread.id)
  const links = usePullRequests((state) => state.byThreadId[thread.id]) ?? noLinks
  return useAtomValue(
    pullRequestAttentionAtom(
      environment,
      links.map((link) => link.url),
    ),
  )
}

export function useThreadRowState(thread: Thread): RowState {
  return rowState(
    thread.status,
    useBackgroundTasks((state) => (state.byThreadId[thread.id]?.length ?? 0) > 0),
    useUnseen((unseen) => unseen.byThreadId[thread.id]),
    usePullRequestAttention(thread),
    useAtomValue(askingThreadsAtom).has(thread.id),
  )
}

const useRowDetail = (thread: Thread, state: RowState, showActivity: boolean, inLedger: boolean) => {
  const attention = usePullRequestAttention(thread)
  const line = useActivity((activity) => activity.byThreadId[thread.id])
  const now = useNow()
  if (!inLedger) return pullRequestDetail(attention)
  return rowDetail({ state, line, limit: thread.usageLimit, attention, showActivity, now, locale: getLocale() })
}

const useThreadBranch = (thread: Thread, worktree: Worktree | undefined) => {
  const root = AsyncResult.getOrElse(useAtomValue(currentBranchAtom(thread.projectId)), () => "")
  const worksInRoot = thread.worktreeId === null && thread.status !== "archived"
  return worksInRoot ? root : (worktree?.branch ?? "")
}

export function StatusIndicator({ state }: { state: RowState }): ReactNode {
  const status = statusIcons[state]
  if (!status) return null
  const { label, Icon, className } = status
  return (
    <span title={label()} className={cn("relative flex shrink-0 items-center", className)}>
      <Icon aria-hidden className="size-3.5" />
      <span className="sr-only">{label()}</span>
    </span>
  )
}

function useThreadMeta(thread: Thread, showProject: boolean) {
  const links = usePullRequests((state) => state.byThreadId[thread.id]) ?? noLinks
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => [])
  const resolvedProject = projectNameOf(projects, thread.projectId) ?? null
  return {
    project: showProject ? resolvedProject : null,
    projectName: resolvedProject,
    links,
    provider: thread.provider,
    model: thread.model,
    updatedAt: lastActivity(thread),
    snoozedUntil: useSnoozedUntil(thread),
  }
}

const noLinks: ReadonlyArray<PullRequestLink> = []

function ThreadMeta({
  links,
  threadId,
  cloud,
  environment,
  detail,
  ledger,
}: {
  links: ReadonlyArray<PullRequestLink>
  threadId: string
  cloud: Cloud | undefined
  environment: EnvironmentId
  detail: RowDetail | null
  ledger: { readonly provider: Thread["provider"]; readonly model: string; readonly branch: string } | null
}) {
  const watching = links.some((link) => link.watch !== null)
  return (
    <div className="flex min-h-5.75 min-w-0 items-center gap-2 px-2.5 pb-1.5 text-xs text-sidebar-meta">
      {cloud && ledger === null && <CloudMark cloud={cloud} className="size-3" />}
      {links.length > 0 && <SidebarPullRequests threadId={threadId} links={links} environment={environment} />}
      {watching && (
        <span title={m.sidebar_watching()} className="flex shrink-0">
          <EyeIcon aria-hidden className="size-3" />
          <span className="sr-only">{m.sidebar_watching()}</span>
        </span>
      )}
      {detail ? (
        <span title={detail.text} className={cn("min-w-0 truncate", detail.code && "font-mono")}>
          {detail.text}
        </span>
      ) : (
        ledger &&
        links.length === 0 &&
        ledger.branch !== "" && (
          <span title={ledger.branch} className="flex min-w-0 items-center gap-1.5">
            <BranchIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{ledger.branch}</span>
          </span>
        )
      )}
      {ledger && (
        <span className="ms-auto flex min-w-0 shrink-0 items-center gap-2 ps-2">
          {cloud && (
            <span className="flex max-w-20 min-w-0 items-center gap-1" title={cloud.name}>
              <CloudMark cloud={cloud} className="size-3" />
              <span className="truncate">{cloud.name}</span>
            </span>
          )}
          <ThreadProviderIcon provider={ledger.provider} model={ledger.model} className="size-3" />
        </span>
      )}
    </div>
  )
}

const TITLE_SCROLL_DELAY_MS = 400
const TITLE_SCROLL_PX_PER_S = 60

const titleText = (row: HTMLElement) => row.querySelector<HTMLElement>("[data-title-text]")

function scrollTitle(row: HTMLElement) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return
  requestAnimationFrame(() => {
    const text = titleText(row)
    const box = text?.parentElement
    if (!text || !box || !row.matches(":hover")) return
    const overflow = text.offsetWidth - box.clientWidth + coveredByActions(row, box)
    if (overflow <= 0) return
    const distance = getComputedStyle(box).direction === "rtl" ? overflow : -overflow
    text.animate([{ transform: "translateX(0)" }, { transform: `translateX(${distance}px)` }], {
      duration: (overflow / TITLE_SCROLL_PX_PER_S) * 1000,
      delay: TITLE_SCROLL_DELAY_MS,
      easing: "linear",
      fill: "forwards",
    })
  })
}

function coveredByActions(row: HTMLElement, box: HTMLElement) {
  const actions = row.querySelector("[data-row-actions]")
  if (!actions) return 0
  return Math.max(0, box.getBoundingClientRect().right - actions.getBoundingClientRect().left)
}

function stopTitle(row: HTMLElement) {
  for (const animation of titleText(row)?.getAnimations() ?? []) animation.cancel()
}

function ActivityTime({ updatedAt, snoozedUntil }: { updatedAt: string; snoozedUntil: string | null }) {
  return snoozedUntil === null ? <LastActive updatedAt={updatedAt} /> : <WakeTime snoozedUntil={snoozedUntil} />
}

function LastActive({ updatedAt }: { updatedAt: string }) {
  const now = useNow()
  const locale = getLocale()
  return (
    <time
      dateTime={updatedAt}
      title={new Date(updatedAt).toLocaleString(locale, { dateStyle: "long", timeStyle: "short" })}
      className="tabular-nums"
    >
      {formatElapsed(updatedAt, now, locale)}
    </time>
  )
}

function WakeTime({ snoozedUntil }: { snoozedUntil: string }) {
  const now = useNow()
  const locale = getLocale()
  const time = formatSnoozeTime(new Date(snoozedUntil), new Date(now), locale)
  return (
    <time
      dateTime={snoozedUntil}
      title={m.sidebar_snoozed_until({ time })}
      className="flex items-center gap-1 tabular-nums"
    >
      <SnoozeIcon aria-hidden className="size-3" />
      <span className="sr-only">{m.sidebar_snoozed_until({ time })}</span>
      <span aria-hidden>{time}</span>
    </time>
  )
}

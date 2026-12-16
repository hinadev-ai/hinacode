import { useAtomValue } from "@effect/atom-react"
import { BranchIcon, CheckCircleIcon, FolderIcon, PlusIcon, PulseIcon, WarningIcon } from "@hinacode/icons"
import { useNavigate } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import type { ReactNode } from "react"
import { RiGitPullRequestLine, RiLayoutColumnLine } from "react-icons/ri"
import { useShallow } from "zustand/react/shallow"
import { defaultClientSettings, type Project, type PullRequestLink, type Thread } from "../../shared/domain.ts"
import { type PullRequestAttention, type RowState, rowState } from "../../shared/threadStatus.ts"
import { environmentOf } from "../lib/environments.ts"
import { mostUrgentRowState, partitionInboxByStatus, sortInboxThreads } from "../lib/inboxSort.ts"
import { projectName, projectNameOf } from "../lib/projectName.ts"
import { formatElapsed } from "../lib/relativeTime.ts"
import { rowDetail } from "../lib/rowDetail.ts"
import { askingThreadsAtom, clientSettingsAtom, pullRequestAttentionsAtom } from "../lib/rpc.ts"
import { startThread } from "../lib/startThread.ts"
import { partitionByThreadGroups, threadGroupColorVar } from "../lib/threadGroups.ts"
import { useNow } from "../lib/useNow.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { getLocale } from "../paraglide/runtime.js"
import { type ThreadLine, useActivity } from "../stores/activity.ts"
import { useBackgroundTasks } from "../stores/backgroundTasks.ts"
import { usePullRequests } from "../stores/pullRequests.ts"
import { useSending } from "../stores/sending.ts"
import { lastActivity, selectAwakeThreads, useThreads } from "../stores/threads.ts"
import { type InboxFilter, useUi } from "../stores/ui.ts"
import { useUnseen } from "../stores/unseen.ts"
import { useWorkspaceTabs } from "../stores/workspaceTabs.ts"
import { useWorktrees } from "../stores/worktrees.ts"
import { MachineApprovalNotices } from "./CloudNotice.tsx"
import { ProjectIcon } from "./ProjectIcon.tsx"
import { ThreadProviderIcon, providerLabel } from "./ProviderIcon.tsx"
import { Button } from "./ui/button.tsx"

const noLinks: ReadonlyArray<PullRequestLink> = []
const RECENT_LIMIT = 6

const openInbox = (filter: InboxFilter) => {
  const ui = useUi.getState()
  if (!ui.sidebarOpen) ui.toggleSidebar()
  ui.setSidebarTab("inbox")
  ui.setInboxFilter(filter)
}

const openProjectsSidebar = () => {
  const ui = useUi.getState()
  if (!ui.sidebarOpen) ui.toggleSidebar()
  ui.setSidebarTab("threads")
}

const dotClass = (state: RowState): string => {
  switch (state) {
    case "running":
    case "background":
      return "animate-working-dot bg-working motion-reduce:animate-none"
    case "needs_you":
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
      return "bg-muted-foreground/40"
  }
}

const cardAccentBorder = (state: RowState): string => {
  switch (state) {
    case "running":
    case "background":
      return "border-working/30 hover:border-working/50"
    case "needs_you":
    case "awaiting_approval":
    case "interrupted":
    case "limited":
    case "pr_conflicting":
    case "pr_checksFailing":
    case "pr_changesRequested":
      return "border-attention/35 hover:border-attention/60"
    case "unseen_failed":
      return "border-destructive/35 hover:border-destructive/60"
    case "unseen_completed":
      return "border-success/35 hover:border-success/60"
    case "idle":
    case "draft":
    case "archived":
      return "border-border hover:border-foreground/20"
  }
}

const statusFallbackLabel = (state: RowState): string | null => {
  switch (state) {
    case "running":
      return m.thread_status_running()
    case "background":
      return m.thread_status_background()
    case "needs_you":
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

export interface MissionControlProps {
  readonly projects: ReadonlyArray<Project>
  readonly hasProjects: boolean
  readonly newThreadLabel: ReactNode
  readonly addProjectLabel: ReactNode
  readonly onNewThread: () => void
  readonly onAddProject: () => void
}

export function MissionControl({
  projects,
  hasProjects,
  newThreadLabel,
  addProjectLabel,
  onNewThread,
  onAddProject,
}: MissionControlProps) {
  const navigate = useNavigate()
  const now = useNow()
  const locale = getLocale()
  const awakeThreads = useThreads(useShallow(selectAwakeThreads(now)))
  const unseen = useUnseen((state) => state.byThreadId)
  const background = useBackgroundTasks((state) => state.byThreadId)
  const sending = useSending((state) => state.threadIds)
  const linksByThread = usePullRequests((state) => state.byThreadId)
  const activityByThread = useActivity((state) => state.byThreadId)
  const worktreesById = useWorktrees((state) => state.byId)
  const clientSettings = AsyncResult.getOrElse(useAtomValue(clientSettingsAtom), () => defaultClientSettings)

  const lookups = awakeThreads.map((thread) => {
    const project = projects.find((candidate) => candidate.id === thread.projectId)
    return [environmentOf(project), (linksByThread[thread.id] ?? noLinks).map((link) => link.url)] as const
  })
  const prAttentions = useAtomValue(pullRequestAttentionsAtom(lookups))
  const asking = useAtomValue(askingThreadsAtom)

  const stateById = new Map<string, RowState>()
  const prAttentionById = new Map<string, PullRequestAttention | undefined>()
  const linkedPrUrls = new Set<string>()

  awakeThreads.forEach((thread, index) => {
    const prAttention = prAttentions[index]
    prAttentionById.set(thread.id, prAttention)
    const state = rowState(
      thread.status,
      (background[thread.id]?.length ?? 0) > 0 || sending.has(thread.id),
      unseen[thread.id],
      prAttention,
      asking.has(thread.id),
    )
    stateById.set(thread.id, state)
    for (const link of linksByThread[thread.id] ?? noLinks) linkedPrUrls.add(link.url)
  })

  const stateOf = (thread: Thread): RowState => stateById.get(thread.id) ?? thread.status
  const sorted = sortInboxThreads(awakeThreads, stateOf, "priority")
  const { attention, working, ready } = partitionInboxByStatus(sorted, stateOf)
  const recentThreads = ready.toSorted((a, b) => lastActivity(b).localeCompare(lastActivity(a))).slice(0, RECENT_LIMIT)
  const { grouped: rawGroups } = partitionByThreadGroups(sorted, clientSettings.threadGroups)
  const visibleGroups = rawGroups.filter(({ threads }) => threads.length > 0)

  const openThread = (threadId: string) => {
    void navigate({ to: "/thread/$threadId", params: { threadId } })
  }

  const openInSplit = (targetId: string) => {
    const workspace = useWorkspaceTabs.getState()
    const recent = useUi.getState().recentThreadIds
    const openOther = workspace.tabs.find((tab) => tab.kind === "thread" && tab.threadId !== targetId)
    const primaryId =
      (openOther?.kind === "thread" ? openOther.threadId : undefined) ??
      recent.find((id) => id !== targetId && id in useThreads.getState().byId) ??
      awakeThreads.find((candidate) => candidate.id !== targetId)?.id
    if (primaryId !== undefined) {
      workspace.openSplit(targetId)
      void navigate({ to: "/thread/$threadId", params: { threadId: primaryId } })
      return
    }
    openThread(targetId)
  }

  const launchProject = (project: Project) => {
    void startThread(project, navigate)
  }

  const allQuiet = attention.length === 0 && working.length === 0

  return (
    <div className="@container/mc flex min-h-0 flex-1 scrollbar-gutter-auto flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 py-7">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground">
              {m.mission_control_title()}
            </h1>
            <p className="text-sm text-balance text-muted-foreground">{m.mission_control_subtitle()}</p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {hasProjects && (
              <Button size="default" onClick={onNewThread}>
                {newThreadLabel}
              </Button>
            )}
            <Button size="default" variant={hasProjects ? "outline" : "default"} onClick={onAddProject}>
              {addProjectLabel}
            </Button>
          </div>
        </header>

        <MachineApprovalNotices className="flex w-full flex-col text-left" />

        <section className="grid grid-cols-2 gap-3 @2xl/mc:grid-cols-4">
          <KpiTile
            label={m.mission_control_kpi_attention()}
            count={attention.length}
            icon={<WarningIcon aria-hidden className="size-4" />}
            accent={attention.length > 0 ? "attention" : "neutral"}
            onClick={() => openInbox("attention")}
          />
          <KpiTile
            label={m.mission_control_kpi_working()}
            count={working.length}
            icon={<PulseIcon aria-hidden className="size-4" />}
            accent={working.length > 0 ? "working" : "neutral"}
            pulsing={working.length > 0}
            onClick={() => openInbox("working")}
          />
          <KpiTile
            label={m.mission_control_kpi_prs()}
            count={linkedPrUrls.size}
            icon={<RiGitPullRequestLine aria-hidden className="size-4" />}
            accent={linkedPrUrls.size > 0 ? "pr" : "neutral"}
            onClick={() => openInbox("prs")}
          />
          <KpiTile
            label={m.mission_control_kpi_projects()}
            count={projects.length}
            icon={<FolderIcon aria-hidden className="size-4" />}
            accent="neutral"
            onClick={openProjectsSidebar}
          />
        </section>

        {allQuiet && (
          <div className="flex items-center gap-3 rounded-xl border border-border bg-muted/35 px-4 py-3.5 text-sm text-muted-foreground">
            <CheckCircleIcon aria-hidden className="size-4 shrink-0 text-success" />
            <span>{m.mission_control_all_clear()}</span>
          </div>
        )}

        {attention.length > 0 && (
          <MissionSection title={m.mission_control_needs_you()} count={attention.length} tone="attention">
            <div className="grid grid-cols-1 gap-3 @2xl/mc:grid-cols-2">
              {attention.map((thread) => (
                <MissionThreadCard
                  key={thread.id}
                  thread={thread}
                  rowState={stateOf(thread)}
                  prAttention={prAttentionById.get(thread.id)}
                  links={linksByThread[thread.id] ?? noLinks}
                  line={activityByThread[thread.id]}
                  projectName={projectNameOf(projects, thread.projectId)}
                  branch={branchOf(thread, worktreesById)}
                  now={now}
                  locale={locale}
                  onOpen={() => openThread(thread.id)}
                  onSplit={() => openInSplit(thread.id)}
                />
              ))}
            </div>
          </MissionSection>
        )}

        {working.length > 0 && (
          <MissionSection title={m.mission_control_working()} count={working.length} tone="working">
            <div className="grid grid-cols-1 gap-3 @2xl/mc:grid-cols-2">
              {working.map((thread) => (
                <MissionThreadCard
                  key={thread.id}
                  thread={thread}
                  rowState={stateOf(thread)}
                  prAttention={prAttentionById.get(thread.id)}
                  links={linksByThread[thread.id] ?? noLinks}
                  line={activityByThread[thread.id]}
                  projectName={projectNameOf(projects, thread.projectId)}
                  branch={branchOf(thread, worktreesById)}
                  now={now}
                  locale={locale}
                  showModel
                  onOpen={() => openThread(thread.id)}
                  onSplit={() => openInSplit(thread.id)}
                />
              ))}
            </div>
          </MissionSection>
        )}

        {visibleGroups.length > 0 && (
          <MissionSection title={m.mission_control_groups()} count={visibleGroups.length} tone="neutral">
            <div className="grid grid-cols-1 gap-3 @xl/mc:grid-cols-2 @3xl/mc:grid-cols-3">
              {visibleGroups.map(({ group, threads }) => {
                const urgent = mostUrgentRowState(threads.map(stateOf))
                const top = threads[0]!
                return (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => openThread(top.id)}
                    className="group relative flex flex-col gap-2 overflow-hidden rounded-xl border border-border bg-background p-3.5 text-left transition-colors duration-150 hover:border-foreground/20 hover:bg-muted/35 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
                  >
                    <span
                      aria-hidden
                      style={{ backgroundColor: threadGroupColorVar[group.color] }}
                      className="absolute inset-y-0 left-0 w-1"
                    />
                    <div className="flex items-center justify-between gap-2 pl-1.5">
                      <span className="truncate text-sm font-medium text-foreground">{group.name}</span>
                      <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                        <span aria-hidden className={cn("size-2 rounded-full", dotClass(urgent))} />
                        {threads.length}
                      </span>
                    </div>
                    <p className="truncate pl-1.5 text-xs text-muted-foreground">
                      {top.title || m.mobile_notify_untitled()}
                    </p>
                  </button>
                )
              })}
            </div>
          </MissionSection>
        )}

        {recentThreads.length > 0 && (
          <MissionSection title={m.mission_control_recent()} count={recentThreads.length} tone="neutral">
            <div className="grid grid-cols-1 gap-3 @2xl/mc:grid-cols-2">
              {recentThreads.map((thread) => (
                <MissionThreadCard
                  key={thread.id}
                  thread={thread}
                  rowState={stateOf(thread)}
                  prAttention={prAttentionById.get(thread.id)}
                  links={linksByThread[thread.id] ?? noLinks}
                  line={activityByThread[thread.id]}
                  projectName={projectNameOf(projects, thread.projectId)}
                  branch={branchOf(thread, worktreesById)}
                  now={now}
                  locale={locale}
                  onOpen={() => openThread(thread.id)}
                  onSplit={() => openInSplit(thread.id)}
                />
              ))}
            </div>
          </MissionSection>
        )}

        {projects.length > 0 && (
          <MissionSection title={m.mission_control_projects()} count={projects.length} tone="neutral">
            <div className="flex flex-wrap gap-2">
              {projects.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  onClick={() => launchProject(project)}
                  className="group inline-flex max-w-60 items-center gap-2 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors duration-150 hover:border-foreground/25 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
                >
                  <ProjectIcon projectId={project.id} letterOf={projectName(project)} className="size-4" />
                  <span className="truncate">{projectName(project)}</span>
                  <PlusIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
                  />
                </button>
              ))}
            </div>
          </MissionSection>
        )}
      </div>
    </div>
  )
}

const branchOf = (
  thread: Thread,
  worktreesById: Readonly<Record<string, { readonly status: string; readonly branch: string }>>,
): string | null => {
  if (!thread.worktreeId) return null
  const worktree = worktreesById[thread.worktreeId]
  return worktree && worktree.status !== "removed" && worktree.branch !== "" ? worktree.branch : null
}

function KpiTile({
  label,
  count,
  icon,
  accent,
  pulsing = false,
  onClick,
}: {
  readonly label: string
  readonly count: number
  readonly icon: ReactNode
  readonly accent: "attention" | "working" | "pr" | "neutral"
  readonly pulsing?: boolean
  readonly onClick: () => void
}) {
  const borderClass =
    accent === "attention"
      ? "border-attention/40 bg-attention/5 hover:border-attention/60"
      : accent === "working"
        ? "border-working/40 bg-working/5 hover:border-working/60"
        : accent === "pr"
          ? "border-pr-open/35 bg-pr-open/5 hover:border-pr-open/55"
          : "border-border bg-background hover:border-foreground/20 hover:bg-muted/35"

  const iconClass =
    accent === "attention"
      ? "text-attention"
      : accent === "working"
        ? "text-working"
        : accent === "pr"
          ? "text-pr-open"
          : "text-muted-foreground"

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex flex-col gap-2 rounded-xl border p-3.5 text-left transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none",
        borderClass,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-muted-foreground">{label}</span>
        <span className={cn("flex items-center gap-1.5", iconClass)}>
          {pulsing && (
            <span
              aria-hidden
              className="size-2 animate-working-dot rounded-full bg-working motion-reduce:animate-none"
            />
          )}
          {icon}
        </span>
      </div>
      <span className="font-heading text-2xl font-semibold text-foreground tabular-nums">{count}</span>
    </button>
  )
}

function MissionSection({
  title,
  count,
  tone,
  children,
}: {
  readonly title: string
  readonly count: number
  readonly tone: "attention" | "working" | "neutral"
  readonly children: ReactNode
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        {tone === "working" && (
          <span aria-hidden className="size-2 animate-working-dot rounded-full bg-working motion-reduce:animate-none" />
        )}
        {tone === "attention" && <span aria-hidden className="size-2 rounded-full bg-attention" />}
        <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h2>
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground tabular-nums">
          {count}
        </span>
      </div>
      {children}
    </section>
  )
}

function MissionThreadCard({
  thread,
  rowState: state,
  prAttention,
  links,
  line,
  projectName: project,
  branch,
  now,
  locale,
  showModel = false,
  onOpen,
  onSplit,
}: {
  readonly thread: Thread
  readonly rowState: RowState
  readonly prAttention: PullRequestAttention | undefined
  readonly links: ReadonlyArray<PullRequestLink>
  readonly line: ThreadLine | undefined
  readonly projectName: string | undefined
  readonly branch: string | null
  readonly now: number
  readonly locale: string
  readonly showModel?: boolean
  readonly onOpen: () => void
  readonly onSplit: () => void
}) {
  const detail = rowDetail({
    state,
    line,
    limit: thread.usageLimit,
    attention: prAttention,
    showActivity: true,
    now,
    locale,
  })
  const detailText = detail?.text ?? statusFallbackLabel(state)
  const elapsed = formatElapsed(lastActivity(thread), now, locale)

  return (
    <article
      className={cn(
        "flex flex-col justify-between gap-3 rounded-xl border bg-background p-3.5 transition-colors duration-150 motion-reduce:transition-none",
        cardAccentBorder(state),
      )}
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dotClass(state))} />
            <h3 className="truncate text-sm font-medium text-foreground">
              {thread.title || m.mobile_notify_untitled()}
            </h3>
          </div>
          {elapsed && <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">{elapsed}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
          <ThreadProviderIcon provider={thread.provider} model={thread.model} className="size-3.5" />
          {project && <span className="max-w-36 truncate">{project}</span>}
          {branch && (
            <span className="inline-flex max-w-40 items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 font-mono text-foreground/80">
              <BranchIcon aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{branch}</span>
            </span>
          )}
          {showModel && (
            <span className="max-w-36 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-foreground/80">
              {thread.model || providerLabel[thread.provider]()}
            </span>
          )}
          {links.length > 0 && (
            <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 font-medium text-foreground tabular-nums">
              <RiGitPullRequestLine aria-hidden className="size-3 text-pr-open" />
              {links.length}
            </span>
          )}
        </div>
        {detailText && (
          <p className={cn("truncate text-xs text-muted-foreground", detail?.code && "font-mono")}>{detailText}</p>
        )}
      </div>
      <div className="flex items-center justify-end gap-1.5 border-t border-border/60 pt-2.5">
        <Button size="xs" variant="ghost" onClick={onSplit}>
          <RiLayoutColumnLine aria-hidden className="size-3.5" />
          {m.mission_control_split()}
        </Button>
        <Button size="xs" variant="outline" onClick={onOpen}>
          {m.mission_control_open()}
        </Button>
      </div>
    </article>
  )
}

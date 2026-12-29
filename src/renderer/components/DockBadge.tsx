import { detectPlatform } from "@tanstack/react-hotkeys"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { useEffect, useState, useSyncExternalStore } from "react"
import { toast } from "sonner"
import { useShallow } from "zustand/react/shallow"
import { isProjectArchived, threadFolder, type TrayThreadItem } from "../../shared/domain.ts"
import { type ProjectIconId, projectIconId } from "../../shared/projectIcons.ts"
import { projectIconImage } from "../lib/projectIconImage.ts"
import { needsAttention, rowEmphasis, rowState } from "../../shared/threadStatus.ts"
import { environmentOf } from "../lib/environments.ts"
import { errorMessage, toastError } from "../lib/errorMessage.ts"
import { notify, showSystemNotification } from "../lib/notify.ts"
import { rowDetail } from "../lib/rowDetail.ts"
import {
  callPromise,
  onPushEvent,
  pipelineAttentionCountAtom,
  projectsAtom,
  pullRequestAttentionsAtom,
} from "../lib/rpc.ts"
import { inBrowser } from "../lib/runtime.ts"
import {
  dismissThreadNotification,
  inlineQuestion,
  MAX_DETAIL_CHARS,
  openThread,
  truncate,
} from "../lib/threadNotifications.ts"
import { threadTitle } from "../lib/threadTitle.ts"
import { createTraySync, type TraySummary } from "../lib/traySync.ts"
import { useNow } from "../lib/useNow.ts"
import { m } from "../paraglide/messages.js"
import { router } from "../router.tsx"
import { useActivity } from "../stores/activity.ts"
import { useBackgroundTasks } from "../stores/backgroundTasks.ts"
import { hasContent, useDrafts } from "../stores/drafts.ts"
import { useLocale } from "../stores/locale.ts"
import { usePullRequests } from "../stores/pullRequests.ts"
import {
  isStartedByBot,
  lastActivity,
  selectAwakeThreads,
  selectOpenableThread,
  useThreads,
} from "../stores/threads.ts"
import { useUnseen } from "../stores/unseen.ts"
import { useWorktrees } from "../stores/worktrees.ts"

const MAX_TRAY_ATTENTION = 8
const MAX_TRAY_WORKING = 5
const SNOOZE_ONE_HOUR_MS = 60 * 60 * 1000

const subscribeToRouter = (listener: () => void) => router.subscribe("onResolved", listener)
const getRouterPathname = () => router.state.location.pathname

const threadIdFromPathname = (pathname: string): string | null => {
  const match = /^\/thread\/([^/]+)/.exec(pathname)
  if (!match?.[1]) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

interface TrayRow extends Omit<TrayThreadItem, "icon"> {
  readonly projectIcon: ProjectIconId | null
}

const withImage = async ({ projectIcon, ...item }: TrayRow): Promise<TrayThreadItem> => {
  if (projectIcon === null || detectPlatform() !== "mac") return item
  try {
    return { ...item, icon: await projectIconImage(projectIcon) }
  } catch {
    return item
  }
}

const useTraySummary = (): TraySummary<TrayRow> => {
  const now = useNow()
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => [])
  const archivedIds = new Set(projects.filter(isProjectArchived).map(({ id }) => id))
  const awake = useThreads(
    useShallow((state) =>
      selectAwakeThreads(now)(state).filter(
        (thread) => !archivedIds.has(thread.projectId) && !isStartedByBot(state, archivedIds, thread),
      ),
    ),
  )
  const unseen = useUnseen((state) => state.byThreadId)
  const background = useBackgroundTasks((state) => state.byThreadId)
  const activity = useActivity((state) => state.byThreadId)
  const links = usePullRequests((state) => state.byThreadId)
  const locale = useLocale((state) => state.locale)
  const projectById = new Map(projects.map((project) => [project.id, project]))
  const threads = awake.filter((thread) => thread.settledAt === null)
  const pullRequests = useAtomValue(
    pullRequestAttentionsAtom(
      threads.map((thread) => [
        environmentOf(projectById.get(thread.projectId)),
        (links[thread.id] ?? []).map((link) => link.url),
      ]),
    ),
  )

  const attentionRows: Array<{ readonly activity: string; readonly item: TrayRow }> = []
  const workingRows: Array<{ readonly activity: string; readonly item: TrayRow }> = []

  for (let index = 0; index < threads.length; index++) {
    const thread = threads[index]!
    const state = rowState(
      thread.status,
      (background[thread.id]?.length ?? 0) > 0,
      unseen[thread.id],
      pullRequests[index],
    )
    const emphasis = rowEmphasis[state]
    if (emphasis !== "attention" && emphasis !== "working") continue
    const detail =
      rowDetail({
        state,
        line: activity[thread.id],
        limit: thread.usageLimit,
        attention: pullRequests[index],
        showActivity: true,
        now,
        locale,
      })?.text ?? null
    const project = projectById.get(thread.projectId)
    const entry = {
      activity: lastActivity(thread),
      item: {
        id: thread.id,
        title: thread.title,
        project: project?.name ?? "",
        status: emphasis,
        detail,
        projectIcon: project?.kind === "bot" ? projectIconId(project) : null,
      } satisfies TrayRow,
    }
    if (needsAttention(state)) attentionRows.push(entry)
    else workingRows.push(entry)
  }

  attentionRows.sort((a, b) => b.activity.localeCompare(a.activity))
  workingRows.sort((a, b) => b.activity.localeCompare(a.activity))

  const items: ReadonlyArray<TrayRow> = [
    ...attentionRows.slice(0, MAX_TRAY_ATTENTION).map((row) => row.item),
    ...workingRows.slice(0, MAX_TRAY_WORKING).map((row) => row.item),
  ]

  return {
    attentionCount: attentionRows.length,
    runningCount: workingRows.length,
    items,
  }
}

export function useInboxCount() {
  const now = useNow()
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => [])
  const archivedIds = new Set(projects.filter(isProjectArchived).map(({ id }) => id))
  const awake = useThreads(
    useShallow((state) =>
      selectAwakeThreads(now)(state).filter(
        (thread) => !archivedIds.has(thread.projectId) && !isStartedByBot(state, archivedIds, thread),
      ),
    ),
  )
  const unseen = useUnseen((state) => state.byThreadId)
  const background = useBackgroundTasks((state) => state.byThreadId)
  const links = usePullRequests((state) => state.byThreadId)
  const projectById = new Map(projects.map((project) => [project.id, project]))
  const threads = awake.filter((thread) => {
    if (thread.settledAt !== null) return false
    const project = projectById.get(thread.projectId)
    return project !== undefined && project.kind !== "bot"
  })
  const pullRequests = useAtomValue(
    pullRequestAttentionsAtom(
      threads.map((thread) => [
        environmentOf(projectById.get(thread.projectId)),
        (links[thread.id] ?? []).map((link) => link.url),
      ]),
    ),
  )

  let count = 0
  for (let index = 0; index < threads.length; index++) {
    const thread = threads[index]!
    const state = rowState(
      thread.status,
      (background[thread.id]?.length ?? 0) > 0,
      unseen[thread.id],
      pullRequests[index],
    )
    if (needsAttention(state)) count++
  }
  return count
}

const keepReply = (threadId: string, reply: string, reason: string) => {
  const draft = useDrafts.getState().byThreadId[threadId]
  const onClick = () => openThread(threadId)
  if (draft === undefined || !hasContent(draft)) {
    useDrafts.getState().setText(threadId, reply)
    notify(document.hasFocus() ? "toast" : "desktop", {
      alert: "needsInput",
      title: reason,
      body: m.notification_reply_drafted(),
      sound: false,
      onClick,
    })
    return
  }
  toast.warning(reason, {
    description: reply,
    classNames: { description: "line-clamp-4 wrap-anywhere" },
    duration: Infinity,
    action: {
      label: m.context_menu_copy(),
      onClick: () => void navigator.clipboard.writeText(reply).catch(toastError),
    },
  })
  if (!document.hasFocus()) void showSystemNotification({ title: reason, body: reply, onClick }).catch(() => undefined)
}

export const handleNotificationReply = async (threadId: string, reply: string, questionId: string | null) => {
  try {
    if (questionId === null) {
      await callPromise("threads.send", { threadId, prompt: reply })
      return
    }
    const { questions } = await callPromise("threads.transcript", { threadId, compact: true, page: {} })
    const request = questions.find(({ id }) => id === questionId)
    const question = request && inlineQuestion(request)
    if (question === undefined) return keepReply(threadId, reply, m.notification_reply_stale())
    const answer = await callPromise("questions.respond", {
      requestId: questionId,
      answers: { [question.id]: [reply] },
    })
    if (answer === "stale") keepReply(threadId, reply, m.notification_reply_stale())
  } catch (cause) {
    keepReply(threadId, reply, truncate(errorMessage(cause), MAX_DETAIL_CHARS))
  }
}

export const handleNotificationAction = (threadId: string, actionIndex: number) => {
  if (actionIndex === 0) {
    void router.navigate({ to: "/thread/$threadId", params: { threadId } })
    return
  }
  if (actionIndex === 1) {
    const snoozedUntil = new Date(Date.now() + SNOOZE_ONE_HOUR_MS).toISOString()
    void callPromise("threads.update", { id: threadId, snoozedUntil }).catch(() => undefined)
  }
}

const createTrayDeliverer = () => {
  let generation = 0
  const sync = createTraySync<TrayRow>((payload) => {
    const current = ++generation
    void Promise.all(payload.items.map(withImage))
      .then((items) => (current !== generation ? undefined : callPromise("app.syncTray", { ...payload, items })))
      .catch(() => undefined)
  })
  return {
    schedule: sync.schedule,
    cancel: () => {
      generation++
      sync.cancel()
    },
  }
}

export function DockBadge() {
  const summary = useTraySummary()
  const pipelineAttention = useAtomValue(pipelineAttentionCountAtom)
  const count = summary.attentionCount + pipelineAttention
  const [traySync] = useState(createTrayDeliverer)

  const pathname = useSyncExternalStore(subscribeToRouter, getRouterPathname)
  const activeThreadId = threadIdFromPathname(pathname)
  const activeThread = useThreads((state) =>
    activeThreadId === null ? undefined : selectOpenableThread(activeThreadId)(state),
  )
  const worktree = useWorktrees((state) => (activeThread?.worktreeId ? state.byId[activeThread.worktreeId] : undefined))
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => [])
  const activeProject = activeThread ? projects.find((project) => project.id === activeThread.projectId) : undefined

  const appName = m.app_name()
  const windowTitle = activeThread
    ? [
        threadTitle(activeThread, activeProject),
        activeProject?.kind === "bot" ? undefined : activeProject?.name,
        appName,
      ]
        .filter((part) => part !== undefined)
        .join(" — ")
    : appName

  const localPath =
    activeThread && activeProject && activeProject.environmentId === undefined
      ? ((worktree && worktree.status !== "removed" ? worktree.path : null) ??
        threadFolder(activeProject, activeThread.sideOf ?? activeThread.id))
      : null

  useEffect(() => {
    void callPromise("app.setBadgeCount", { count })
  }, [count])

  useEffect(() => {
    if (inBrowser()) return
    traySync.schedule(summary)
  }, [traySync, summary])

  useEffect(() => () => traySync.cancel(), [traySync])

  useEffect(() => {
    document.title = windowTitle
    if (inBrowser()) return
    void callPromise("app.setWindowTitle", { title: windowTitle, representedFilename: localPath }).catch(
      () => undefined,
    )
  }, [windowTitle, localPath])

  useEffect(() => {
    if (activeThreadId === null) return
    dismissThreadNotification(activeThreadId)
    const onFocus = () => dismissThreadNotification(activeThreadId)
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [activeThreadId])

  useEffect(
    () =>
      onPushEvent("quit.armed", (event) => {
        toast.warning(m.quit_guard_prompt({ count: event.runningCount }), {
          id: "quit-guard",
          duration: 1800,
        })
      }),
    [],
  )

  return null
}

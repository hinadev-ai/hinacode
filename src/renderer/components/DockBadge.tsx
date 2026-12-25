import { detectPlatform } from "@tanstack/react-hotkeys"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { useEffect, useSyncExternalStore } from "react"
import { toast } from "sonner"
import { useShallow } from "zustand/react/shallow"
import { isProjectArchived, threadFolder, type TrayThreadItem } from "../../shared/domain.ts"
import { type ProjectIconId, projectIconId } from "../../shared/projectIcons.ts"
import { projectIconImage } from "../lib/projectIconImage.ts"
import { needsAttention, rowEmphasis, rowState } from "../../shared/threadStatus.ts"
import { environmentOf } from "../lib/environments.ts"
import { rowDetail } from "../lib/rowDetail.ts"
import { callPromise, onPushEvent, projectsAtom, pullRequestAttentionsAtom } from "../lib/rpc.ts"
import { inBrowser } from "../lib/runtime.ts"
import { dismissThreadNotification } from "../lib/threadNotifications.ts"
import { threadTitle } from "../lib/threadTitle.ts"
import { useNow } from "../lib/useNow.ts"
import { m } from "../paraglide/messages.js"
import { router } from "../router.tsx"
import { useActivity } from "../stores/activity.ts"
import { useBackgroundTasks } from "../stores/backgroundTasks.ts"
import { useLocale } from "../stores/locale.ts"
import { useMessages } from "../stores/messages.ts"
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

const useTraySummary = (scope: "app" | "inbox") => {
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
  const threads =
    scope === "app"
      ? awake
      : awake.filter((thread) => projects.some((project) => project.id === thread.projectId && project.kind !== "bot"))
  const pullRequests = useAtomValue(
    pullRequestAttentionsAtom(
      threads.map((thread) => [
        environmentOf(projects.find((project) => project.id === thread.projectId)),
        (links[thread.id] ?? []).map((link) => link.url),
      ]),
    ),
  )

  const projectById = new Map(projects.map((project) => [project.id, project]))
  const attentionRows: Array<{ readonly activity: string; readonly item: TrayRow }> = []
  const workingRows: Array<{ readonly activity: string; readonly item: TrayRow }> = []

  for (let index = 0; index < threads.length; index++) {
    const thread = threads[index]!
    if (thread.settledAt !== null) continue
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
  return useTraySummary("inbox").attentionCount
}

export const handleNotificationReply = (threadId: string, reply: string) => {
  const history = useMessages.getState().byThread[threadId]
  const pendingQuestion =
    history?.status === "ready" && history.questions.length === 1 ? history.questions[0] : undefined
  const singleQuestion =
    pendingQuestion !== undefined && pendingQuestion.questions.length === 1 ? pendingQuestion.questions[0] : undefined
  if (pendingQuestion !== undefined && singleQuestion !== undefined && singleQuestion.allowsText) {
    void callPromise("questions.respond", {
      requestId: pendingQuestion.id,
      answers: { [singleQuestion.id]: [reply] },
    }).catch(() => undefined)
    return
  }
  void callPromise("threads.send", { threadId, prompt: reply }).catch(() => undefined)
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

export function DockBadge() {
  const summary = useTraySummary("app")
  const count = summary.attentionCount
  const trayPayload = JSON.stringify(summary)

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
    const parsed = JSON.parse(trayPayload) as {
      readonly attentionCount: number
      readonly runningCount: number
      readonly items: ReadonlyArray<TrayRow>
    }
    let stale = false
    void Promise.all(parsed.items.map(withImage))
      .then((items) => (stale ? undefined : callPromise("app.syncTray", { ...parsed, items })))
      .catch(() => undefined)
    return () => {
      stale = true
    }
  }, [trayPayload])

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
      onPushEvent((event) => {
        if (event.type === "quit.armed") {
          toast.warning(m.quit_guard_prompt({ count: event.runningCount }), {
            id: "quit-guard",
            duration: 1800,
          })
        }
      }),
    [],
  )

  return null
}

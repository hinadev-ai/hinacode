import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { useEffect, useState, useSyncExternalStore } from "react"
import { toast } from "sonner"
import { useShallow } from "zustand/react/shallow"
import { threadFolder, type TrayThreadItem } from "../../shared/domain.ts"
import { needsAttention, rowEmphasis, rowState } from "../../shared/threadStatus.ts"
import { environmentOf } from "../lib/environments.ts"
import { rowDetail } from "../lib/rowDetail.ts"
import { askingBotsAtom, callPromise, onPushEvent, projectsAtom, pullRequestAttentionsAtom } from "../lib/rpc.ts"
import { inBrowser } from "../lib/runtime.ts"
import { dismissThreadNotification } from "../lib/threadNotifications.ts"
import { threadTitle } from "../lib/threadTitle.ts"
import { createTraySync, type TraySummary } from "../lib/traySync.ts"
import { useNow } from "../lib/useNow.ts"
import { m } from "../paraglide/messages.js"
import { router } from "../router.tsx"
import { useActivity } from "../stores/activity.ts"
import { useBackgroundTasks } from "../stores/backgroundTasks.ts"
import { useLocale } from "../stores/locale.ts"
import { useMessages } from "../stores/messages.ts"
import { usePullRequests } from "../stores/pullRequests.ts"
import { lastActivity, selectAwakeThreads, selectOpenableThread, useThreads } from "../stores/threads.ts"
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

const useTraySummary = (): TraySummary => {
  const now = useNow()
  const awake = useThreads(useShallow(selectAwakeThreads(now)))
  const unseen = useUnseen((state) => state.byThreadId)
  const background = useBackgroundTasks((state) => state.byThreadId)
  const activity = useActivity((state) => state.byThreadId)
  const links = usePullRequests((state) => state.byThreadId)
  const locale = useLocale((state) => state.locale)
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => [])
  const projectById = new Map(projects.map((project) => [project.id, project]))
  const threads = awake.filter((thread) => thread.settledAt === null)
  const asking = useAtomValue(askingBotsAtom)
  const pullRequests = useAtomValue(
    pullRequestAttentionsAtom(
      threads.map((thread) => [
        environmentOf(projectById.get(thread.projectId)),
        (links[thread.id] ?? []).map((link) => link.url),
      ]),
    ),
  )

  const attentionRows: Array<{ readonly activity: string; readonly item: TrayThreadItem }> = []
  const workingRows: Array<{ readonly activity: string; readonly item: TrayThreadItem }> = []

  for (let index = 0; index < threads.length; index++) {
    const thread = threads[index]!
    const state = rowState(
      thread.status,
      (background[thread.id]?.length ?? 0) > 0,
      unseen[thread.id],
      pullRequests[index],
      asking.has(thread.projectId),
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
    const entry = {
      activity: lastActivity(thread),
      item: {
        id: thread.id,
        title: thread.title,
        project: projectById.get(thread.projectId)?.name ?? "",
        status: emphasis,
        detail,
      } satisfies TrayThreadItem,
    }
    if (needsAttention(state)) attentionRows.push(entry)
    else workingRows.push(entry)
  }

  attentionRows.sort((a, b) => b.activity.localeCompare(a.activity))
  workingRows.sort((a, b) => b.activity.localeCompare(a.activity))

  const items: ReadonlyArray<TrayThreadItem> = [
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
  const awake = useThreads(useShallow(selectAwakeThreads(now)))
  const unseen = useUnseen((state) => state.byThreadId)
  const background = useBackgroundTasks((state) => state.byThreadId)
  const links = usePullRequests((state) => state.byThreadId)
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => [])
  const projectById = new Map(projects.map((project) => [project.id, project]))
  const threads = awake.filter((thread) => {
    if (thread.settledAt !== null) return false
    const project = projectById.get(thread.projectId)
    return project !== undefined && project.kind !== "bot"
  })
  const asking = useAtomValue(askingBotsAtom)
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
      asking.has(thread.projectId),
    )
    if (needsAttention(state)) count++
  }
  return count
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
  const summary = useTraySummary()
  const count = summary.attentionCount
  const [traySync] = useState(() =>
    createTraySync((payload) => {
      void callPromise("app.syncTray", payload).catch(() => undefined)
    }),
  )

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

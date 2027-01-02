import { AsyncResult } from "effect/reactivity"
import type { AgentEvent, QuestionRequest } from "../../shared/agent.ts"
import { pullRequestNumberLabelOfUrl } from "../../shared/codeHost.ts"
import type { NotificationSettings, PullRequestAlert, Thread, ThreadAlert } from "../../shared/domain.ts"
import { outcomeOf } from "../../shared/threadStatus.ts"
import { m } from "../paraglide/messages.js"
import { router } from "../router.tsx"
import { useLocale } from "../stores/locale.ts"
import { useMessages } from "../stores/messages.ts"
import { isCovered, showsTranscript, useProjectPanels } from "../stores/projectPanels.ts"
import { useThreads } from "../stores/threads.ts"
import { ownsThread } from "../stores/threadWindows.ts"
import { useUi } from "../stores/ui.ts"
import { useUnseen } from "../stores/unseen.ts"
import { useWorktrees } from "../stores/worktrees.ts"
import { notify, type Surface } from "./notify.ts"
import { registry } from "./registry.ts"
import { callPromise, projectsAtom } from "./rpc.ts"
import { inBrowser } from "./runtime.ts"
import { focusShownThread } from "./shownThreads.ts"

export const MAX_DETAIL_CHARS = 120
const MAX_DURATION_MS = 24 * 60 * 60 * 1000
const turnStartedAt = new Map<string, number>()

const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? ""

export const truncate = (value: string, maxLength: number) =>
  value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`

const formatUnit = (value: number, unit: "second" | "minute" | "hour", locale: string) =>
  new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "narrow" }).format(value)

const formatDuration = (ms: number, locale: string) => {
  const totalSeconds = Math.round(ms / 1000)
  if (totalSeconds < 60) return formatUnit(totalSeconds, "second", locale)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) {
    const minutesText = formatUnit(minutes, "minute", locale)
    return seconds === 0 ? minutesText : `${minutesText} ${formatUnit(seconds, "second", locale)}`
  }
  const hours = Math.floor(minutes / 60)
  const remainingMinutes = minutes % 60
  const hoursText = formatUnit(hours, "hour", locale)
  return remainingMinutes === 0 ? hoursText : `${hoursText} ${formatUnit(remainingMinutes, "minute", locale)}`
}

const completedDurationMs = (threadId: string): number | null => {
  const trackedStart = turnStartedAt.get(threadId)
  if (trackedStart !== undefined) {
    const elapsed = Date.now() - trackedStart
    if (elapsed >= 1000 && elapsed < MAX_DURATION_MS) return elapsed
  }
  const history = useMessages.getState().byThread[threadId]
  if (history?.status === "ready") {
    const lastAssistant = history.messages.findLast((message) => message.role === "assistant")
    const started = lastAssistant ? Date.parse(lastAssistant.createdAt) : Number.NaN
    if (Number.isFinite(started)) {
      const elapsed = Date.now() - started
      if (elapsed >= 1000 && elapsed < MAX_DURATION_MS) return elapsed
    }
  }
  return null
}

const subtitleFor = (thread: Thread): string | null => {
  const projects = AsyncResult.getOrElse(registry.get(projectsAtom), () => [])
  const project = projects.find((candidate) => candidate.id === thread.projectId)
  if (project === undefined) return null
  const worktree = thread.worktreeId ? useWorktrees.getState().byId[thread.worktreeId] : undefined
  if (worktree !== undefined && worktree.status !== "removed" && worktree.branch !== "") {
    return `${project.name} · ${worktree.branch}`
  }
  return project.name
}

interface RaisedAlert {
  readonly alert: ThreadAlert
  readonly body: string
  readonly nativeBody: string
}

const alertFor = (threadId: string, event: AgentEvent): RaisedAlert | undefined => {
  switch (event.type) {
    case "turn_completed": {
      const elapsed = completedDurationMs(threadId)
      const body = m.notification_completed()
      if (elapsed === null) return { alert: "completed", body, nativeBody: body }
      const duration = formatDuration(elapsed, useLocale.getState().locale)
      return { alert: "completed", body, nativeBody: m.notification_completed_duration({ duration }) }
    }
    case "approval_requested": {
      const body = m.notification_approval()
      const { serviceTool, title } = event.request
      const detail = (serviceTool === undefined && firstLine(event.request.detail)) || title
      return {
        alert: "needsInput",
        body,
        nativeBody:
          detail === "" ? body : m.notification_approval_detail({ detail: truncate(detail, MAX_DETAIL_CHARS) }),
      }
    }
    case "question_requested": {
      const body = m.notification_question()
      const first = event.request.questions[0]
      const detail = firstLine(first?.question ?? "") || (first?.header ?? "")
      return {
        alert: "needsInput",
        body,
        nativeBody:
          detail === "" ? body : m.notification_question_detail({ detail: truncate(detail, MAX_DETAIL_CHARS) }),
      }
    }
    case "secret_requested":
      return { alert: "needsInput", body: m.notification_secret(), nativeBody: m.notification_secret() }
    case "turn_failed": {
      if (event.stopped) return undefined
      const body = m.notification_failed({ message: firstLine(event.message) })
      return { alert: "failed", body, nativeBody: body }
    }
    case "turn_limited":
      return { alert: "failed", body: m.notification_limited(), nativeBody: m.notification_limited() }
    default:
      return undefined
  }
}

export const inlineQuestion = ({ questions: [question, ...rest] }: QuestionRequest) =>
  question !== undefined && rest.length === 0 && question.allowsText && !question.secret ? question : undefined

const isOpen = (threadId: string) =>
  (router.matchRoute({ to: "/thread/$threadId", params: { threadId } }) !== false &&
    !isCovered(threadId, useProjectPanels.getState())) ||
  showsTranscript(threadId, useProjectPanels.getState())

const showsRequests = (threadId: string) =>
  !isCovered(threadId, useProjectPanels.getState()) &&
  useProjectPanels.getState().composerThreadIds.includes(threadId) &&
  useMessages.getState().byThread[threadId]?.status === "ready"

const surfaceFor = (threadId: string, alert: ThreadAlert): Surface | null => {
  if (!document.hasFocus()) return "desktop"
  return isOpen(threadId) || (alert === "needsInput" && showsRequests(threadId)) ? null : "toast"
}

const continuesFromQueue = (threadId: string, event: AgentEvent) =>
  event.type === "turn_completed" && (useThreads.getState().byId[threadId]?.queue.length ?? 0) > 0

export const recordUnseenOutcome = (threadId: string, event: AgentEvent) => {
  const outcome = outcomeOf(event)
  if (outcome === undefined || continuesFromQueue(threadId, event) || (document.hasFocus() && isOpen(threadId))) return
  useUnseen.getState().record(threadId, outcome)
}

export const openThread = (threadId: string) => {
  if (!ownsThread(threadId)) return void callPromise("windows.openThread", { threadId })
  if (focusShownThread(threadId)) return
  useUi.setState({ sidePanelExpanded: false, sidePanelOverlayOpen: false })
  void router.navigate({ to: "/thread/$threadId", params: { threadId } })
}

export const dismissThreadNotification = (threadId: string, questionId?: string) => {
  if (inBrowser()) return
  void callPromise("notifications.close", { threadId, ...(questionId !== undefined && { questionId }) }).catch(
    () => undefined,
  )
}

const trackTurnLifecycle = (threadId: string, event: AgentEvent) => {
  if (event.type === "turn_completed" || event.type === "turn_failed" || event.type === "turn_limited") {
    return () => {
      turnStartedAt.delete(threadId)
    }
  }
  if (!turnStartedAt.has(threadId)) turnStartedAt.set(threadId, Date.now())
  return () => undefined
}

export const isNotificationsMuted = (settings: Pick<NotificationSettings, "mutedUntil">, now = Date.now()): boolean => {
  if (settings.mutedUntil === null) return false
  const timestamp = Date.parse(settings.mutedUntil)
  return Number.isFinite(timestamp) && timestamp > now
}

const raise = (
  surface: Surface,
  thread: Thread,
  raised: RaisedAlert,
  settings: NotificationSettings,
  { supportsReply, questionId }: { readonly supportsReply: boolean; readonly questionId: string | null },
) => {
  const fallback = () =>
    notify(surface, {
      alert: raised.alert,
      body: raised.body,
      title: thread.title,
      sound: settings.sound,
      tag: thread.id,
      onClick: () => openThread(thread.id),
    })
  if (surface !== "desktop" || inBrowser()) return fallback()
  const actions =
    raised.alert === "completed"
      ? [m.notification_action_open(), m.notification_action_snooze()]
      : [m.notification_action_open()]
  void callPromise("notifications.show", {
    id: crypto.randomUUID(),
    threadId: thread.id,
    title: thread.title,
    subtitle: subtitleFor(thread),
    body: raised.nativeBody,
    kind: raised.alert,
    sound: settings.sound,
    bounce: settings.dockBounce,
    replyPlaceholder: supportsReply ? m.notification_reply_placeholder() : null,
    questionId,
    actions,
  })
    .then((shown) => {
      if (!shown) fallback()
    })
    .catch(() => fallback())
}

const pullRequestAlertText = ({ url, reason, check }: PullRequestAlert) => {
  const pullRequest = pullRequestNumberLabelOfUrl(url)
  switch (reason) {
    case "ciLimit":
      return check === null
        ? m.pull_request_alert_ci_limit({ pullRequest })
        : m.pull_request_alert_ci_limit_check({ pullRequest, check })
    case "capped":
      return m.pull_request_alert_capped({ pullRequest })
    case "unreadable":
      return m.pull_request_alert_unreadable({ pullRequest })
  }
}

export const notifyPullRequestAlert = (threadId: string, alert: PullRequestAlert, settings: NotificationSettings) => {
  const thread = useThreads.getState().byId[threadId]
  if (thread === undefined || !settings.needsInput || isNotificationsMuted(settings)) return
  const body = pullRequestAlertText(alert)
  raise(document.hasFocus() ? "toast" : "desktop", thread, { alert: "needsInput", body, nativeBody: body }, settings, {
    supportsReply: false,
    questionId: null,
  })
}

export const notifyThreadEvent = (threadId: string, event: AgentEvent, settings: NotificationSettings) => {
  if (event.type === "question_resolved") dismissThreadNotification(threadId, event.requestId)
  const finish = trackTurnLifecycle(threadId, event)
  const raised = alertFor(threadId, event)
  finish()
  const thread = useThreads.getState().byId[threadId]
  if (
    raised === undefined ||
    thread === undefined ||
    !settings[raised.alert] ||
    isNotificationsMuted(settings) ||
    continuesFromQueue(threadId, event)
  )
    return
  const surface = surfaceFor(threadId, raised.alert)
  if (surface === null) return
  raise(surface, thread, raised, settings, {
    supportsReply:
      event.type === "turn_completed" ||
      (event.type === "question_requested" && inlineQuestion(event.request) !== undefined),
    questionId: event.type === "question_requested" ? event.request.id : null,
  })
}

import { usePathname } from "expo-router"
import type { AgentEvent } from "@shared/agent.ts"
import { outcomeOf } from "@shared/threadStatus.ts"
import type { ThreadVm } from "@shared/domain.ts"
import { useEffect, useEffectEvent } from "react"
import { AppState, Platform } from "react-native"
import { Banner } from "@/components/banner"
import { onEvent, useConnection } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { openThread } from "@/lib/navigation"
import {
  getNotificationPermission,
  onNotificationOpened,
  presentNotification,
  requestNotificationPermission,
} from "@/lib/notifications"
import { handOverAlert, pullRequestAlert, type ThreadAlert, threadAlert } from "@/lib/thread-alerts"
import { useBanner } from "@/stores/banner"
import { usePreferences } from "@/stores/preferences"
import { useThreads } from "@/stores/threads"
import { useUnseen } from "@/stores/unseen"

const isViewing = (pathname: string, threadId: string) =>
  pathname === `/thread/${threadId}` || pathname.startsWith(`/thread/${threadId}/`)

export function Notifier() {
  const pathname = usePathname()
  const paired = useConnection((state) => state.paired)

  const receive = useEffectEvent((threadId: string, alert: ThreadAlert, showsInThread = true) => {
    if (!usePreferences.getState().notifications[alert.kind]) return
    const thread = useThreads.getState().byId[threadId]
    if (alert.kind === "completed" && (thread?.queue.length ?? 0) > 0) return
    const title = thread === undefined || thread.title === "" ? copy("mobile_notify_untitled") : thread.title
    if (AppState.currentState !== "active") {
      void presentNotification({ threadId, title, body: alert.body })
    } else if (!showsInThread || !isViewing(pathname, threadId)) {
      const open = () => openThread(threadId)
      useBanner.getState().show({
        kind: alert.kind,
        title,
        body: alert.body,
        onPress: open,
        action: { label: copy("mobile_notify_open"), run: open },
      })
    }
  })

  const recordOutcome = useEffectEvent((threadId: string, event: AgentEvent) => {
    const outcome = outcomeOf(event)
    if (outcome === undefined) return
    const continues = event.type === "turn_completed" && (useThreads.getState().byId[threadId]?.queue.length ?? 0) > 0
    if (continues || (AppState.currentState === "active" && isViewing(pathname, threadId))) return
    useUnseen.getState().record(threadId, outcome)
  })

  const opened = useEffectEvent((threadId: string) => {
    if (paired) openThread(threadId)
  })

  useEffect(() => {
    const vms = new Map<string, ThreadVm>()
    return onEvent((event) => {
      if (event.type !== "vm.updated") return
      const alert = handOverAlert(vms.get(event.threadId), event.vm)
      vms.set(event.threadId, event.vm)
      if (alert !== null) receive(event.threadId, alert)
    })
  }, [])

  useEffect(
    () =>
      onEvent((event) => {
        if (event.type === "thread.pullRequests" && event.alert !== undefined)
          return receive(event.threadId, pullRequestAlert(event.alert), false)
        if (event.type !== "thread.event") return
        recordOutcome(event.threadId, event.event)
        const alert = threadAlert(event.event)
        if (alert !== null) receive(event.threadId, alert)
      }),
    [],
  )

  useEffect(() => onNotificationOpened((threadId) => opened(threadId)), [])

  useEffect(() => {
    // FIXME: Browsers only show the notification prompt after a tap, so the web asks from Settings instead.
    if (!paired || Platform.OS === "web") return
    void getNotificationPermission().then((permission) => {
      if (permission === "undetermined") void requestNotificationPermission()
    })
  }, [paired])

  return <Banner />
}

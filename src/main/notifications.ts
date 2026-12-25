import { app, BrowserWindow, Notification, type NotificationConstructorOptions } from "electron"
import type { NativeNotification } from "../shared/domain.ts"

export interface NotificationInstance {
  on(event: "click", listener: () => void): this
  on(event: "close", listener: () => void): this
  on(event: "failed", listener: () => void): this
  on(event: "reply", listener: (event: unknown, reply: string) => void): this
  on(event: "action", listener: (event: unknown, index: number) => void): this
  show(): void
  close(): void
}

export interface NotificationConstructor {
  new (options: NotificationConstructorOptions): NotificationInstance
  isSupported(): boolean
}

export interface NativeNotificationOptions {
  readonly onRevealThread: (threadId: string) => void
  readonly onReply: (threadId: string, reply: string, questionId: string | null) => void
  readonly onAction: (threadId: string, actionIndex: number) => void
  readonly isFocused?: () => boolean
  readonly bounceDock?: () => void
  readonly platform?: NodeJS.Platform
  readonly NotificationClass?: NotificationConstructor
}

export interface NativeNotificationManager {
  readonly show: (request: NativeNotification) => boolean
  readonly close: (threadId: string, questionId?: string) => void
  readonly test: (title: string, body: string) => boolean
  readonly probeRegistration: () => void
  readonly dispose: () => void
}

const defaultIsFocused = () => BrowserWindow.getFocusedWindow() !== null

const defaultBounceDock = () => {
  app.dock?.bounce("informational")
}

export const createNativeNotificationManager = (options: NativeNotificationOptions): NativeNotificationManager => {
  const platform = options.platform ?? process.platform
  const NotificationClass = options.NotificationClass ?? (Notification as unknown as NotificationConstructor)
  const isFocused = options.isFocused ?? defaultIsFocused
  const bounceDock = options.bounceDock ?? defaultBounceDock
  const active = new Map<string, Map<NotificationInstance, string | null>>()

  const untrack = (threadId: string, notification: NotificationInstance) => {
    const group = active.get(threadId)
    if (group === undefined) return
    group.delete(notification)
    if (group.size === 0) active.delete(threadId)
  }

  const track = ({ threadId, questionId }: NativeNotification, notification: NotificationInstance) => {
    let group = active.get(threadId)
    if (group === undefined) {
      group = new Map()
      active.set(threadId, group)
    }
    group.set(notification, questionId)
  }

  const show = (request: NativeNotification): boolean => {
    if (platform !== "darwin") return false
    if (typeof NotificationClass.isSupported === "function" && !NotificationClass.isSupported()) return false
    const constructorOptions: NotificationConstructorOptions = {
      title: request.title,
      body: request.body,
      silent: !request.sound,
      ...(request.subtitle !== null && request.subtitle !== "" ? { subtitle: request.subtitle } : {}),
      ...(request.replyPlaceholder !== null && request.replyPlaceholder !== ""
        ? { hasReply: true, replyPlaceholder: request.replyPlaceholder }
        : {}),
      ...(request.actions.length > 0
        ? { actions: request.actions.map((text) => ({ type: "button" as const, text })) }
        : {}),
    }

    let notification: NotificationInstance
    try {
      notification = new NotificationClass(constructorOptions)
    } catch {
      return false
    }

    track(request, notification)

    const remove = () => untrack(request.threadId, notification)

    notification.on("close", remove)
    notification.on("failed", remove)
    notification.on("click", () => {
      remove()
      options.onRevealThread(request.threadId)
    })
    notification.on("reply", (_event, reply) => {
      remove()
      const trimmed = reply.trim()
      if (trimmed.length > 0 && request.threadId !== "") options.onReply(request.threadId, trimmed, request.questionId)
    })
    notification.on("action", (_event, actionIndex) => {
      remove()
      if (request.threadId !== "") options.onAction(request.threadId, actionIndex)
      if (actionIndex === 0) options.onRevealThread(request.threadId)
    })

    try {
      notification.show()
    } catch {
      remove()
      return false
    }

    if (request.bounce && (request.kind === "needsInput" || request.kind === "failed") && !isFocused()) {
      try {
        bounceDock()
      } catch {
        return true
      }
    }

    return true
  }

  const close = (threadId: string, questionId?: string) => {
    const group = active.get(threadId)
    if (group === undefined) return
    for (const [notification, asked] of group) {
      if (questionId !== undefined && asked !== questionId) continue
      untrack(threadId, notification)
      try {
        notification.close()
      } catch {
        continue
      }
    }
  }

  const test = (title: string, body: string): boolean =>
    show({
      id: "test",
      threadId: "",
      title,
      subtitle: null,
      body,
      kind: "completed",
      sound: true,
      bounce: false,
      replyPlaceholder: null,
      questionId: null,
      actions: [],
    })

  const probeRegistration = () => {
    if (platform !== "darwin") return
    try {
      if (typeof NotificationClass.isSupported === "function" && !NotificationClass.isSupported()) return
      const probe = new NotificationClass({ title: "HinaCode", body: "", silent: true })
      probe.show()
      probe.close()
    } catch {
      return
    }
  }

  const dispose = () => {
    for (const threadId of active.keys()) close(threadId)
  }

  return { show, close, test, probeRegistration, dispose }
}

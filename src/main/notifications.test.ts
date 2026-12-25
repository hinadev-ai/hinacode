import { EventEmitter } from "node:events"
import type { NotificationConstructorOptions } from "electron"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type { NativeNotification } from "../shared/domain.ts"
import { createNativeNotificationManager, type NotificationConstructor } from "./notifications.ts"

class FakeNotification extends EventEmitter {
  static supported = true
  static instances: Array<FakeNotification> = []
  static isSupported() {
    return FakeNotification.supported
  }

  readonly options: NotificationConstructorOptions
  shown = false
  closed = false

  constructor(options: NotificationConstructorOptions) {
    super()
    this.options = options
    FakeNotification.instances.push(this)
  }

  show() {
    this.shown = true
  }

  close() {
    this.closed = true
    this.emit("close")
  }
}

const sampleRequest = (overrides: Partial<NativeNotification> = {}): NativeNotification => ({
  id: "n-1",
  threadId: "thread-1",
  title: "Fix auth redirect",
  subtitle: "hinacode · feat/auth",
  body: "Approval needed: pnpm test",
  kind: "needsInput",
  sound: true,
  bounce: true,
  replyPlaceholder: "Send a reply…",
  questionId: null,
  actions: ["Open thread", "Snooze 1h"],
  ...overrides,
})

beforeEach(() => {
  FakeNotification.supported = true
  FakeNotification.instances = []
})

describe("createNativeNotificationManager", () => {
  test("passes macOS subtitle, inline reply, actions, and sound flag to Electron Notification", () => {
    const bounceDock = vi.fn()
    const manager = createNativeNotificationManager({
      onRevealThread: vi.fn(),
      onReply: vi.fn(),
      onAction: vi.fn(),
      isFocused: () => false,
      bounceDock,
      platform: "darwin",
      NotificationClass: FakeNotification as unknown as NotificationConstructor,
    })

    expect(manager.show(sampleRequest())).toBe(true)
    expect(FakeNotification.instances).toHaveLength(1)
    const instance = FakeNotification.instances[0]!
    expect(instance.shown).toBe(true)
    expect(instance.options).toStrictEqual({
      title: "Fix auth redirect",
      subtitle: "hinacode · feat/auth",
      body: "Approval needed: pnpm test",
      silent: false,
      hasReply: true,
      replyPlaceholder: "Send a reply…",
      actions: [
        { type: "button", text: "Open thread" },
        { type: "button", text: "Snooze 1h" },
      ],
    })
    expect(bounceDock).toHaveBeenCalledTimes(1)
  })

  test("leaves notifications to the renderer off macOS", () => {
    const manager = createNativeNotificationManager({
      onRevealThread: vi.fn(),
      onReply: vi.fn(),
      onAction: vi.fn(),
      isFocused: () => false,
      bounceDock: vi.fn(),
      platform: "linux",
      NotificationClass: FakeNotification as unknown as NotificationConstructor,
    })

    expect(manager.show(sampleRequest())).toBe(false)
    expect(FakeNotification.instances).toHaveLength(0)
  })

  test("does not bounce when focused, when bounce is false, or for completed alerts", () => {
    const bounceDock = vi.fn()
    let focused = true
    const manager = createNativeNotificationManager({
      onRevealThread: vi.fn(),
      onReply: vi.fn(),
      onAction: vi.fn(),
      isFocused: () => focused,
      bounceDock,
      platform: "darwin",
      NotificationClass: FakeNotification as unknown as NotificationConstructor,
    })

    manager.show(sampleRequest({ kind: "needsInput", bounce: true }))
    expect(bounceDock).not.toHaveBeenCalled()

    focused = false
    manager.show(sampleRequest({ kind: "needsInput", bounce: false }))
    manager.show(sampleRequest({ kind: "completed", bounce: true }))
    expect(bounceDock).not.toHaveBeenCalled()

    manager.show(sampleRequest({ kind: "failed", bounce: true }))
    expect(bounceDock).toHaveBeenCalledTimes(1)
  })

  test("returns false when Notification.isSupported() is false", () => {
    FakeNotification.supported = false
    const manager = createNativeNotificationManager({
      onRevealThread: vi.fn(),
      onReply: vi.fn(),
      onAction: vi.fn(),
      platform: "darwin",
      NotificationClass: FakeNotification as unknown as NotificationConstructor,
    })

    expect(manager.show(sampleRequest())).toBe(false)
    expect(FakeNotification.instances).toHaveLength(0)
  })

  test("handles click, trimmed reply, and action events", () => {
    const onRevealThread = vi.fn()
    const onReply = vi.fn()
    const onAction = vi.fn()
    const manager = createNativeNotificationManager({
      onRevealThread,
      onReply,
      onAction,
      isFocused: () => true,
      platform: "darwin",
      NotificationClass: FakeNotification as unknown as NotificationConstructor,
    })

    manager.show(sampleRequest({ threadId: "t-click" }))
    FakeNotification.instances[0]!.emit("click")
    expect(onRevealThread).toHaveBeenCalledWith("t-click")

    manager.show(sampleRequest({ threadId: "t-reply", questionId: "question-a" }))
    FakeNotification.instances[1]!.emit("reply", {}, "   looks good   ")
    expect(onReply).toHaveBeenCalledWith("t-reply", "looks good", "question-a")

    manager.show(sampleRequest({ threadId: "t-blank-reply" }))
    FakeNotification.instances[2]!.emit("reply", {}, "   ")
    expect(onReply).toHaveBeenCalledTimes(1)

    manager.show(sampleRequest({ threadId: "t-action-0" }))
    FakeNotification.instances[3]!.emit("action", {}, 0)
    expect(onAction).toHaveBeenCalledWith("t-action-0", 0)
    expect(onRevealThread).toHaveBeenCalledWith("t-action-0")

    manager.show(sampleRequest({ threadId: "t-action-1" }))
    FakeNotification.instances[4]!.emit("action", {}, 1)
    expect(onAction).toHaveBeenCalledWith("t-action-1", 1)
    expect(onRevealThread).toHaveBeenCalledTimes(2)
  })

  test("tracks active notifications per thread and closes them on demand", () => {
    const manager = createNativeNotificationManager({
      onRevealThread: vi.fn(),
      onReply: vi.fn(),
      onAction: vi.fn(),
      isFocused: () => true,
      platform: "darwin",
      NotificationClass: FakeNotification as unknown as NotificationConstructor,
    })

    manager.show(sampleRequest({ threadId: "thread-a" }))
    manager.show(sampleRequest({ threadId: "thread-a" }))
    manager.show(sampleRequest({ threadId: "thread-b" }))

    manager.close("thread-a")
    expect(FakeNotification.instances[0]!.closed).toBe(true)
    expect(FakeNotification.instances[1]!.closed).toBe(true)
    expect(FakeNotification.instances[2]!.closed).toBe(false)

    manager.dispose()
    expect(FakeNotification.instances[2]!.closed).toBe(true)
  })

  test("closes only the notification of an answered question", () => {
    const manager = createNativeNotificationManager({
      onRevealThread: vi.fn(),
      onReply: vi.fn(),
      onAction: vi.fn(),
      isFocused: () => true,
      platform: "darwin",
      NotificationClass: FakeNotification as unknown as NotificationConstructor,
    })

    manager.show(sampleRequest({ questionId: "question-a" }))
    manager.show(sampleRequest({ questionId: "question-b" }))
    manager.close("thread-1", "question-a")
    expect(FakeNotification.instances.map(({ closed }) => closed)).toEqual([true, false])

    manager.close("thread-1")
    expect(FakeNotification.instances.map(({ closed }) => closed)).toEqual([true, true])
  })

  test("probeRegistration fires a silent probe notification and immediately closes it on darwin", () => {
    const manager = createNativeNotificationManager({
      onRevealThread: vi.fn(),
      onReply: vi.fn(),
      onAction: vi.fn(),
      platform: "darwin",
      NotificationClass: FakeNotification as unknown as NotificationConstructor,
    })

    manager.probeRegistration()
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]!.options).toMatchObject({ title: "HinaCode", silent: true })
    expect(FakeNotification.instances[0]!.shown).toBe(true)
    expect(FakeNotification.instances[0]!.closed).toBe(true)
  })

  test("probeRegistration is a no-op off darwin", () => {
    const manager = createNativeNotificationManager({
      onRevealThread: vi.fn(),
      onReply: vi.fn(),
      onAction: vi.fn(),
      platform: "linux",
      NotificationClass: FakeNotification as unknown as NotificationConstructor,
    })

    manager.probeRegistration()
    expect(FakeNotification.instances).toHaveLength(0)
  })
})

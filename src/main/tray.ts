import { app, Menu, type MenuItemConstructorOptions, nativeImage, type NativeImage, Tray } from "electron"
import { Effect, Stream } from "effect"
import type { Locale, TrayThreadItem } from "../shared/domain.ts"
import * as m from "../renderer/paraglide/messages.js"
import { ClientSettings } from "./services/ClientSettings.ts"

const MAX_ATTENTION_ITEMS = 8
const MAX_WORKING_ITEMS = 5
const MAX_TITLE_CHARS = 44
const MAX_PROJECT_CHARS = 24
const MAX_TIMEOUT_MS = 2_147_483_647

const TRAY_ICON_PNG_1X_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAABZklEQVR4AZSTTStFURSGDxNKiQEiE8nAFJn4KCkmKD/CR5gYiIEJkoQZip9ghoyUCWJqIBOZiRhg4CMlnvd01r1nb+fUPbf3uftda+391r7dXRxk/9RxZAQmoB5CZQ3q4tQd7MIW3EIPBFmDxjlUAib5KRUWVEaxA0/wCCuQpNqEZtizoEU2jEIV1MAcdIMvXcvvhRnhF5M2iGuYohzO4CVC/gC/Cf9kQaWxyR7+Cw6hAyoi5PfxR6BQlrwsKN8Jgg2KWUiTZmv+MCnoik3NkKYGBifgyA/6ZVoE8atSOtLsx+lQ+EEKaaF/DWm6YdAKjvwgDfVXWJJJYZX+PDhKCuplRx8MwTm8RsgP4tuhH0zvMhak30a1MY0ZgE6ojJB/wy9AXJcqLEjep8lvUJ/COugpPbPq8S6z5h7tgwqPe6+2cgajZ1TNOgYfkAvapvgG0ydGPZbCZFc7ZruuMsmqx9vIegEF6w8AAP//f9VdHQAAAAZJREFUAwAzCjgr4kj8TAAAAABJRU5ErkJggg=="

const TRAY_ICON_PNG_2X_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAADXklEQVR4AcyXWchNURTHDyI8eEEZw4NChsQDZYqQJ8qY4UHJVIQHY0RkDMnshSJThicvIhkSoRCJJwolQ6YHkuH3v9/Zp32/u/c5e39f98tt/c5aZ6+19ln3nH323qdx8p/9GqqgwfzvE/ASXsNpGAkV0hAFbeKqt2EGdIGOMBWuwi4ok2oXNJerrQGfLMWxAjKpZkFtuMpuKJKtBHSCklSzII2blqWrFB+GmxBfQRMIOANv4AXsgREQI30igvua2NoFtcJxAy7CFOgA3WExXAMNUFSQNAuKqglqUaOSpHZBR3AMBZ9ogIaMC+X/1CGQvybOLmgAjXodUbkSeqH99HIBoqR2QUXJ+whYCZJBHA6BHvEH9Hu4DgdBvq/oibAAgsUuqEdB1g78i6ApbINbMA/0iFuj9ZoPQ88H+TajFauil2DnSSPjtAvKG4T658tJ6gf3QHYTtE/kW4XzLvQEvaUn0T5xjiFfsNpn6gDjQEWhgqQ/UeNBUjYjq8HCeYcsf5l5njMtiJorNmDHinL0J9THKU9yVEHH0k4WovMeK26nKGd26tH8lppuZY8hd0SSaKWWr2jQK8aHyX3sCzDtIQV9SoNNp+lplDK5zz1Zf0x7SEEm9rMx6qB/hOaEFNQt7exhquuiTK7WRVd+VkdmuKLStl6pNp2mp1HK5A4pygopSFsR9aM98XcZkSjneJozLdVeFVLQHLLbg+aRtehYUY72VZ1JHAMuiZ6ptXapo70cHkCoaE1TjuKP6uAhuqBZdKRV+zdaW9MtaNkop8i3HY8+dWRrUh3FuU9+GUfIIzOxBzC0kit5NbYGqFZys/34SNtNOAzyae1S7DLOtTdCeeWp8cQUpBztdbQeaat7hwbdNW3Q22Lb2w/5aEoUv1NGAdkwiC1I/epN0SOQXUQ2NnICL+HLlpSQgoivkOYVLe4GFX7W7Sq16s7oi7Z0ooNdUOheWXkxsdqn69W/TOI7+AYaMxvRA+ELZGIX9CxrLTaeFIeURejzaSwt7UDjrzd6HVSIXdCjCq+/Qbfa762Hxy7oPv1od4jKFe2P3+ZG1MNpF6Q3YhJ96YIop2g7WvQF4UwMbbQLMjm64GhOzoEG4Su05h7N0OuxqyqugnTBKxwmgwZhV/R0MJMdZvXkHwAAAP//CcBfhgAAAAZJREFUAwDhJoZJhrixmAAAAABJRU5ErkJggg=="

export const TRAY_ICON_DATA_URL = `data:image/png;base64,${TRAY_ICON_PNG_1X_BASE64}`

export interface TrayState {
  readonly attentionCount: number
  readonly runningCount: number
  readonly items: ReadonlyArray<TrayThreadItem>
  readonly locale: Locale
  readonly mutedUntil: string | null
}

export interface TrayActions {
  readonly revealThread: (threadId: string) => void
  readonly newThread: () => void
  readonly muteNotifications: () => void
  readonly unmuteNotifications: () => void
  readonly showApp: () => void
  readonly openSettings: () => void
  readonly checkUpdates: () => void
  readonly quit: () => void
}

export interface TraySyncPayload {
  readonly attentionCount: number
  readonly runningCount: number
  readonly items: ReadonlyArray<TrayThreadItem>
  readonly locale?: Locale
}

export interface TrayInstance {
  setTitle(title: string): void
  setToolTip(toolTip: string): void
  setContextMenu(menu: Menu | null): void
  destroy(): void
}

export interface TrayControllerOptions {
  readonly actions: TrayActions
  readonly fallbackIconPath?: string
  readonly platform?: NodeJS.Platform
  readonly now?: () => number
  readonly createTray?: () => TrayInstance
  readonly buildMenu?: (template: ReadonlyArray<MenuItemConstructorOptions>) => Menu
  readonly setDockMenu?: (menu: Menu) => void
}

export interface TrayController {
  readonly sync: (payload: TraySyncPayload) => void
  readonly setLocale: (locale: Locale) => void
  readonly setEnabled: (enabled: boolean) => void
  readonly setMutedUntil: (mutedUntil: string | null) => void
  readonly dispose: () => void
}

const truncate = (value: string, maxLength: number) =>
  value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`

const threadLabel = (item: TrayThreadItem) => {
  const title = truncate(item.title, MAX_TITLE_CHARS)
  if (item.project === "") return title
  return `${title} — ${truncate(item.project, MAX_PROJECT_CHARS)}`
}

export const traySummary = ({
  attentionCount,
  runningCount,
  locale,
}: Pick<TrayState, "attentionCount" | "runningCount" | "locale">) => {
  if (attentionCount > 0 && runningCount > 0) {
    return `${m.tray_attention_summary({ count: attentionCount }, { locale })} · ${m.tray_working_summary({ count: runningCount }, { locale })}`
  }
  if (attentionCount > 0) return m.tray_attention_summary({ count: attentionCount }, { locale })
  if (runningCount > 0) return m.tray_working_summary({ count: runningCount }, { locale })
  return m.tray_all_caught_up({}, { locale })
}

export const isMuted = (mutedUntil: string | null, now = Date.now()): boolean => {
  if (mutedUntil === null) return false
  const timestamp = Date.parse(mutedUntil)
  return Number.isFinite(timestamp) && timestamp > now
}

export const formatMutedTime = (mutedUntil: string, locale: Locale): string =>
  new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(new Date(mutedUntil))

export const trayTooltip = (
  state: Pick<TrayState, "attentionCount" | "runningCount" | "locale"> & { readonly mutedUntil?: string | null },
  now = Date.now(),
) => {
  const base = `${m.tray_tooltip({}, { locale: state.locale })} — ${traySummary(state)}`
  if (state.mutedUntil !== undefined && state.mutedUntil !== null && isMuted(state.mutedUntil, now)) {
    return `${base} · ${m.tray_muted_until({ time: formatMutedTime(state.mutedUntil, state.locale) }, { locale: state.locale })}`
  }
  return base
}

const trayItemIcon = (dataUrl: string) => {
  const image = nativeImage.createFromBuffer(Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64"), {
    scaleFactor: 2,
  })
  image.setTemplateImage(true)
  return image
}

const threadSectionItems = (
  items: ReadonlyArray<TrayThreadItem>,
  status: TrayThreadItem["status"],
  limit: number,
  heading: string,
  revealThread: (threadId: string) => void,
): ReadonlyArray<MenuItemConstructorOptions> => {
  const matched = items.filter((item) => item.status === status).slice(0, limit)
  if (matched.length === 0) return []
  return [
    { type: "separator" },
    { label: heading, enabled: false },
    ...matched.map((item): MenuItemConstructorOptions => ({
      label: threadLabel(item),
      ...(item.detail !== null && item.detail !== "" ? { sublabel: truncate(item.detail, 60) } : {}),
      ...(item.icon === undefined ? {} : { icon: trayItemIcon(item.icon) }),
      click: () => revealThread(item.id),
    })),
  ]
}

const mutedHeaderItems = (
  mutedUntil: string | null,
  locale: Locale,
  now: number,
): ReadonlyArray<MenuItemConstructorOptions> =>
  mutedUntil !== null && isMuted(mutedUntil, now)
    ? [{ label: m.tray_muted_until({ time: formatMutedTime(mutedUntil, locale) }, { locale }), enabled: false }]
    : []

const muteToggleItem = (muted: boolean, locale: Locale, actions: TrayActions): MenuItemConstructorOptions =>
  muted
    ? { label: m.tray_unmute({}, { locale }), click: () => actions.unmuteNotifications() }
    : { label: m.tray_mute_1h({}, { locale }), click: () => actions.muteNotifications() }

export const buildTrayTemplate = (
  state: TrayState,
  actions: TrayActions,
  now = Date.now(),
): ReadonlyArray<MenuItemConstructorOptions> => {
  const { locale } = state
  const muted = isMuted(state.mutedUntil, now)
  return [
    { label: traySummary(state), enabled: false },
    ...mutedHeaderItems(state.mutedUntil, locale, now),
    ...threadSectionItems(
      state.items,
      "attention",
      MAX_ATTENTION_ITEMS,
      m.tray_section_attention({}, { locale }),
      actions.revealThread,
    ),
    ...threadSectionItems(
      state.items,
      "working",
      MAX_WORKING_ITEMS,
      m.tray_section_working({}, { locale }),
      actions.revealThread,
    ),
    { type: "separator" },
    { label: m.command_thread_new({}, { locale }), click: () => actions.newThread() },
    muteToggleItem(muted, locale, actions),
    { label: m.tray_show({}, { locale }), click: () => actions.showApp() },
    { label: m.menu_settings({}, { locale }), click: () => actions.openSettings() },
    { label: m.menu_check_updates({}, { locale }), click: () => actions.checkUpdates() },
    { type: "separator" },
    { label: m.menu_quit({}, { locale }), click: () => actions.quit() },
  ]
}

export const buildDockTemplate = (
  state: TrayState,
  actions: TrayActions,
  now = Date.now(),
): ReadonlyArray<MenuItemConstructorOptions> => {
  const { locale } = state
  const muted = isMuted(state.mutedUntil, now)
  return [
    { label: traySummary(state), enabled: false },
    ...mutedHeaderItems(state.mutedUntil, locale, now),
    ...threadSectionItems(
      state.items,
      "attention",
      MAX_ATTENTION_ITEMS,
      m.tray_section_attention({}, { locale }),
      actions.revealThread,
    ),
    ...threadSectionItems(
      state.items,
      "working",
      MAX_WORKING_ITEMS,
      m.tray_section_working({}, { locale }),
      actions.revealThread,
    ),
    { type: "separator" },
    { label: m.command_thread_new({}, { locale }), click: () => actions.newThread() },
    muteToggleItem(muted, locale, actions),
    { label: m.menu_settings({}, { locale }), click: () => actions.openSettings() },
  ]
}

export const createTrayImage = (platform: NodeJS.Platform, fallbackIconPath?: string): NativeImage => {
  const image = nativeImage.createEmpty()
  image.addRepresentation({
    scaleFactor: 1,
    width: 18,
    height: 18,
    buffer: Buffer.from(TRAY_ICON_PNG_1X_BASE64, "base64"),
  })
  image.addRepresentation({
    scaleFactor: 2,
    width: 36,
    height: 36,
    buffer: Buffer.from(TRAY_ICON_PNG_2X_BASE64, "base64"),
  })
  const resolved =
    image.isEmpty() && fallbackIconPath !== undefined
      ? nativeImage.createFromPath(fallbackIconPath).resize({ width: 18, height: 18 })
      : image
  if (platform === "darwin") resolved.setTemplateImage(true)
  return resolved
}

export const createTrayController = (options: TrayControllerOptions): TrayController => {
  const platform = options.platform ?? process.platform
  const now = options.now ?? Date.now
  const buildMenu = options.buildMenu ?? ((template) => Menu.buildFromTemplate([...template]))
  const setDockMenu = options.setDockMenu ?? ((menu) => app.dock?.setMenu(menu))
  const createTray = options.createTray ?? (() => new Tray(createTrayImage(platform, options.fallbackIconPath)))

  let tray: TrayInstance | null = null
  let enabled = false
  let muteTimer: ReturnType<typeof setTimeout> | null = null
  let state: TrayState = { attentionCount: 0, runningCount: 0, items: [], locale: "en", mutedUntil: null }

  const clearMuteTimer = () => {
    if (muteTimer === null) return
    clearTimeout(muteTimer)
    muteTimer = null
  }

  const refresh = () => {
    const current = now()
    if (tray !== null) {
      if (platform === "darwin") tray.setTitle(state.attentionCount > 0 ? String(state.attentionCount) : "")
      tray.setToolTip(trayTooltip(state, current))
      tray.setContextMenu(buildMenu(buildTrayTemplate(state, options.actions, current)))
    }
    if (platform === "darwin") {
      setDockMenu(buildMenu(buildDockTemplate(state, options.actions, current)))
    }
  }

  const scheduleMuteExpiry = (mutedUntil: string | null) => {
    clearMuteTimer()
    if (mutedUntil === null) return
    const target = Date.parse(mutedUntil)
    if (!Number.isFinite(target)) return
    const delay = target - now()
    if (delay <= 0) return
    muteTimer = setTimeout(
      () => {
        muteTimer = null
        refresh()
      },
      Math.min(delay, MAX_TIMEOUT_MS),
    )
    muteTimer.unref?.()
  }

  const ensureTray = () => {
    if (platform !== "darwin") return
    if (enabled && tray === null) {
      tray = createTray()
    } else if (!enabled && tray !== null) {
      tray.destroy()
      tray = null
    }
  }

  const sync = (payload: TraySyncPayload) => {
    state = {
      attentionCount: payload.attentionCount,
      runningCount: payload.runningCount,
      items: payload.items,
      locale: payload.locale ?? state.locale,
      mutedUntil: state.mutedUntil,
    }
    refresh()
  }

  const setLocale = (locale: Locale) => {
    state = { ...state, locale }
    refresh()
  }

  const setEnabled = (next: boolean) => {
    enabled = next
    ensureTray()
    refresh()
  }

  const setMutedUntil = (mutedUntil: string | null) => {
    state = { ...state, mutedUntil }
    scheduleMuteExpiry(mutedUntil)
    refresh()
  }

  const dispose = () => {
    clearMuteTimer()
    if (tray === null) return
    tray.destroy()
    tray = null
  }

  return { sync, setLocale, setEnabled, setMutedUntil, dispose }
}

export const keepTraySettings = (controller: TrayController) =>
  Effect.gen(function* () {
    const settings = yield* ClientSettings
    const changes = yield* settings.changes
    const initial = yield* settings.get
    controller.setLocale(initial.locale)
    controller.setEnabled(initial.menuBarIcon)
    controller.setMutedUntil(initial.notifications.mutedUntil)
    yield* changes.pipe(
      Stream.runForEach((next) =>
        Effect.sync(() => {
          controller.setLocale(next.locale)
          controller.setEnabled(next.menuBarIcon)
          controller.setMutedUntil(next.notifications.mutedUntil)
        }),
      ),
    )
  }).pipe(Effect.scoped)
